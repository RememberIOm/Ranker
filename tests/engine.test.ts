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
import { analyze, intervals, ranked } from "../src/rank.ts";

test("두 기준의 동률·건너뛰기·미평가 항목을 포함한 집중 대진과 순위가 이전 버전과 같다", () => {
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
  // 38b6f6c에서 같은 입력과 seed로 얻은 기준값이다.
  assert.deepEqual(s.match, [73, 55, 6]);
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
