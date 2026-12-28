import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { aggregate, createBoard, editBoard, makeVote, record } from "../src/domain.ts";
import { random } from "../src/match.ts";
import * as current from "../src/rank.ts";

const base = process.argv[2];
if (!base || resolve(base) === process.cwd()) throw Error("비교할 이전 작업 트리의 경로를 지정하세요.");
const old: typeof current = await import(pathToFileURL(resolve(base, "src/rank.ts")).href);
type State = ReturnType<typeof current.analyze>;
let checked = 0;
for (const n of [2, 3, 4, 15, 31, 32, 64, 65, 128, 250, 513, 1000, 1500]) {
  const rng = random(64 + n);
  const board = editBoard(createBoard("검증"), {
    type: "add",
    names: Array.from({ length: n }, (_, i) => String(i)),
  });
  board.blind = false;
  board.criteria.push({ id: 2, label: "기준 2", weight: 0.25 });
  board.nextCriterion = 3;
  const tallies = aggregate(board, [], []);
  board.size = 3;
  for (let i = 0; i < n * 3; i++) {
    const ids = new Set<number>();
    while (ids.size < Math.min(n, 3)) ids.add(1 + Math.floor(rng() * n));
    const groups = (i: number) =>
      i % 7 === 0 ? null : i % 5 === 0 ? [[...ids]] : [...ids].map((id) => [id]);
    record(tallies, makeVote(board, [...ids], [groups(i), groups(i + 1)]), 1);
  }
  // 각 엔진의 이전 적합 결과를 독립적으로 유지하고 같은 응답을 한 표씩 추가한다.
  let before: State | undefined, after: State | undefined;
  for (let j = 0; j < (n > 250 ? 4 : 32); j++) {
    board.size = j % 2 ? 2 : 3;
    board.sigma = [0.1, 2, 10][Math.floor(j / 3) % 3];
    const focus = j % 4 === 0 ? 1 : undefined;
    const prev = before?.match ?? [];
    before = old.analyze(board, tallies, j, before?.cache, focus, prev);
    after = current.analyze(board, tallies, j, after?.cache, focus, prev);
    assert.deepEqual(current.resultOf(board, after, prev), old.resultOf(board, before, prev));
    assert.deepEqual(current.ranked(board, after.models, -1), old.ranked(board, before.models, -1));
    if (j === 0)
      assert.deepEqual(
        current.intervals(board, after.models, -1),
        old.intervals(board, before.models, -1),
      );
    const match = before.match;
    record(
      tallies,
      makeVote(board, match, [
        j % 4 === 1 ? null : match.map((id) => [id]),
        j % 3 ? [match] : match.toReversed().map((id) => [id]),
      ]),
      1,
    );
    checked++;
  }
}
console.log(`대진·결과·순위표 ${checked}회 일치`);
