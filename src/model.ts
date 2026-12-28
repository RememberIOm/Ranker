import { eliminationOrder, Precision } from "./matrix.ts";

export type Observation = { groups: number[][]; count: number };
export const tolerance = 1e-13;
const maxSteps = 100;
const armijo = 0.25;

// 선택지의 번호는 동률 그룹에 속하는 항목의 비트 마스크다.
// 2인·3인 동률 모수는 항목별 점수 뒤에 둔다.
function features(size: number) {
  return Array.from({ length: 1 << size }, (_, mask) => {
    const bits = Array.from({ length: size }, (_, i) => (mask >> i) & 1);
    const width = bits.reduce((a, b) => a + b, 0);
    return [...bits.map((x) => x / (width || 1)), Number(width === 2), Number(width === 3)];
  });
}
const choices = [[], [], features(2), features(3)];
type Stage = { ids: number[]; observed: number[]; count: number; offsets: number[] };

function stagesOf(rows: Observation[], index: Map<number, number>) {
  const stages: Stage[] = [];
  const neighbors = Array.from({ length: index.size + 2 }, () => new Set<number>());
  for (const { groups, count } of rows) {
    const remaining: number[] = [];
    for (const group of groups) for (const id of group) remaining.push(index.get(id)!);
    let start = 0;
    for (const group of groups) {
      const size = remaining.length - start;
      if (size < 2) break;
      const ids = remaining.slice(start);
      // 항목 수가 적으므로 삽입 정렬로 대각선 아래의 좌표를 정한다.
      for (let i = 1; i < size; i++) {
        const v = ids[i];
        let j = i;
        while (j && ids[j - 1] > v) {
          ids[j] = ids[j - 1];
          j--;
        }
        ids[j] = v;
      }
      let mask = 0;
      for (let i = 0; i < group.length; i++) mask |= 1 << ids.indexOf(remaining[start++]);
      ids.push(index.size, index.size + 1);
      // 다음 단계의 모든 간선은 첫 단계에서 이미 추가됐다.
      if (group === groups[0])
        for (let i = 1; i < ids.length; i++) for (let j = 0; j < i; j++) neighbors[ids[i]].add(ids[j]);
      stages.push({ ids, observed: choices[size][mask], count, offsets: [] });
    }
  }
  const precision = new Precision(neighbors);
  for (const { ids, offsets } of stages) {
    for (let i = 0; i < ids.length; i++)
      for (let j = 0; j < i; j++) offsets.push(precision.offsets[ids[i]].get(ids[j])!);
  }
  return { stages, precision };
}

// 부분집합의 평균과 동률 가중치로 logit을 직접 구성한다.
function logSumExp(x: Float64Array, ids: number[], p: Float64Array, normalize: boolean) {
  const size = ids.length - 2,
    stop = 1 << size;
  const pair = x[ids[size]];
  let max = -Infinity;
  for (let i = 0; i < size; i++) {
    const bit = 1 << i;
    const v = x[ids[i]];
    p[bit] = v;
    max = Math.max(max, v);
    for (let j = 0; j < i; j++) {
      const tie = (v + x[ids[j]]) * 0.5 + pair;
      p[bit | (1 << j)] = tie;
      max = Math.max(max, tie);
    }
  }
  if (size === 3) {
    const third = 1 / 3;
    p[7] = x[ids[0]] * third + x[ids[1]] * third + x[ids[2]] * third + x[ids[4]];
    max = Math.max(max, p[7]);
  }
  let sum = 0;
  for (let a = 1; a < stop; a++) sum += p[a] = Math.exp(p[a] - max);
  if (normalize) for (let a = 1; a < stop; a++) p[a] /= sum;
  return max + Math.log(sum);
}

// i의 특징량은 단독 선택에서 1, 2인 동률에서 1/2, 전원 동률에서 1/3이다.
// 이 확률 질량만 모아 E[XXᵀ] - E[X]E[X]ᵀ을 계산한다.
function moments(n: number, p: Float64Array, mean: Float64Array, cov: Float64Array) {
  const pair = n - 2,
    triple = n - 1;
  const all = pair === 3 ? p[7] : 0;
  const ties = pair === 3 ? p[3] + p[5] + p[6] : p[3];
  mean[pair] = ties;
  mean[triple] = all;
  cov[pair * n + pair] = ties;
  cov[triple * n + triple] = all;
  cov[triple * n + pair] = 0;
  for (let i = 0; i < pair; i++) {
    const bit = 1 << i;
    let shared = 0;
    for (let j = 0; j < pair; j++) {
      if (i === j) continue;
      const mass = p[bit | (1 << j)];
      shared += mass;
      if (j < i) cov[i * n + j] = mass / 4 + all / 9;
    }
    mean[i] = p[bit] + shared / 2 + all / 3;
    cov[i * n + i] = p[bit] + shared / 4 + all / 9;
    cov[pair * n + i] = shared / 2;
    cov[triple * n + i] = all / 3;
  }
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) cov[j * n + i] = cov[i * n + j] -= mean[i] * mean[j];
}

const full = [[], [], [0, 1, 2, 3], [0, 1, 2, 3, 4]];
const rest = [0, 1, 2].map((first) => full[3].filter((i) => i !== first));

// 한 후보 풀에서 작업 배열을 공유한다. 단독 1위가 있을 때만 두 번째 선택이 정보를 준다.
export class Fisher {
  private p = new Float64Array(8);
  private next = new Float64Array(8);
  private mean = new Float64Array(5);
  private sub = new Float64Array(16);

  evaluate(x: Float64Array, result: Float64Array) {
    const n = x.length;
    logSumExp(x, full[n - 2], this.p, true);
    moments(n, this.p, this.mean, result);
    if (n === 5)
      for (let first = 0; first < 3; first++) {
        const ids = rest[first];
        logSumExp(x, ids, this.next, true);
        moments(ids.length, this.next, this.mean, this.sub);
        for (let i = 0; i < ids.length; i++)
          for (let j = 0; j < ids.length; j++)
            result[ids[i] * n + ids[j]] += this.p[1 << first] * this.sub[i * ids.length + j];
      }
  }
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
  const p = new Float64Array(8),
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
    for (const { ids, observed, count, offsets } of stages) {
      const size = ids.length;
      let loss = logSumExp(at, ids, p, derive);
      for (let j = 0; j < size; j++) loss -= observed[j] * at[ids[j]];
      value += count * loss;
      if (!derive) continue;
      moments(size, p, mean, cov);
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
