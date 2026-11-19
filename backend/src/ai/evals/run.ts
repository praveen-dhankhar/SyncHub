/**
 * Live evals for Ask SyncHub and action-item extraction.
 *
 *   npm run eval -- [retrieval|answers|actions|all] [--rerank]
 *
 * Needs NVIDIA_API_KEY. retrieval/answers also need EVAL_DATABASE_URL: a
 * throwaway Postgres + pgvector DB with `prisma migrate deploy` applied. The
 * eval seeds its own user and `eval-*` rooms there; never point it at prod.
 *
 * Optional CI gates (exit 1 when below): EVAL_MIN_RECALL_AT_5,
 * EVAL_MIN_FAITHFULNESS, EVAL_MIN_ACTION_F1. EVAL_CONCURRENCY (default 2),
 * EVAL_JUDGE_MODEL (default: the production chat model; a different, stronger
 * model avoids the judge grading its own answers).
 */
import "dotenv/config";
import { appendFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { extractActionItemsRaw } from "../action-items.js";
import { CHAT_MODEL, EMBEDDING_MODEL, chatJson, isLlmConfigured } from "../llm.js";
import { reciprocalRankFusion } from "../rank.js";
import { RERANK_POOL, rerankOrder } from "../rerank.js";
import { ActionItemOutputZ } from "../schemas.js";
import { transformActionItemOutput, type RetrievedChunk } from "../validation.js";
import { formatTranscript, meetings, questions, roomIdFor, type EvalQuestion } from "./data.js";
import {
  matchItems, mean, ownerMatches, precisionRecallF1, reciprocalRank, recallAtK, type Evidence,
} from "./metrics.js";

const STAGES = ["retrieval", "answers", "actions"] as const;
type Stage = (typeof STAGES)[number];

const args = process.argv.slice(2);
const stageArg = args.find((arg) => !arg.startsWith("--")) ?? "all";
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const stages: Stage[] = stageArg === "all" ? [...STAGES] : [stageArg as Stage];
if (!stages.every((stage) => STAGES.includes(stage))) {
  console.error(`Unknown stage "${stageArg}". Use one of: ${STAGES.join(", ")}, all`);
  process.exit(1);
}
if (!isLlmConfigured()) {
  console.error("NVIDIA_API_KEY is required for live evals.");
  process.exit(1);
}

const needsDb = stages.some((stage) => stage !== "actions");
if (needsDb) {
  const url = process.env.EVAL_DATABASE_URL;
  if (!url) {
    console.error("Set EVAL_DATABASE_URL to a throwaway Postgres + pgvector database (never production).");
    process.exit(1);
  }
  if (url === process.env.DATABASE_URL && !process.env.CI) {
    console.error("EVAL_DATABASE_URL equals DATABASE_URL from .env. Use a separate eval database.");
    process.exit(1);
  }
  process.env.DATABASE_URL = url; // must happen before lib/prisma is (dynamically) imported
}

const CONCURRENCY = Number(process.env.EVAL_CONCURRENCY) || 2; // free tier rate-limits hard
const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL || CHAT_MODEL;
const EVAL_EMAIL = "eval-bot@synchub.local";

const report: string[] = [];
const results: Record<string, unknown> = {
  models: { chat: CHAT_MODEL, embedding: EMBEDDING_MODEL, rerank: CHAT_MODEL, judge: JUDGE_MODEL },
  at: new Date().toISOString(),
};
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

async function withRetry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      if (attempt >= tries) throw error;
      const wait = 2_000 * 2 ** (attempt - 1);
      console.warn(`  retry ${attempt} in ${wait}ms: ${error.message?.slice(0, 120)}`);
      await sleep(wait);
    }
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index], index);
    }
  }));
  return out;
}

const goldEvidence = (question: EvalQuestion): Evidence[] =>
  question.evidence.map((item) => ({ roomId: roomIdFor(item.meeting), quote: item.quote }));

// ─── DB-backed stages ───────────────────────────────────

