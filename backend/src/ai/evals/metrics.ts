// Pure eval metrics, unit-tested in ../__tests__/metrics.test.ts.

export type Evidence = { roomId: string; quote: string };
type Chunk = { roomId: string; chunkText: string };

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** A chunk is relevant to an evidence item if it is from that meeting and contains the quote. */
function covers(chunk: Chunk, evidence: Evidence) {
  return chunk.roomId === evidence.roomId && normalize(chunk.chunkText).includes(normalize(evidence.quote));
}

/** Fraction of evidence items found in the top k chunks (= hit rate for single-evidence questions). */
export function recallAtK(chunks: Chunk[], evidence: Evidence[], k: number): number {
  if (evidence.length === 0) return 0;
  const top = chunks.slice(0, k);
  return evidence.filter((item) => top.some((chunk) => covers(chunk, item))).length / evidence.length;
}

/** 1 / rank of the first chunk that covers any evidence item, 0 if none does. */
export function reciprocalRank(chunks: Chunk[], evidence: Evidence[]): number {
  const index = chunks.findIndex((chunk) => evidence.some((item) => covers(chunk, item)));
  return index === -1 ? 0 : 1 / (index + 1);
}

export const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

const STOPWORDS = new Set("a an the to of for and or on in at by with from up is are be will should can we i you he she they it this that our my your their me us them mr mrs ms dr prof".split(" "));

export function contentTokens(text: string): Set<string> {
  return new Set(
    text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
      .filter((word) => word && !STOPWORDS.has(word))
      // Crude suffix strip so share/shared/sharing and venue/venues collide.
      .map((word) => word.length > 3 ? word.replace(/(ing|ed|es|e|s)$/, "") : word),
  );
}

/** Overlap coefficient |A∩B| / min(|A|,|B|): tolerant of the model adding detail to a short gold label. */
export function tokenOverlap(a: string, b: string): number {
  const ta = contentTokens(a);
  const tb = contentTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const token of ta) if (tb.has(token)) shared++;
  return shared / Math.min(ta.size, tb.size);
}

export type ItemMatch = { predicted: number; gold: number; score: number };

/**
 * Greedy one-to-one matching of predicted to gold action items, best pairs first.
 * Limitation: lexical matching misses paraphrases ("book" vs "reserve"); swap
 * tokenOverlap for an embedding or LLM-judge similarity if recall looks
 * artificially low on manual review.
 */
export function matchItems(predicted: string[], gold: string[], threshold = 0.6): ItemMatch[] {
  const candidates: ItemMatch[] = [];
  predicted.forEach((p, pi) => gold.forEach((g, gi) => {
    const score = tokenOverlap(p, g);
    if (score >= threshold) candidates.push({ predicted: pi, gold: gi, score });
  }));
  candidates.sort((a, b) => b.score - a.score);

  const usedPredicted = new Set<number>();
  const usedGold = new Set<number>();
  const matches: ItemMatch[] = [];
  for (const candidate of candidates) {
    if (usedPredicted.has(candidate.predicted) || usedGold.has(candidate.gold)) continue;
    usedPredicted.add(candidate.predicted);
    usedGold.add(candidate.gold);
    matches.push(candidate);
  }
  return matches;
}

/** Owners match if both are null or they share a name token ("Lakshmi" ~ "Lakshmi and Farhan"). */
export function ownerMatches(predicted: string | null, gold: string | null): boolean {
  if (!predicted || !gold) return !predicted && !gold;
  const predictedTokens = contentTokens(predicted);
  return [...contentTokens(gold)].some((token) => predictedTokens.has(token));
}

export function precisionRecallF1(truePositives: number, predictedCount: number, goldCount: number) {
  const precision = predictedCount ? truePositives / predictedCount : 1;
  const recall = goldCount ? truePositives / goldCount : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}
