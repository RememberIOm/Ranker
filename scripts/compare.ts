import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBoard, editBoard } from "../src/domain.ts";
import { random } from "../src/match.ts";
import type { Observation } from "../src/model.ts";

// 같은 seed로 생성한 입력을 두 작업 트리의 실제 계산 코드에 각각 전달한다.
async function engine(root: string) {
  const source = (name: string) => pathToFileURL(resolve(root, "src", name)).href;
  const model: typeof import("../src/model.ts") = await import(source("model.ts"));
  const match: typeof import("../src/match.ts") = await import(source("match.ts"));
  const rank: typeof import("../src/rank.ts") = await import(source("rank.ts"));
  return { model, match, rank };
}
const base = process.argv[2];
if (!base || resolve(base) === process.cwd()) throw Error("비교할 이전 작업 트리의 경로를 지정하세요.");
const old = await engine(base);
const current = await engine(".");
const rng = random(42);
function observation(n: number): Observation {
  const size = n === 2 || rng() < 0.3 ? 2 : 3;
  const ids = new Set<number>();
  while (ids.size < size) ids.add(Math.floor(rng() * n) + 1);
  const groups: number[][] = [];
  for (const id of ids) {
    if (groups.length && rng() < 0.25) groups.at(-1)!.push(id);
    else groups.push([id]);
  }
  return { groups, count: Math.floor(rng() * 8) + 1 };
}

function evaluate(
  { model, match, rank }: typeof current,
  n: number,
  sigma: number,
  rows: Observation[],
) {
  const board = editBoard(createBoard("비교"), {
    type: "add",
    names: Array.from({ length: n }, (_, i) => String(i + 1)),
  });
  board.sigma = sigma;
  const ids = board.items.map((item) => item.id);
  const m = model.fit(rows, sigma);
  const pool = match.candidates(ids, n === 2 ? 2 : 3, 42);
  pool.add(m, 1);
  const start = performance.now();
  const intervals = rank.intervals(board, [m], -1);
  const elapsed = performance.now() - start;
  const ranks = rank.ranked(board, [m], -1).map((r) => [r.id, r.rank]);
  const values = [
    ...m.location.values(),
    ...m.factor.variances(),
    ...model.covariance(m, ids.slice(0, 64)),
    ...model.predict(m, 1, 2),
  ];
  return { match: pool.best(), intervals, elapsed, ranks, values };
}

const results = [];
for (const items of [2, 3, 6, 11, 33, 65, 128, 250, 1000, 1500])
  for (const sigma of [0.1, 2, 10]) {
    const rows = Array.from({ length: items * 3 }, () => observation(items));
    const a = evaluate(old, items, sigma, rows);
    const b = evaluate(current, items, sigma, rows);
    assert.deepEqual(b.match, a.match);
    assert.deepEqual(b.ranks, a.ranks);
    assert.deepEqual(b.intervals, a.intervals);
    assert.equal(a.values.length, b.values.length);
    const error = Math.max(...a.values.map((v, i) => Math.abs(v - b.values[i])));
    assert.ok(error < 1e-9, `n=${items}, σ=${sigma}, 최대 오차 ${error}`);
    results.push({
      items,
      sigma,
      error,
      oldRangeMs: Math.round(a.elapsed),
      rangeMs: Math.round(b.elapsed),
    });
  }
console.table(results);
