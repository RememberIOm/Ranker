import { random, selectMatch } from "../src/match.ts";
import { fit, type Observation } from "../src/model.ts";

const population = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
function draw(n: number, size: number, rng: () => number) {
  const selected = new Set<number>();
  while (selected.size < size) selected.add(1 + Math.floor(rng() * n));
  return [...selected];
}
function median(values: number[]) {
  return Number(values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
}
function measure(n: number, count: number) {
  const rng = random(42);
  const rows = Array.from({ length: count }, () => ({
    groups: draw(n, 3, rng).map((id) => [id]),
    count: 1,
  }));
  const cold = [],
    warm = [],
    match = [],
    marginals = [];
  for (let i = 0; i < 6; i++) {
    const start = performance.now();
    const model = fit(rows, 2);
    const estimated = performance.now();
    model.factor.variances();
    const middle = performance.now();
    const chosen = selectMatch(population(n), 3, 42, [{ model, weight: 1, response: 1 }]);
    const next = performance.now();
    fit([...rows, { groups: chosen.map((id) => [id]), count: 1 }], 2, model.location);

    if (i) {
      warm.push(performance.now() - next);
      cold.push(estimated - start);
      marginals.push(middle - estimated);
      match.push(next - middle);
    }
  }
  return {
    items: n,
    votes: count,
    fit_ms: median(cold),
    refit_ms: median(warm),
    sd_ms: median(marginals),
    match_ms: median(match),
  };
}

// 잠재 점수 + 독립 Gumbel 잡음으로 순위를 정하고, 잠재 순서와 일치하는 쌍의 비율을 센다.
function simulate(seed: number, active: boolean, size: number) {
  const n = 24,
    ids = population(n),
    rng = random(seed),
    picker = random(seed + 100),
    rows: Observation[] = [];
  const truth = ids.map(() => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()));
  let model = fit(rows, 2);
  for (let i = 0; i < 120; i++) {
    const selected = active
      ? selectMatch(
          ids,
          size,
          i + seed,
          [{ model, weight: 1, response: 1 }],
          undefined,
          rows.at(-1)?.groups.flat(),
        )
      : draw(n, size, picker);
    const noisy = truth.map((x) => x - Math.log(-Math.log(1 - rng())));
    rows.push({
      groups: selected.sort((a, b) => noisy[b - 1] - noisy[a - 1]).map((id) => [id]),
      count: 1,
    });
    model = fit(rows, 2, model.location);
  }
  let correct = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < i; j++) {
      const diff = (model.location.get(i + 1) ?? 0) - (model.location.get(j + 1) ?? 0);
      correct += diff === 0 ? 0.5 : Number(diff * (truth[i] - truth[j]) > 0);
    }
  return correct / ((n * (n - 1)) / 2);
}
console.log(process.version);
console.table([measure(100, 600), measure(1000, 3000)]);
for (const size of [2, 3]) {
  for (const active of [false, true]) {
    const scores = Array.from({ length: 10 }, (_, seed) => simulate(seed, active, size));
    console.log({ size, active, accuracy: scores.reduce((a, b) => a + b, 0) / scores.length });
  }
}
