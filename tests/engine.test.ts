import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregate,
  bytes,
  createBoard,
  editBoard,
  makeVote,
  parseBackup,
  type Vote,
} from "../src/domain.ts";
import { packHistory, VoteLog } from "../src/history.ts";
import { random } from "../src/match.ts";
import { rankBounds } from "../src/matrix.ts";
import { analyze, intervals, ranked } from "../src/rank.ts";

test("두 기준의 동률·건너뛰기·미평가 항목을 포함한 집중 대진과 순위가 유효하다", () => {
  const board = editBoard(createBoard("종합"), {
    type: "add",
    names: Array.from({ length: 73 }, (_, i) => String(i + 1)),
  });
  board.size = 3;
  board.blind = false;
  board.criteria.push({ id: 2, label: "다른 기준", weight: 3 });
  board.nextCriterion = 3;
  const rng = random(93);
  const votes = Array.from({ length: 320 }, (_, i) => {
    const set = new Set<number>();
    while (set.size < 3) set.add(1 + Math.floor(rng() * 70));
    const [a, b, c] = set;
    return makeVote(
      board,
      [a, b, c],
      [i % 3 ? [[a], [b], [c]] : [[a, b], [c]], i % 5 ? [[c], [b, a]] : null],
    );
  });
  const s = analyze(board, aggregate(board, [], votes), 42, undefined, 6);
  assert.ok(s.match.includes(6));
  assert.equal(new Set(s.match).size, 3);
  // 점수와 범위의 기준값은 38b6f6c에서 같은 입력으로 얻었다.
  const cases = [
    {
      criterion: -1,
      top: [55, 36, 7, 43, 48, 21],
      mu: 1.6768646591944998,
      sd: 1.1174328813962973,
      bounds: [
        [10, 68],
        [29, 73],
        [10, 68],
        [10, 64],
        [3, 47],
        [5, 59],
        [1, 73],
      ],
    },
    {
      criterion: 0,
      top: [69, 28, 26, 8, 25, 12],
      mu: 1.1483270466989453,
      sd: 0.6043339458821965,
      bounds: [
        [17, 69],
        [11, 69],
        [27, 71],
        [10, 61],
        [28, 73],
        [27, 71],
        [1, 73],
      ],
    },
    {
      criterion: 1,
      top: [55, 36, 7, 43, 48, 64],
      mu: 2.511639781507425,
      sd: 1.4616393039700006,
      bounds: [
        [9, 62],
        [29, 73],
        [9, 65],
        [13, 63],
        [2, 39],
        [5, 52],
        [1, 73],
      ],
    },
  ];
  for (const { criterion, top, mu, sd, bounds } of cases) {
    const rows = ranked(board, s.models, criterion);
    assert.deepEqual(
      rows.slice(0, top.length).map((r) => r.id),
      top,
    );
    assert.ok(Math.abs(rows[0].mu - mu) < 1e-9 && Math.abs(rows[0].sd - sd) < 1e-9);
    const ranges = intervals(board, s.models, criterion);
    assert.deepEqual(
      [1, 31, 32, 33, 64, 65, 73].map((id) => ranges.get(id)),
      bounds,
    );
  }
});

const board = editBoard(createBoard("내역"), { type: "add", names: ["서울🌊", '"제주"\n두 번째 줄'] });
const vote = makeVote(board, [1, 2], [[[2], [1]]]);

