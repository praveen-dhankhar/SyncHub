import test from "node:test";
import assert from "node:assert/strict";
import { applyRanking, reciprocalRankFusion } from "../rank.js";

test("reciprocalRankFusion rewards items ranked well by both lists", () => {
  const vector = ["a", "b", "c"];
  const keyword = ["c", "a", "d"];
  const fused = reciprocalRankFusion([vector, keyword], (id) => id);

  // a: 1/61 + 1/62, c: 1/63 + 1/61, b: 1/62, d: 1/63
  assert.deepEqual(fused, ["a", "c", "b", "d"]);
});

test("reciprocalRankFusion handles an empty list", () => {
  assert.deepEqual(reciprocalRankFusion([["x", "y"], []], (id) => id), ["x", "y"]);
});

test("applyRanking reorders, ignores junk indices, and never drops items", () => {
  assert.deepEqual(applyRanking(["a", "b", "c", "d"], [2, 2, 9, -1, 1.5, "0", 0]), ["c", "a", "b", "d"]);
  assert.deepEqual(applyRanking(["a", "b"], null), ["a", "b"]);
  assert.deepEqual(applyRanking(["a", "b", "c"], ["[1]", " 2 ", "x0"]), ["b", "c", "a"]);
});
