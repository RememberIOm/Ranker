import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregate,
  type Backup,
  createBoard,
  editBoard,
  makeVote,
  parseBackup,
  record,
  summarize,
} from "../src/domain.ts";
import { options, random } from "../src/match.ts";
import { covariance, fit } from "../src/model.ts";
import { analyze, intervals, ranked } from "../src/rank.ts";

const board = editBoard(createBoard("예시"), { type: "add", names: ["갑", "을", "병", "정"] });
test("관측 압축, 삭제, 재적합과 취소 뒤에 새로 읽은 결과가 같다", () => {
  const b = editBoard(board, {
    type: "settings",
    settings: { ...board, size: 3, criteria: [...board.criteria, { id: 0, label: "기준2", weight: 2 }] },
  });
  const v1 = makeVote(b, [1, 2, 3], [[[2, 1], [3]], null]);
  const v2 = makeVote(
    b,
    [2, 1, 3],
    [
      [[1, 2], [3]],
      [[1], [3], [2]],
    ],
  );
  const v3 = makeVote(b, [1, 2, 4], [[[1], [2], [4]], [[4, 2, 1]]]);
  const tallies = aggregate(b, [], [v1, v2]);
  const base = summarize(tallies);
  assert.equal(base[0].rows[0].count, 2);
  assert.equal(base[1].skipped, 1);
  const prior = analyze(b, tallies, 1);
  record(tallies, v3, 1);
  const changed = analyze(b, tallies, 2, prior.cache);
  record(tallies, v3, -1);
  const restored = analyze(b, tallies, 3, changed.cache);
  const after = editBoard(b, { type: "item", id: 2, name: null });
  const fresh = analyze(after, aggregate(after, base, []), 3);
  const ordered = ranked(after, fresh.models, -1);
  const saved = ranked(after, restored.models, -1);
  for (const [i, row] of saved.entries()) {
    assert.equal(row.id, ordered[i].id);
    assert.ok(Math.abs(row.mu - ordered[i].mu) < 1e-9);
    assert.ok(Math.abs(row.sd - ordered[i].sd) < 1e-9);
  }
  assert.deepEqual(intervals(after, fresh.models, -1), intervals(after, restored.models, -1));
  assert.ok(fresh.models[0].counts.has(2));
  assert.equal(editBoard(after, { type: "add", names: ["을"] }).items.at(-1)?.id, 5);
});

test("모든 3자 순위 응답을 한 번씩 반영하면 대칭이며, 세 항목 모두 공동 1위다", () => {
  const rows: number[][][] = [[[1, 2, 3]]];
  for (const i of [1, 2, 3]) {
    const [j, k] = [1, 2, 3].filter((x) => x !== i);
    rows.push([[i], [j, k]], [[j, k], [i]], [[i], [j], [k]], [[i], [k], [j]]);
  }
  const b = { ...board, size: 3 as const, items: board.items.slice(0, 3) };
  const history = rows.map((groups) => makeVote(b, [1, 2, 3], [groups]));
  const model = analyze(b, aggregate(b, [], history), 1);
  const results = ranked(b, model.models, 0);
  assert.deepEqual(
    results.map((r) => r.rank),
    [1, 1, 1],
  );
  assert.ok(results.every((r) => Math.abs(r.mu) < 1e-10 && r.count === 13));
});

test("손상된 백업과 잘못된 대결은 적합 전에 거부한다", () => {
  const vote = makeVote(board, [1, 2], [[[1], [2]]]);
  const backup: Backup = { format: "ranker-local-1", board, history: [vote], baseline: [] };
  assert.deepEqual(parseBackup(JSON.stringify(backup)), backup);
  const damaged = [
    { ...backup, format: 4 },
    { ...backup, board: { ...board, nextItem: 2 } },
    { ...backup, board: { ...board, items: [board.items[0], board.items[0]] } },
    { ...backup, board: { ...board, sigma: 0 } },
    { ...backup, history: [{ ...vote, items: board.items.slice(1, 3) }] },
    { ...backup, baseline: [{ id: 1, rows: [{ groups: [[1], [99]], count: 1 }], skipped: 0 }] },
    { ...backup, history: [{ ...vote, answers: [{ id: 8, label: "잘못된 기준", groups: null }] }] },
    { ...backup, posteriors: {} },
  ];
  for (const data of damaged) assert.throws(() => parseBackup(JSON.stringify(data)));
  assert.throws(() => makeVote(board, [1, 2], [[[1], [3]]]));
  assert.throws(() => makeVote(board, [1, 1], [null]));
  assert.throws(() => makeVote(board, [1, 2], []));
});

test("단절된 비교 그래프와 32비트 경계에서도 공분산과 순위가 일관된다", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    groups: [[i + 1], [i + 2]],
    count: 1 + (i % 3),
  }));
  rows.push({ groups: [[222], [223]], count: 20 });
  const model = fit(rows, 2);
  const ids = [...model.counts.keys(), 224];
  const cov = covariance(model, ids),
    diag = model.factor.variances();
  const stride = ids.length + 2;
  for (const [i, id] of ids.entries()) {
    const expected = diag[model.index.get(id) ?? -1] ?? 4;
    assert.ok(Math.abs(cov[stride * i + i] - expected) < 1e-9);
    assert.ok(expected > 0 && expected <= 4);
  }
  assert.equal(cov[ids.length - 1], 0);
  assert.ok(model.location.get(222)! > model.location.get(223)!);
});

test("후보를 중복 없이 추출하고 집중 대결과 조합 수를 지킨다", () => {
  for (const focused of [true, false])
    for (const size of [2, 3]) {
      const sets = options(9, size, Number(focused), random(42));
      assert.equal(sets.length, size === 2 ? (focused ? 8 : 36) : focused ? 28 : 84);
      const large = options(64, size, Number(focused), random(42));
      assert.equal(new Set(large.map((row) => row.toSorted().join(","))).size, large.length);
      assert.ok(large.every((row) => new Set(row).size === size && (!focused || row.includes(0))));
    }
});