test("기존 50건 단위 블록에서 여러 경계를 지나 투표와 취소를 반복해도 JSON과 UTF-8 용량이 같다", () => {
  const history: Vote[] = Array.from({ length: 113 }, (_, time) => ({ ...vote, time }));
  const blocks = [0, 50, 100].map((at) => JSON.stringify(history.slice(at, at + 50)));
  const log = new VoteLog(blocks);
  function check() {
    assert.equal(log.bytes, bytes(history));
    assert.equal(log.length, history.length);
    assert.deepEqual(log.last, history.at(-1));
    assert.equal(log.json(), JSON.stringify(history));
    assert.deepEqual(log.page(1, 37), history.toReversed().slice(37, 74));
  }
  assert.deepEqual([...log], history);
  assert.deepEqual(packHistory(history).blocks, blocks);
  check();
  while (history.length) {
    assert.deepEqual(log.pop(), history.pop());
    check();
  }
  assert.equal(log.pop(), undefined);
  for (let time = 0; time < 105; time++) {
    const next = { ...vote, time };
    log.push(next);
    history.push(next);
    check();
  }
  assert.throws(() => [...new VoteLog([JSON.stringify([vote]), JSON.stringify([vote])])]);
});

test("백업의 과거 이름과 응답을 정규화하고 잘못된 필드와 그룹은 복원 전에 거부한다", () => {
  const read = (event: unknown) =>
    parseBackup(JSON.stringify({ format: "ranker-local-1", board, baseline: [], history: [event] }));
  const answer = vote.answers[0];
  const trimmed = {
    ...vote,
    items: vote.items.map((i) => ({ ...i, name: ` ${i.name} ` })),
    answers: [{ ...answer, label: " 선호도 " }],
  };
  assert.deepEqual(read(trimmed).history, [vote]);
  for (const event of [
    null,
    { ...vote, time: 8640000000000001 },
    { ...vote, time: 1.25 },
    { ...vote, extra: true },
    { ...vote, items: [vote.items[0], vote.items[0]] },
    { ...vote, items: [{ ...vote.items[0], extra: true }, vote.items[1]] },
    { ...vote, answers: [answer, answer] },
    { ...vote, answers: [{ ...answer, extra: 0 }] },
    { ...vote, answers: [{ ...answer, label: " " }] },
    ...[
      [],
      [[], [1, 2]],
      [[1, 2], [2]],
      [[1, 1]],
      [[1]],
      [[1, 2, 3]],
      [[1.5], [2]],
      [[true], [2]],
      "1,2",
    ].map((groups) => ({ ...vote, answers: [{ ...answer, groups }] })),
  ])
    assert.throws(() => read(event), /유효한 Ranker/);
});

test("최대 기준 수와 안전 정수 경계에서 중복된 응답과 누적 횟수 초과를 거부한다", () => {
  const many = editBoard(board, {
    type: "settings",
    settings: {
      ...board,
      criteria: Array.from({ length: 64 }, (_, i) => ({
        id: 0,
        label: `기준 ${i}`,
        weight: i % 2 ? 1e6 : 1e-6,
      })),
    },
  });
  const event = makeVote(
    many,
    [1, 2],
    many.criteria.map((_, i) => (i % 2 ? [[2], [1]] : null)),
  );
  const data = { format: "ranker-local-1", board: many, baseline: [], history: [event] };
  assert.deepEqual(parseBackup(JSON.stringify(data)), data);
  const tally = aggregate(many, [], [event]);
  const { models } = analyze(many, tally, 1);
  const rows = ranked(many, models, -1);
  assert.equal(rows[0].id, 2);
  assert.equal(rows[0].count, 32);
  assert.equal(rows[0].scores.length, 64);
  const duplicate = { ...event, answers: [...event.answers.slice(0, -1), event.answers[0]] };
  assert.throws(() => parseBackup(JSON.stringify({ ...data, history: [duplicate] })));
  assert.throws(
    () =>
      aggregate(
        many,
        [{ id: many.criteria[0].id, skipped: Number.MAX_SAFE_INTEGER, rows: [] }],
        [event],
      ),
    /투표 수/,
  );
});

test("삭제한 상대까지 포함한 항목 수가 1500을 넘으면 적합 전에 중단한다", () => {
  const full = editBoard(createBoard("항목 상한"), {
    type: "add",
    names: Array.from({ length: 1500 }, (_, i) => String(i)),
  });
  const past = makeVote(full, [1, 2], [[[1], [2]]]);
  const removed = editBoard(full, { type: "item", id: 2, name: null });
  const replaced = editBoard(removed, { type: "add", names: ["새 항목"] });
  assert.equal(replaced.items.length, 1500);
  assert.throws(() => analyze(replaced, aggregate(replaced, [], [past]), 42), /과거 대결 상대/);
});