let db: {
  prisma: typeof import("../../lib/prisma.js").prisma;
  rag: typeof import("../../services/rag.service.js");
  embeddings: typeof import("../embeddings.js");
  agent: typeof import("../agent.js");
} | null = null;

if (needsDb) {
  db = {
    prisma: (await import("../../lib/prisma.js")).prisma,
    rag: await import("../../services/rag.service.js"),
    embeddings: await import("../embeddings.js"),
    agent: await import("../agent.js"),
  };
}

async function seed(): Promise<string> {
  const { prisma, embeddings } = db!;
  const user = await prisma.user.upsert({
    where: { email: EVAL_EMAIL },
    update: {},
    create: { email: EVAL_EMAIL, username: "eval-bot", password: "!" },
  });

  // Always re-embed (one batch call per meeting) so vectors can never be stale
  // after an embedding-model change.
  for (const meeting of meetings) {
    const id = roomIdFor(meeting.id);
    const transcript = formatTranscript(meeting.lines);
    const date = new Date(`${meeting.date}T12:00:00Z`);
    await prisma.room.upsert({
      where: { id },
      update: { name: meeting.name, transcript, embeddingStatus: "pending", createdAt: date, endedAt: date },
      create: {
        id, name: meeting.name, type: "GROUP", isActive: false, hostId: user.id,
        transcript, embeddingStatus: "pending", createdAt: date, endedAt: date,
      },
    });
    await withRetry(() => embeddings.replaceRoomEmbeddings(id, transcript, null));
    await prisma.room.update({ where: { id }, data: { embeddingStatus: "completed" } });
  }
  console.log(`Seeded and embedded ${meetings.length} meetings.`);
  return user.id;
}

async function runRetrieval(userId: string) {
  const { rag, embeddings } = db!;
  const rerank = flags.has("--rerank"); // opt-in experiment, not the production path
  const answerable = questions.filter((question) => question.evidence.length > 0);
  const queryVectors = await withRetry(() => embeddings.embedTexts(answerable.map((q) => q.question), "query"));

  const runs = await mapLimit(answerable, CONCURRENCY, async (question, index) => {
    const [vector, keyword] = await Promise.all([
      rag.vectorSearch(queryVectors[index], userId),
      rag.keywordSearch(question.question, userId),
    ]);
    const hybrid = reciprocalRankFusion([vector, keyword], (chunk) => chunk.id);
    const ranked: Record<string, RetrievedChunk[]> = { vector, keyword, hybrid };
    if (rerank) {
      const reranked = await withRetry(() => rerankOrder(question.question, hybrid.slice(0, RERANK_POOL)));
      ranked["hybrid + LLM rerank (experiment)"] = [...reranked, ...hybrid.slice(RERANK_POOL)];
    }
    return ranked;
  });

  const strategies = Object.keys(runs[0]);
  const table = strategies.map((strategy) => {
    const lists = runs.map((run) => run[strategy]);
    return {
      strategy,
      recallAt1: mean(answerable.map((q, i) => recallAtK(lists[i], goldEvidence(q), 1))),
      recallAt5: mean(answerable.map((q, i) => recallAtK(lists[i], goldEvidence(q), 5))),
      mrr: mean(answerable.map((q, i) => reciprocalRank(lists[i].slice(0, 10), goldEvidence(q)))),
    };
  });

  const production = "hybrid";
  const misses = answerable
    .map((q, i) => ({ id: q.id, question: q.question, recallAt5: recallAtK(runs[i][production], goldEvidence(q), 5) }))
    .filter((row) => row.recallAt5 < 1);

  report.push(
    `### Retrieval (${answerable.length} questions, ${meetings.length} meetings)`,
    "| Strategy | Recall@1 | Recall@5 | MRR@10 |",
    "|---|---|---|---|",
    ...table.map((row) => `| ${row.strategy} | ${pct(row.recallAt1)} | ${pct(row.recallAt5)} | ${row.mrr.toFixed(3)} |`),
    "",
    misses.length ? `Misses @5 (${production}): ${misses.map((row) => row.id).join(", ")}` : `No misses @5 (${production}).`,
    "",
  );
  results.retrieval = { table, misses };
  return table.find((row) => row.strategy === production)!.recallAt5;
}

