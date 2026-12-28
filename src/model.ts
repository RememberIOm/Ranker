import { estimate } from "./matrix.ts";

export type Observation = { groups: number[][]; count: number };
export const tolerance = 1e-13;

export type Location = Map<number, number>;
export function fit(rows: Observation[], sigma: number, start?: Location) {
  const counts = new Map<number, number>();
  for (const { groups, count } of rows)
    for (const group of groups) for (const id of group) counts.set(id, (counts.get(id) ?? 0) + count);
  const ids = [...counts.keys()].sort((a, b) => a - b);
  const index = new Map(ids.map((id, i) => [id, i]));
  // 한 응답은 최대 두 단계다. 단독 1위를 뽑은 3자 대결만 두 번째 단계가 있다.
  const stages = new Uint16Array(rows.length * 8);
  const weights = new Float64Array(rows.length * 2);
  let length = 0;
  for (const { groups, count } of rows) {
    const at = length * 4;
    let k = at;
    for (const group of groups) for (const id of group) stages[k++] = index.get(id)!;
    if (k === at + 2) stages[k] = ids.length;
    stages[at + 3] = groups[0].length;
    weights[length++] = count;
    if (k === at + 3 && groups[0].length === 1) {
      stages[at + 4] = stages[at + 1];
      stages[at + 5] = stages[at + 2];
      stages[at + 6] = ids.length;
      stages[at + 7] = groups[1].length;
      weights[length++] = count;
    }
  }
  const variance = sigma * sigma;
  const initial = Float64Array.from([...ids, -2, -3], (id) => start?.get(id) ?? 0);
  const {
    order,
    location: x,
    factor,
  } = estimate(
    stages.subarray(0, length * 4),
    weights.subarray(0, length),
    initial,
    variance,
    tolerance,
  );
  const location: Location = new Map();
  index.clear();
  for (let i = 0; i < x.length; i++) {
    const id = i < ids.length ? ids[order[i]] : i === ids.length ? -2 : -3;
    index.set(id, i);
    location.set(id, x[i]);
  }
  return { factor, index, location, variance, counts };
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
  const matrix = factor.covariance(known.map((k) => k.at));
  for (let a = 0; a < known.length; a++)
    for (let b = 0; b <= a; b++) {
      const i = known[a].i,
        j = known[b].i;
      result[i * keys.length + j] = result[j * keys.length + i] = matrix[a * known.length + b];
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
