import { eliminationOrder, Precision } from "./matrix.ts";

export type Observation = { groups: number[][]; count: number };
export const tolerance = 1e-13;
const maxSteps = 100;
const armijo = 0.25;

// 비어 있지 않은 각 부분집합이 하나의 선택지다. 마지막 두 좌표는 2인·3인 동률의 로그 가중치다.
function features(size: number) {
  return Array.from({ length: (1 << size) - 1 }, (_, index) => {
    const bits = Array.from({ length: size }, (_, i) => ((index + 1) >> i) & 1);
    const width = bits.reduce((a, b) => a + b, 0);
    return [...bits.map((x) => x / width), Number(width === 2), Number(width === 3)];
  });
}
const choices = [[], [], features(2), features(3)];
type Stage = { ids: number[]; selected: number; count: number; offsets: number[] };

function stagesOf(rows: Observation[], index: Map<number, number>) {
  const stages: Stage[] = [];
  const neighbors = Array.from({ length: index.size + 2 }, () => new Set<number>());
  for (const { groups, count } of rows) {
    const remaining = groups.flat().map((id) => index.get(id)!);
    for (const group of groups) {
      if (remaining.length < 2) break;
      const ids = [...remaining].sort((a, b) => a - b);
      const chosen = remaining.splice(0, group.length);
      const selected = chosen.reduce((mask, id) => mask | (1 << ids.indexOf(id)), 0) - 1;
      ids.push(index.size, index.size + 1);
      for (const [i, r] of ids.entries()) for (let j = 0; j < i; j++) neighbors[r].add(ids[j]);
      stages.push({ ids, selected, count, offsets: [] });
    }
  }
  const precision = new Precision(neighbors);
  for (const { ids, offsets } of stages) {
    for (let i = 0; i < ids.length; i++)
      for (let j = 0; j < i; j++) offsets.push(precision.offsets[ids[i]].get(ids[j])!);
  }
  return { stages, precision };
}

function logSumExp(x: Float64Array, ids: number[], probs: Float64Array) {
  const options = choices[ids.length - 2];
  let max = -Infinity;
  for (let a = 0; a < options.length; a++) {
    let score = 0;
    for (let j = 0; j < ids.length; j++) score += options[a][j] * x[ids[j]];
    probs[a] = score;
    max = Math.max(max, score);
  }
  let sum = 0;
  for (let a = 0; a < options.length; a++) sum += probs[a] = Math.exp(probs[a] - max);
  for (let a = 0; a < options.length; a++) probs[a] /= sum;
  return max + Math.log(sum);
}

function moments(ids: number[], p: Float64Array, mean: Float64Array, cov: Float64Array) {
  const n = ids.length,
    options = choices[n - 2];
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let a = 0; a < options.length; a++) m += p[a] * options[a][i];
    mean[i] = m;
    for (let j = 0; j <= i; j++) {
      let second = 0;
      for (let a = 0; a < options.length; a++) second += p[a] * options[a][i] * options[a][j];
      cov[i * n + j] = cov[j * n + i] = second - m * mean[j];
    }
  }
}

// 3자 대결에서 단독 1위를 뽑았을 때만 두 번째 선택이 정보를 준다.
export function fisher(x: Float64Array) {
  const n = x.length,
    ids = Array.from(x.keys()),
    p = new Float64Array(7);
  const result = new Float64Array(n * n);
  logSumExp(x, ids, p);
  moments(ids, p, new Float64Array(n), result);
  if (n === 5)
    for (let first = 0; first < 3; first++) {
      const rest = ids.filter((i) => i !== first);
      const sub = fisher(Float64Array.from(rest, (i) => x[i]));
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++)
          result[rest[i] * n + rest[j]] += p[(1 << first) - 1] * sub[i * 4 + j];
    }
  return result;
}