test("건너뛰지 않으면 최소 횟수의 대결로 전 항목을 한 번 이상 평가한다", () => {
  const b = editBoard(createBoard("첫 평가"), {
    type: "add",
    names: Array.from({ length: 131 }, (_, i) => String(i)),
  });
  for (const size of [2, 3] as const) {
    b.size = size;
    const tally = aggregate(b, [], []);
    let state = analyze(b, tally, 50);
    for (let round = 1; round <= Math.ceil(b.items.length / size); round++) {
      const ids = state.match;
      tally.get(1)!.record([ids], 1);
      state = analyze(b, tally, round, state.cache, undefined, ids);
      assert.equal(state.models[0].counts.size, Math.min(round * size, b.items.length));
      assert.ok(state.match.some((id) => !ids.includes(id)));
    }
  }
});

test("우열이 분명한 1위보다 접전인 쌍을 고르고 집중 평가에서는 대상의 경쟁자를 고른다", () => {
  const b = editBoard(createBoard("접전"), {
    type: "add",
    names: ["1위", "중위 A", "중위 B", "하위 A", "하위 B"],
  });
  const tally = aggregate(b, [], []);
  for (const id of [2, 3, 4, 5]) tally.get(1)!.record([[1], [id]], 10);
  for (const [a, b] of [
    [2, 3],
    [3, 2],
    [2, 4],
    [3, 4],
    [4, 5],
    [5, 4],
  ])
    tally.get(1)!.record([[a], [b]], 25);
  const state = analyze(b, tally, 10);
  assert.deepEqual(state.match.toSorted(), [4, 5]);
  const focused = analyze(b, tally, 10, state.cache, 2);
  assert.deepEqual(focused.match.toSorted(), [2, 3]);
  const next = analyze(b, tally, 10, state.cache, 2, focused.match);
  assert.ok(next.match.includes(2) && !next.match.includes(3));
});

test("누적 응답이 많아 모든 순서 역전 확률이 극히 작아도 가장 가까운 두 항목을 비교한다", () => {
  const b = editBoard(createBoard("확실한 순위"), { type: "add", names: ["상", "중", "하"] });
  const tally = aggregate(b, [], []);
  for (const [a, b, count] of [
    [1, 2, 80000],
    [2, 1, 20000],
    [2, 3, 60000],
    [3, 2, 40000],
  ])
    tally.get(1)!.record([[a], [b]], count);
  for (const seed of [1, 2, 3, 4, 5]) assert.deepEqual(analyze(b, tally, seed).match.toSorted(), [2, 3]);
});

test("두 기준의 선호가 상쇄되면 종합 점수가 접전인 상대를 선택한다", () => {
  const board = editBoard(createBoard("가중치"), { type: "add", names: ["대상", "나", "다", "라"] });
  board.criteria.push({ id: 2, label: "두 번째", weight: 1 });
  board.nextCriterion = 3;
  const tally = aggregate(board, [], []);
  // 대상이 나·다·라에게 이긴 횟수. '다'는 두 기준에서 각각 크게 이기고 지지만 종합은 동점이다.
  for (const [id, wins] of [
    [1, [50, 90, 10]],
    [2, [90, 10, 50]],
  ] as const) {
    for (const [i, count] of wins.entries()) {
      tally.get(id)!.record([[1], [i + 2]], count);
      tally.get(id)!.record([[i + 2], [1]], 100 - count);
    }
  }
  const balanced = analyze(board, tally, 1, undefined, 1);
  assert.deepEqual(balanced.match.toSorted(), [1, 3]);
  for (const [weight, rival] of [
    [0.1, 2],
    [10, 4],
  ]) {
    board.criteria[1].weight = weight;
    const changed = analyze(board, tally, 1, balanced.cache, 1);
    assert.deepEqual(changed.match.toSorted(), [1, rival]);
  }
});

