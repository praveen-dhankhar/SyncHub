export type NormalizedActionItem = {
  text: string;
  owner: string | null;
  dueDate: Date | null;
  confidence: number;
};

export type RetrievedChunk = {
  id: string;
  roomId: string;
  roomName: string | null;
  chunkText: string;
  chunkStartMs: number | null;
  chunkEndMs: number | null;
  primarySpeaker?: string | null;
  meetingDate?: Date | null;
  distance?: number;
};

export type NormalizedCitation = {
  roomId: string;
  roomName: string;
  chunkStartMs: number | null;
  chunkEndMs: number | null;
  snippet: string;
};

export type NormalizedRagAnswer = {
  answer: string;
  citations: NormalizedCitation[];
};

type RawActionItem = {
  text?: unknown;
  owner?: unknown;
  due_date?: unknown;
  confidence?: unknown;
};

export function transformActionItemOutput(raw: unknown): NormalizedActionItem[] {
  if (!raw || typeof raw !== "object") return [];

  const actionItems = (raw as { action_items?: unknown }).action_items;
  if (!Array.isArray(actionItems)) return [];

  const normalized: NormalizedActionItem[] = [];
  const seen = new Set<string>();

  for (const item of actionItems as RawActionItem[]) {
    if (!item || typeof item !== "object") continue;

    const text = typeof item.text === "string" ? item.text.trim() : "";
    if (!text) continue;

    const dedupeKey = text.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const owner = typeof item.owner === "string" && item.owner.trim() ? item.owner.trim() : null;
    const dueDate = parseNullableDate(item.due_date);
    const confidence = normalizeConfidence(item.confidence);
    if (confidence === null) continue;

    normalized.push({ text, owner, dueDate, confidence });
  }

  return normalized;
}

export function validateEmbeddingVector(vector: unknown, dimensions: number): number[] {
  if (!Array.isArray(vector) || vector.length !== dimensions) {
    throw new Error(`Expected ${dimensions}-dimension embedding`);
  }

  return vector.map((value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("Embedding contains a non-finite value");
    }
    return value;
  });
}

export function formatPgVector(vector: number[]): string {
  const safeVector = vector.map((value) => {
    if (!Number.isFinite(value)) {
      throw new Error("Embedding contains a non-finite value");
    }
    return Number(value);
  });

  return `[${safeVector.join(",")}]`;
}

function normalizeConfidence(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function parseNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export function createSnippet(text: string, maxLength = 240) {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength - 1).trim()}...`;
}

export type ChatTurn = { role: "user" | "model"; text: string };

/**
 * Client-supplied conversation history is untrusted: keep the last few
 * well-formed turns, cap their size, and enforce user/model alternation
 * starting with a user turn and ending with a model turn (the new question
 * is sent separately), so roles in the chat history stay well-formed.
 */
export function sanitizeHistory(raw: unknown, maxTurns = 10, maxChars = 4_000): ChatTurn[] {
  if (!Array.isArray(raw)) return [];

  const turns: ChatTurn[] = [];
  for (const item of raw.slice(-maxTurns)) {
    const role = item?.role;
    const text = typeof item?.text === "string" ? item.text.trim().slice(0, maxChars) : "";
    if ((role !== "user" && role !== "model") || !text) continue;
    const expected = turns.length === 0 || turns[turns.length - 1].role === "model" ? "user" : "model";
    if (role !== expected) continue;
    turns.push({ role, text });
  }

  if (turns[turns.length - 1]?.role === "user") turns.pop();
  return turns;
}

export const NOT_FOUND_ANSWER = "I could not find that in your meeting history.";

/**
 * The agent cites tool results with refs like [c3] or [c1, c4]. Only refs the
 * tools actually handed out become citations (the model can't invent
 * sources); markers are renumbered [1], [2]... in citation order, unknown
 * refs are dropped.
 */
export function resolveCitationRefs(text: string, refs: Map<string, NormalizedCitation>): NormalizedRagAnswer {
  const citations: NormalizedCitation[] = [];
  const numberOf = new Map<string, number>();

  const answer = text.replace(/\s*\[(c\d+(?:\s*,\s*c\d+)*)\]/g, (_match, group: string) => {
    const numbers: number[] = [];
    for (const ref of group.split(/\s*,\s*/)) {
      const citation = refs.get(ref);
      if (!citation) continue;
      if (!numberOf.has(ref)) {
        citations.push(citation);
        numberOf.set(ref, citations.length);
      }
      numbers.push(numberOf.get(ref)!);
    }
    return numbers.length ? ` ${[...new Set(numbers)].map((n) => `[${n}]`).join("")}` : "";
  }).trim();

  return { answer: answer || NOT_FOUND_ANSWER, citations };
}