export type Location = Map<number, number>;
export function fit(rows: Observation[], sigma: number, start?: Location) {
  const counts = new Map<number, number>();
  for (const { groups, count } of rows)
    for (const group of groups) for (const id of group) counts.set(id, (counts.get(id) ?? 0) + count);
  // 덜 연결된 항목을 먼저 제거하고 모든 항목과 연결된 동률 모수는 끝에 둔다.
  const ids = eliminationOrder(
    [...counts.keys()].sort((a, b) => a - b),
    rows.map((r) => r.groups),
  );
  const index = new Map(ids.map((id, i) => [id, i]));
  const { precision: hessian, stages } = stagesOf(rows, index);
  const n = ids.length + 2,
    variance = sigma * sigma;
  const x = Float64Array.from([...ids, -2, -3], (id) => start?.get(id) ?? 0);
  const trial = new Float64Array(n),
    gradient = new Float64Array(n);
  const p = new Float64Array(7),
    mean = new Float64Array(5),
    cov = new Float64Array(25);
  function evaluate(at: Float64Array, derive: boolean) {
    let value = 0;
    for (let i = 0; i < n; i++) {
      const precision = i < ids.length ? 1 / variance : 1;
      value += 0.5 * at[i] ** 2 * precision;
      if (derive) {
        gradient[i] = at[i] * precision;
        hessian.diagonal[i] = precision;
      }
    }
    if (derive) hessian.values.fill(0);
    for (const { ids, selected, count, offsets } of stages) {
      const size = ids.length,
        observed = choices[size - 2][selected];
      let loss = logSumExp(at, ids, p);
      for (let j = 0; j < size; j++) loss -= observed[j] * at[ids[j]];
      value += count * loss;
      if (!derive) continue;
      moments(ids, p, mean, cov);
      let k = 0;
      for (let i = 0; i < size; i++) {
        gradient[ids[i]] += count * (mean[i] - observed[i]);
        hessian.diagonal[ids[i]] += count * cov[i * size + i];
        for (let j = 0; j < i; j++) hessian.values[offsets[k++]] += count * cov[i * size + j];
      }
    }
    return value;
  }

  for (let iteration = 0; iteration < maxSteps; iteration++) {
    const value = evaluate(x, true);
    const step = hessian.solve(gradient);
    let decrement = 0;
    for (let i = 0; i < n; i++) decrement += step[i] * gradient[i];
    if (!Number.isFinite(decrement) || decrement < 0) break;
    if (decrement <= tolerance * Math.max(1, value)) {
      if (decrement > 0) {
        for (let i = 0; i < n; i++) x[i] -= step[i];
        evaluate(x, true);
      }
      const location = new Map([...ids, -2, -3].map((id, i) => [id, x[i]]));
      index.set(-2, n - 2);
      index.set(-3, n - 1);
      return { factor: hessian.factorize(), index, location, variance, counts };
    }
    let scale = 1;
    while (scale > Number.EPSILON) {
      for (let i = 0; i < n; i++) trial[i] = x[i] - scale * step[i];
      if (evaluate(trial, false) <= value - armijo * scale * decrement) break;
      scale /= 2;
    }
    if (scale <= Number.EPSILON) break;
    x.set(trial);
  }
  throw Error("점수가 수렴하지 않아 저장하지 않았습니다.");
}

export type Model = ReturnType<typeof fit>;
export function covariance(model: Model, ids: number[]) {
  const { factor, index, variance } = model;
  const keys = [...ids, -2, -3];
  const result = new Float64Array(keys.length ** 2);
  const known = keys
    .map((id, i) => ({ i, at: index.get(id) ?? -1 }))
    .filter(({ i, at }) => {
      if (at < 0) result[i * keys.length + i] = variance;
      return at >= 0;
    })
    .sort((a, b) => a.at - b.at);
  const rhs = factor.inverseColumns(known.map((k) => k.at));
  for (let a = 0; a < known.length; a++)
    for (let b = 0; b <= a; b++) {
      const i = known[a].i,
        j = known[b].i;
      let value = 0;
      for (let k = known[a].at * known.length; k < rhs.length; k += known.length)
        value += rhs[k + a] * rhs[k + b];
      result[i * keys.length + j] = result[j * keys.length + i] = value;
    }
  return result;
}

// 표준정규 적분의 꼬리와 softmax 기울기로 사다리꼴 격자의 간격을 정한다.
function grid(spread: number) {
  const budget = -Math.log(1e-12),
    radius = Math.sqrt(2 * budget);
  const a = Math.min(radius, (2 * Math.PI) / (3 * spread));
  const step = (2 * Math.PI * a) / (budget + (a * a) / 2),
    width = Math.ceil(radius / step);
  return Array.from({ length: 2 * width + 1 }, (_, i) => {
    const z = (i - width) * step;
    return { z, w: Math.exp(-0.5 * z * z) };
  });
}

export function predict(model: Model, a: number, b: number) {
  const c = covariance(model, [a, b]);
  const sd = Math.sqrt(c[10]),
    slope = (c[2] - c[6]) / sd;
  const diff = Math.sqrt(Math.max(0, c[0] + c[5] - 2 * c[1] - slope * slope));
  const delta = (model.location.get(a) ?? 0) - (model.location.get(b) ?? 0);
  const outer = grid(Math.max(Math.abs(slope), sd + Math.abs(slope) / 2)),
    inner = grid(diff);
  let left = 0,
    draw = 0,
    right = 0;
  for (const u of outer) {
    const tie = Math.exp(model.location.get(-2)! + sd * u.z);
    for (const v of inner) {
      const win = Math.exp((delta + slope * u.z + diff * v.z) / 2);
      const mass = (u.w * v.w) / (win + tie + 1 / win);
      left += win * mass;
      draw += tie * mass;
      right += mass / win;
    }
  }
  return [left, draw, right].map((x) => x / (left + draw + right));
}
