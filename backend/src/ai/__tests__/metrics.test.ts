import test from "node:test";
import assert from "node:assert/strict";
import { formatTranscript, meetings, questions } from "../evals/data.js";
import { matchItems, ownerMatches, precisionRecallF1, reciprocalRank, recallAtK, tokenOverlap } from "../evals/metrics.js";

const chunk = (roomId: string, chunkText: string) => ({ roomId, chunkText });

test("recallAtK and reciprocalRank need the right meeting and the quote", () => {
  const evidence = [{ roomId: "m2", quote: "budget is 55,000" }];
  const ranked = [
    chunk("m1", "the budget is 55,000"), // right quote, wrong meeting
    chunk("m2", "nothing relevant"),
    chunk("m2", "Final recap: the BUDGET is\n55,000 rupees"),
  ];

  assert.equal(recallAtK(ranked, evidence, 2), 0);
  assert.equal(recallAtK(ranked, evidence, 3), 1);
  assert.equal(reciprocalRank(ranked, evidence), 1 / 3);
  assert.equal(reciprocalRank([], evidence), 0);
});

test("recallAtK counts each evidence item for multi-meeting questions", () => {
  const evidence = [{ roomId: "m1", quote: "40,000" }, { roomId: "m2", quote: "55,000" }];
  assert.equal(recallAtK([chunk("m2", "55,000"), chunk("m3", "40,000")], evidence, 5), 0.5);
});

test("matchItems pairs paraphrases one-to-one and rejects unrelated tasks", () => {
  const predicted = ["Book the seminar room for the practice rounds", "Send the agenda to Priya by Friday", "Buy snacks"];
  const gold = ["Book seminar room for practice rounds", "Send agenda to Priya"];
  const matches = matchItems(predicted, gold);

  assert.deepEqual(matches.map((m) => [m.predicted, m.gold]), [[0, 0], [1, 1]]);
  assert.ok(tokenOverlap("Buy snacks", "Book seminar room") < 0.6);
  assert.deepEqual(precisionRecallF1(2, 3, 2), { precision: 2 / 3, recall: 1, f1: 0.8 });
});

test("ownerMatches ignores titles and accepts shared owners", () => {
  assert.equal(ownerMatches("Lakshmi and Farhan", "Lakshmi"), true);
  assert.equal(ownerMatches("Prof. Menon", "Prof. Rao"), false);
  assert.equal(ownerMatches(null, null), true);
  assert.equal(ownerMatches("Ravi", null), false);
});

// Guards the hand-written dataset against label rot: every evidence quote must
// appear verbatim in its meeting, or retrieval scores silently drop to zero.
test("eval dataset: evidence quotes exist in their meetings", () => {
  const byId = new Map(meetings.map((m) => [m.id, formatTranscript(m.lines).toLowerCase()]));
  assert.equal(byId.size, meetings.length, "duplicate meeting ids");
  assert.ok(questions.length >= 50 && questions.length <= 100);
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length, "duplicate question ids");

  for (const question of questions) {
    for (const { meeting, quote } of question.evidence) {
      assert.ok(byId.get(meeting)?.includes(quote.toLowerCase()), `${question.id}: "${quote}" not in ${meeting}`);
    }
  }
  assert.ok(meetings.filter((m) => m.actionItems).length >= 30, "need 30+ labeled action-item transcripts");
});