test("큰 ID를 쓰는 두 기준에서 연속 재적합과 집중 대진이 교체 전 기록과 같다", () => {
  const board = editBoard(createBoard("연속 투표"), {
    type: "add",
    names: Array.from({ length: 67 }, (_, i) => String(i + 1)),
  });
  board.blind = false;
  board.criteria.push({ id: 2, label: "기타", weight: 3 });
  board.nextCriterion = 3;
  const offset = 2 ** 48;
  for (const item of board.items) item.id += offset;
  board.nextItem += offset;
  const ids = board.items.map((i) => i.id);
  const tally = aggregate(board, [], []);
  const first = tally.get(1)!,
    second = tally.get(2)!;
  for (let i = 0; i < ids.length; i++) {
    const x = ids[i],
      y = ids[(i + 1) % ids.length],
      z = ids[(i + 7) % ids.length];
    first.record([[y], [x, z]], i + 1);
    second.record([[x], [y], [z]], ids.length - i);
  }
  // 기존 TypeScript 적합·대진 코드에 같은 순서로 응답한 결과다.
  const expected = [
    [64, 67],
    [7, 9, 5],
    [63, 62],
    [65, 62, 67],
    [7, 5],
    [62, 60, 64],
    [67, 65],
    [8, 7, 5],
    [62, 64],
    [65, 61, 63],
    [7, 5],
    [64, 65, 66],
  ];
  let previous: ReturnType<typeof analyze> | undefined;
  for (const [i, match] of expected.entries()) {
    board.size = i % 2 ? 3 : 2;
    const state = analyze(
      board,
      tally,
      17 + i,
      previous?.cache,
      i % 3 === 1 ? ids[4] : undefined,
      previous?.match,
    );
    assert.deepEqual(
      state.match.map((id) => id - offset),
      match,
    );
    if (i + 1 < expected.length) {
      first.record(
        state.match.map((x) => [x]),
        1,
      );
      second.record(i % 4 === 1 ? null : [state.match], 1);
    }
    previous = state;
  }
  const models = previous!.models;
  const top = ranked(board, models, -1).slice(0, 4);
  assert.deepEqual(
    top.map((row) => row.name),
    ["1", "2", "3", "8"],
  );
  assert.ok(Math.abs(top[0].mu - 7.827568885755095) < 1e-9);
  assert.ok(Math.abs(top[0].sd - 0.3587618224043012) < 1e-9);
  assert.deepEqual([...intervals(board, models, -1).values()].slice(0, 5), [
    [1, 1],
    [2, 2],
    [3, 4],
    [4, 8],
    [4, 9],
  ]);
});

test("같은 점수와 극단값이 섞인 표본의 순위 범위가 전체 안정 정렬 결과와 같다", () => {
  const rng = random(613);
  for (const n of [0, 1, 2, 33, 1500]) {
    const order = Array.from({ length: n }, (_, i) => i);
    const ranks = order.map(() => [] as number[]);
    const samples = 31;
    const draws = new Float64Array(samples * n);
    for (let s = 0; s < samples; s++) {
      const scores = draws.subarray(s * n, (s + 1) * n);
      for (let i = 0; i < n; i++)
        scores[i] = s % 3 === 0 ? 0 : i === s ? 1e12 : Math.floor(rng() * n) * Number.EPSILON;
      order.sort((a, b) => scores[b] - scores[a]);
      for (const [i, id] of order.entries()) ranks[id].push(i + 1);
    }
    for (const tail of [0, 1, 15]) {
      const expected = ranks.flatMap((row) => {
        row.sort((a, b) => a - b);
        return [row[tail], row[samples - 1 - tail]];
      });
      assert.deepEqual([...rankBounds(draws, n, samples, tail)], expected);
    }
  }
});
