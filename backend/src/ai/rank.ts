// Pure ranking helpers (no DB / network) so they stay unit-testable.

/** Reciprocal rank fusion: score(d) = Σ 1 / (k + rank_i(d)), rank 1-based. */
export function reciprocalRankFusion<T>(lists: T[][], key: (item: T) => string, k = 60): T[] {
  const scores = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.forEach((item, index) => {
      const id = key(item);
      const entry = scores.get(id) ?? { item, score: 0 };
      entry.score += 1 / (k + index + 1);
      scores.set(id, entry);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).map((entry) => entry.item);
}

/**
 * Reorders items by an LLM-supplied list of indices ("[2]"-style labels are
 * accepted). Invalid, duplicate or
 * out-of-range indices are ignored; items the ranking left out keep their
 * original relative order at the end, so a bad ranking can't drop results.
 */
export function applyRanking<T>(items: T[], ranking: unknown): T[] {
  const seen = new Set<number>();
  const ordered: T[] = [];
  if (Array.isArray(ranking)) {
    for (const raw of ranking) {
      // Models sometimes return labels like "[3]" or "3" instead of 3.
      const index = typeof raw === "string" && /^\s*\[?\d+\]?\s*$/.test(raw) ? Number(raw.replace(/\D/g, "")) : raw;
      if (Number.isInteger(index) && index >= 0 && index < items.length && !seen.has(index)) {
        seen.add(index);
        ordered.push(items[index]);
      }
    }
  }
  items.forEach((item, index) => {
    if (!seen.has(index)) ordered.push(item);
  });
  return ordered;
}