async function judge(question: EvalQuestion, answer: string, trace: string[]) {
  const verdict = await chatJson(`You are grading a meeting assistant's answer.

Question: ${question.question}
Reference answer: ${question.answer}

Everything the assistant retrieved (tool calls and outputs):
<<<CONTEXT>
${trace.join("\n\n").slice(0, 60_000) || "(nothing retrieved)"}
</CONTEXT>>>

Assistant answer:
<<<ANSWER>
${answer}
</ANSWER>>>

Return ONLY a JSON object {"faithful": boolean, "correct": boolean, "reason": string}:
- faithful: true if every factual claim in the assistant answer is supported by the retrieved context. Saying the information was not found counts as faithful. False if it states anything absent from the context.
- correct: true if the assistant answer agrees with the reference answer on the key facts. If the reference says the information is not in any meeting, correct means the assistant said it could not find it instead of inventing an answer.
- reason: one short sentence.`, { model: JUDGE_MODEL, temperature: 0 }) as Record<string, unknown>;
  if (typeof verdict?.faithful !== "boolean" || typeof verdict?.correct !== "boolean") {
    throw new Error(`Judge returned malformed verdict: ${JSON.stringify(verdict).slice(0, 200)}`);
  }
  return { faithful: verdict.faithful, correct: verdict.correct, reason: String(verdict.reason ?? "") };
}

async function runAnswers(userId: string) {
  const { agent } = db!;
  const rows = await mapLimit(questions, CONCURRENCY, async (question) => {
    const output = await withRetry(() => agent.runAskAgent(userId, question.question));
    const verdict = await withRetry(() => judge(question, output.answer, output.trace));
    const expected = new Set(question.evidence.map((item) => roomIdFor(item.meeting)));
    const cited = new Set(output.citations.map((citation) => citation.roomId));
    const citedExpected = [...cited].filter((roomId) => expected.has(roomId)).length;
    return {
      id: question.id,
      answerable: expected.size > 0,
      ...verdict,
      rightMeeting: expected.size > 0 ? [...expected].every((roomId) => cited.has(roomId)) : cited.size === 0,
      citationPrecision: cited.size ? citedExpected / cited.size : null,
      answer: output.answer,
      cited: [...cited],
    };
  });

  const answerable = rows.filter((row) => row.answerable);
  const unanswerable = rows.filter((row) => !row.answerable);
  const precisions = answerable.map((row) => row.citationPrecision).filter((value): value is number => value !== null);
  const summary = {
    faithfulness: mean(rows.map((row) => Number(row.faithful))),
    correctness: mean(answerable.map((row) => Number(row.correct))),
    rightMeeting: mean(answerable.map((row) => Number(row.rightMeeting))),
    citationPrecision: mean(precisions),
    abstention: mean(unanswerable.map((row) => Number(row.correct))),
  };

  report.push(
    `### Answers (${rows.length} questions, judge: ${JUDGE_MODEL})`,
    "| Metric | Score |",
    "|---|---|",
    `| Faithfulness (LLM judge, all questions) | ${pct(summary.faithfulness)} |`,
    `| Correctness vs reference (LLM judge, answerable) | ${pct(summary.correctness)} |`,
    `| Cites the right meeting(s) (exact, answerable) | ${pct(summary.rightMeeting)} |`,
    `| Citation precision (exact, answerable) | ${pct(summary.citationPrecision)} |`,
    `| Says "not found" on unanswerable (${unanswerable.length}) | ${pct(summary.abstention)} |`,
    "",
    `Unfaithful: ${rows.filter((row) => !row.faithful).map((row) => row.id).join(", ") || "none"}`,
    "",
  );
  results.answers = { summary, rows };
  return summary.faithfulness;
}

// ─── Action items (no DB) ───────────────────────────────

