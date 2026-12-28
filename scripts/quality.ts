import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { aggregate, createBoard, editBoard } from "../src/domain.ts";
import { random } from "../src/match.ts";
import { analyze } from "../src/rank.ts";

const base = process.argv[2];
if (!base || resolve(base) === process.cwd()) throw Error("비교할 이전 작업 트리의 경로를 지정하세요.");
const previous: typeof analyze = (await import(pathToFileURL(resolve(base, "src/rank.ts")).href))
  .analyze;
const scenarios = ["일반", "뚜렷한 선호", "일관된 응답", "복수 기준", "집중 평가"] as const;
type Scenario = (typeof scenarios)[number];

function simulate(run: typeof analyze, size: 2 | 3, scenario: Scenario, seed: number) {
  const n = 24;
  const board = editBoard(createBoard("평가"), {
    type: "add",
    names: Array.from({ length: n }, (_, i) => String(i + 1)),
  });
  board.size = size;
  const mixed = scenario === "복수 기준";
  if (mixed) {
    board.criteria.push({ id: 2, label: "품질", weight: 2 });
    board.nextCriterion = 3;
  }
  const rng = random(seed),
    picker = random(seed + 100000);
  const normal = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  const strength = scenario === "일반" ? 1 : 3;
  const truth = board.criteria.map(() => Array.from({ length: n + 1 }, () => normal() * strength));
  const total = truth[0].map((x, i) => (mixed ? (x + 2 * truth[1][i]) / 3 : x));
  const tally = aggregate(board, [], []);
  const focus = scenario === "집중 평가" ? 1 : undefined;
  if (focus) {
    // 양쪽에 같은 이력을 주고 새 항목의 위치를 추정한다.
    for (let i = 0; i < 4 * n; i++) {
      const ids = new Set<number>();
      while (ids.size < 3) ids.add(2 + Math.floor(rng() * (n - 1)));
      const noisy = total.map((x) => x - Math.log(-Math.log(1 - rng())));
      tally.get(1)!.record(
        [...ids].sort((a, b) => noisy[b] - noisy[a]).map((id) => [id]),
        1,
      );
    }
  }
  const rounds = focus ? 8 : 120;
  let state = run(board, tally, Math.floor(picker() * 2 ** 32), undefined, focus);
  let correct = 0,
    loss = 0,
    pairs = 0;
  for (let t = 1; t <= rounds; t++) {
    const ids = state.match;
    for (const [j, c] of board.criteria.entries()) {
      // 모든 항목의 잡음을 미리 뽑아 어느 대진을 선택해도 같은 난수열을 쓴다.
      const noisy = truth[j].map((x) =>
        scenario === "일관된 응답" ? x : x - Math.log(-Math.log(1 - rng())),
      );
      if (mixed && rng() < (j ? 0.25 : 0.1)) {
        tally.get(c.id)!.record(null, 1);
        continue;
      }
      const value = (id: number) => (mixed ? Math.round(noisy[id]) : noisy[id]);
      const groups: number[][] = [];
      for (const id of ids.toSorted((a, b) => value(b) - value(a))) {
        const last = groups.at(-1);
        if (last && value(last[0]) === value(id)) last.push(id);
        else groups.push([id]);
      }
      tally.get(c.id)!.record(groups, 1);
    }
    // 1632567에서는 투표 직후 직전 조합을 제외하지 않았다.
    state = run(
      board,
      tally,
      Math.floor(picker() * 2 ** 32),
      state.cache,
      focus,
      run === previous ? undefined : ids,
    );
    if (!focus && t % 24) continue;
    const scores = total.map((_, i) =>
      state.models.reduce((sum, m, j) => sum + board.criteria[j].weight * (m.location.get(i) ?? 0), 0),
    );
    for (let i = 2; i <= n; i++)
      for (let j = 1; j < (focus ? 2 : i); j++) {
        const delta = scores[i] - scores[j],
          actual = total[i] - total[j];
        const hit = Math.abs(delta) < 1e-10 ? 0.5 : Number(delta * actual > 0);
        correct += hit;
        loss += (1 - hit) * Math.abs(actual);
        pairs++;
      }
  }
  return { accuracy: (correct / pairs) * 100, loss: loss / pairs };
}

function mean(xs: number[]) {
  return xs.reduce((sum, x) => sum + x, 0) / xs.length;
}
function compare(size: 2 | 3, scenario: Scenario) {
  const pairs = Array.from({ length: 256 }, (_, i) => {
    const seed = 850000 + i;
    return {
      old: simulate(previous, size, scenario, seed),
      current: simulate(analyze, size, scenario, seed),
    };
  });
  const delta = pairs.map((p) => p.current.accuracy - p.old.accuracy);
  const change = mean(delta);
  const error = Math.sqrt(mean(delta.map((d) => (d - change) ** 2)) / (pairs.length - 1));
  return {
    size,
    scenario,
    before: mean(pairs.map((p) => p.old.accuracy)).toFixed(2),
    after: mean(pairs.map((p) => p.current.accuracy)).toFixed(2),
    change: change.toFixed(2),
    halfWidth95: (1.96 * error).toFixed(2),
    lossBefore: mean(pairs.map((p) => p.old.loss)).toFixed(4),
    lossAfter: mean(pairs.map((p) => p.current.loss)).toFixed(4),
  };
}

function coverage(run: typeof analyze, size: 2 | 3) {
  const board = editBoard(createBoard("추가"), {
    type: "add",
    names: Array.from({ length: 1500 }, (_, i) => String(i + 1)),
  });
  board.size = size;
  const tally = aggregate(board, [], []);
  for (let i = 1; i < 1500; i++) tally.get(1)!.record([[i, (i % 1499) + 1]], 5);
  const { cache } = run(board, tally, 0);
  let picked = 0;
  for (let i = 0; i < 256; i++) if (run(board, tally, i, cache).match.includes(1500)) picked++;
  return picked;
}

for (const size of [2, 3] as const) {
  console.log({
    size,
    scenario: "새 항목 포함 횟수",
    before: coverage(previous, size),
    after: coverage(analyze, size),
  });
  for (const scenario of scenarios) console.log(compare(size, scenario));
}
