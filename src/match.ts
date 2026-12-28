import { scoreCandidates } from "./matrix.ts";
import { covariance, type Model } from "./model.ts";

// 전수 탐색이 비싼 경우에만 표본 수를 제한한다.
const search = { pool: 64, candidates: 512 };
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(values: number[], rng: () => number) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}
function choose(n: number, k: number) {
  let count = 1;
  for (let i = 1; i <= k; i++) count = (count * (n - i + 1)) / i;
  return count;
}

export function options(n: number, size: number, offset: number, rng: () => number) {
  const count = choose(n - offset, size - offset);
  const ranks = new Set<number>();
  // Floyd 비복원 추출 후 조합 번호를 이항 계수로 분해한다.
  for (let i = Math.max(0, count - search.candidates); i < count; i++) {
    const r = Math.floor(rng() * (i + 1));
    ranks.add(ranks.has(r) ? i : r);
  }
  return Array.from(ranks, (rank) => {
    const ids: number[] = [];
    for (let i = 0; i < offset; i++) ids.push(i);
    let j = n - offset - 1;
    for (let k = size - offset; k > 0; k--) {
      while (choose(j, k) > rank) j--;
      ids.push(j + offset);
      rank -= choose(j, k);
      j--;
    }
    return ids;
  });
}

type Criterion = { model: Model; weight: number; response: number };

export function selectMatch(
  items: number[],
  size: number,
  seed: number,
  criteria: Criterion[],
  focus?: number,
  exclude?: number[],
) {
  const rng = random(seed);
  const known = (id: number) => criteria.some(({ model }) => model.counts.has(id));
  // 직전 대결을 모두 건너뛴 경우 미평가 항목을 곧바로 강제 배정하지 않는다.
  const rest = exclude?.filter((id) => id !== focus && !known(id)) ?? [];
  const pool = shuffle(
    items.filter((id) => id !== focus && (items.length - rest.length < size || !rest.includes(id))),
    rng,
  );
  let fixed = 0;
  if (focus !== undefined) {
    if (!items.includes(focus)) throw Error("없는 항목입니다.");
    pool.unshift(focus);
    fixed = 1;
  } else {
    // 풀을 자르기 전에 한 번도 평가받지 않은 항목부터 배정한다.
    for (let i = 0; i < pool.length && fixed < size; i++) {
      if (known(pool[i])) continue;
      [pool[fixed], pool[i]] = [pool[i], pool[fixed]];
      fixed++;
    }
    if (fixed === size) {
      const first = pool.slice(0, size);
      if (pool.length === size || exclude?.length !== size || !first.every((id) => exclude.includes(id)))
        return first;
      fixed--;
    }
  }
  pool.length = Math.min(pool.length, search.pool);
  const choices = options(pool.length, size, fixed, rng);
  if (exclude?.length === size && choices.length > 1) {
    const repeat = choices.findIndex((c) => c.every((i) => exclude.includes(pool[i])));
    if (repeat >= 0) choices.splice(repeat, 1);
  }
  if (choices.length === 1 || criteria.every(({ model }) => !model.counts.size)) {
    return shuffle(
      choices[Math.floor(rng() * choices.length)].map((i) => pool[i]),
      rng,
    );
  }
  const n = pool.length + 2;
  const keys = [...pool, -2, -3];
  const total = new Float64Array(pool.length);
  const joint = new Float64Array(n * n);
  const sources = criteria.map(({ model, weight, response }) => {
    const c = covariance(model, pool);
    const means = Float64Array.from(keys, (id) => model.location.get(id) ?? 0);
    for (let i = 0; i < pool.length; i++) total[i] += weight * means[i];
    for (let i = 0; i < joint.length; i++) joint[i] += weight * weight * c[i];
    return { c, means, scale: weight * weight * response };
  });
  const loss = rankLoss(total, joint, n, focus !== undefined);
  const scores = new Float64Array(choices.length);
  const candidates = new Uint16Array(choices.length * size);
  for (let i = 0; i < choices.length; i++) candidates.set(choices[i], i * size);
  for (const { c, means, scale } of sources) {
    const gains = scoreCandidates(loss, c, means, candidates, size);
    for (let i = 0; i < scores.length; i++) scores[i] += scale * gains[i];
  }
  const best = Math.max(...scores);
  const top = choices.filter((_, i) => best - scores[i] <= 1e-10 * best);
  const chosen = top[Math.floor(rng() * top.length)];
  return shuffle(
    chosen.map((i) => pool[i]),
    rng,
  );
}

// 종합 점수 차이 D가 정규분포일 때 순서를 틀려 잃는 점수의 기댓값은
// (E|D| - |E D|) / 2다. 평균을 고정한 분산 미분은 D의 0에서의 밀도에 비례한다.
function rankLoss(mu: Float64Array, c: Float64Array, n: number, focused: boolean) {
  const loss = new Float64Array(n * n);
  let max = -Infinity;
  // 확실한 순서만 남아 모든 밀도가 0으로 반올림되는 경우에도 상대 비율을 보존한다.
  for (let i = 1; i < mu.length; i++) {
    for (let j = 0; j < (focused ? 1 : i); j++) {
      const variance = c[i * n + i] + c[j * n + j] - 2 * c[i * n + j];
      const logDensity = -0.5 * (Math.log(variance) + (mu[i] - mu[j]) ** 2 / variance);
      loss[i * n + j] = logDensity;
      max = Math.max(max, logDensity);
    }
  }
  for (let i = 1; i < mu.length; i++) {
    for (let j = 0; j < (focused ? 1 : i); j++) {
      const density = Math.exp(loss[i * n + j] - max);
      loss[i * n + i] += density;
      loss[j * n + j] += density;
      loss[i * n + j] = loss[j * n + i] = -density;
    }
  }
  return loss;
}