async function runActions() {
  const labeled = meetings.filter((meeting) => meeting.actionItems);
  const rows = await mapLimit(labeled, CONCURRENCY, async (meeting) => {
    const raw = await withRetry(() => extractActionItemsRaw({ transcript: formatTranscript(meeting.lines), isFinal: true }));
    const items = transformActionItemOutput(raw);
    const gold = meeting.actionItems!;
    const matches = matchItems(items.map((item) => item.text), gold.map((item) => item.text));
    return {
      id: meeting.id,
      schemaValid: ActionItemOutputZ.safeParse(raw).success,
      predicted: items.length,
      gold: gold.length,
      truePositives: matches.length,
      ownerCorrect: matches.filter((match) => ownerMatches(items[match.predicted].owner, gold[match.gold].owner)).length,
      missed: gold.filter((_, index) => !matches.some((match) => match.gold === index)).map((item) => item.text),
      extra: items.filter((_, index) => !matches.some((match) => match.predicted === index)).map((item) => item.text),
    };
  });

  const sum = (key: "predicted" | "gold" | "truePositives" | "ownerCorrect") => rows.reduce((total, row) => total + row[key], 0);
  const { precision, recall, f1 } = precisionRecallF1(sum("truePositives"), sum("predicted"), sum("gold"));
  const empty = rows.filter((row) => row.gold === 0);
  const summary = {
    precision, recall, f1,
    ownerAccuracy: sum("truePositives") ? sum("ownerCorrect") / sum("truePositives") : 0,
    schemaPassRate: mean(rows.map((row) => Number(row.schemaValid))),
    emptyTranscriptsClean: mean(empty.map((row) => Number(row.predicted === 0))),
  };

  report.push(
    `### Action items (${rows.length} labeled transcripts, ${sum("gold")} gold items)`,
    "| Metric | Score |",
    "|---|---|",
    `| Precision | ${pct(precision)} |`,
    `| Recall | ${pct(recall)} |`,
    `| F1 | ${pct(f1)} |`,
    `| Owner accuracy (matched items) | ${pct(summary.ownerAccuracy)} |`,
    `| Raw output passes Zod schema | ${pct(summary.schemaPassRate)} |`,
    `| No-action transcripts with zero items (${empty.length}) | ${pct(summary.emptyTranscriptsClean)} |`,
    "",
  );
  results.actions = { summary, rows };
  return f1;
}

// ─── Main ───────────────────────────────────────────────

const scores: Partial<Record<Stage, number>> = {};
const crashed: Stage[] = [];
const runners: Record<Stage, (userId: string) => Promise<number>> = {
  retrieval: runRetrieval,
  answers: runAnswers,
  actions: () => runActions(),
};
try {
  const userId = needsDb ? await seed() : "";
  // Each stage reports as soon as it finishes; one crashing doesn't lose the others.
  for (const stage of stages) {
    console.log(`Running ${stage} eval...`);
    const reported = report.length;
    try {
      scores[stage] = await runners[stage](userId);
    } catch (error: any) {
      crashed.push(stage);
      report.push(`### ${stage}: CRASHED\n\n${error.message}\n`);
    }
    console.log(`\n${report.slice(reported).join("\n")}`);
    writeFileSync("eval-results.json", JSON.stringify(results, null, 2));
  }
} finally {
  await db?.prisma.$disconnect();
}

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report.join("\n")}\n`);

const gates: [Stage, string][] = [["retrieval", "EVAL_MIN_RECALL_AT_5"], ["answers", "EVAL_MIN_FAITHFULNESS"], ["actions", "EVAL_MIN_ACTION_F1"]];
const failed = gates.filter(([stage, env]) => process.env[env] && scores[stage] !== undefined && scores[stage]! < Number(process.env[env]));
for (const [stage, env] of failed) console.error(`FAIL ${stage}: ${scores[stage]!.toFixed(3)} < ${env}=${process.env[env]}`);
process.exit(failed.length || crashed.length ? 1 : 0);
