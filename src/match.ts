import { covariance, fisher, type Model } from "./model.ts";

// 전수 탐색이 비싼 경우에만 표본 수를 제한한다.
export const search = { pool: 64, candidates: 512 };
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

export function options(n: number, size: number, focused: boolean, rng: () => number) {
  const offset = Number(focused),
    count = choose(n - offset, size - offset);
  const ranks = new Set<number>();
  // Floyd 비복원 추출 후 조합 번호를 이항 계수로 분해한다.
  for (let i = Math.max(0, count - search.candidates); i < count; i++) {
    const r = Math.floor(rng() * (i + 1));
    ranks.add(ranks.has(r) ? i : r);
  }
  return Array.from(ranks, (rank) => {
    const ids = focused ? [0] : [];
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

export function candidates(
  items: number[],
  size: number,
  seed: number,
  focus?: number,
  exclude?: number[],
) {
  const rng = random(seed);
  const pool = shuffle(
    items.filter((i) => i !== focus),
    rng,
  );
  if (focus !== undefined) {
    if (!items.includes(focus)) throw Error("없는 항목입니다.");
    pool.unshift(focus);
  }
  pool.length = Math.min(pool.length, search.pool);
  const choices = options(pool.length, size, focus !== undefined, rng);
  if (exclude?.length === size && choices.length > 1) {
    const repeat = choices.findIndex((c) => c.every((i) => exclude.includes(pool[i])));
    if (repeat >= 0) choices.splice(repeat, 1);
  }
  const scores = new Float64Array(choices.length);
  return {
    add(model: Model, weight: number) {
      if (!model.counts.size) return; // 사전분포가 같으면 모든 조합의 정보량이 같다.
      const c = covariance(model, pool),
        n = pool.length + 2;
      const keys = [...pool, -2, -3];
      // G = Cᵀ P C, P는 후보 풀의 평균을 빼는 사영 행렬이다.
      const gram = new Float64Array(n * n);
      const sums = new Float64Array(n);
      for (let r = 0; r < pool.length; r++)
        for (let i = 0; i < n; i++) {
          const v = c[r * n + i];
          sums[i] += v;
          for (let j = 0; j <= i; j++) gram[i * n + j] += v * c[r * n + j];
        }
      for (let i = 0; i < n; i++)
        for (let j = 0; j <= i; j++) {
          gram[j * n + i] = gram[i * n + j] -= (sums[i] * sums[j]) / pool.length;
        }
      const cache = new Map<string, number>();
      for (const [i, choice] of choices.entries()) {
        const signature = choice.filter((x) => model.counts.has(pool[x])).join(",");
        let gain = cache.get(signature);
        if (gain === undefined) {
          const columns = [...choice, n - 2, n - 1];
          const info = fisher(Float64Array.from(columns, (j) => model.location.get(keys[j]) ?? 0));
          gain = reduction(info, c, gram, columns, n);
          cache.set(signature, gain);
        }
        scores[i] += weight * gain;
      }
    },
    best() {
      const best = Math.max(...scores);
      const top = choices.filter((_, i) => best - scores[i] <= 1e-10 * best);
      const chosen = top[Math.floor(rng() * top.length)];
      return shuffle(
        chosen.map((i) => pool[i]),
        rng,
      );
    },
  };
}

// Woodbury 항등식에 따라 tr((I + F C)⁻¹ F G)를 작은 선형계 하나로 계산한다.
function reduction(f: Float64Array, c: Float64Array, g: Float64Array, cols: number[], stride: number) {
  const n = cols.length,
    a = new Float64Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      let value = Number(i === j);
      for (let k = 0; k < n; k++) value += f[i * n + k] * c[cols[k] * stride + cols[j]];
      a[i * n + j] = value;
    }
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r * n + i]) > Math.abs(a[pivot * n + i])) pivot = r;
    if (i !== pivot)
      for (const m of [a, f])
        for (let j = 0; j < n; j++) {
          const v = m[i * n + j];
          m[i * n + j] = m[pivot * n + j];
          m[pivot * n + j] = v;
        }
    const d = a[i * n + i];
    for (let j = 0; j < n; j++) {
      f[i * n + j] /= d;
      a[i * n + j] /= d;
    }
    for (let r = 0; r < n; r++) {
      if (i === r) continue;
      const ratio = a[r * n + i];
      for (let j = 0; j < n; j++) {
        a[r * n + j] -= ratio * a[i * n + j];
        f[r * n + j] -= ratio * f[i * n + j];
      }
    }
  }
  let result = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) result += f[i * n + j] * g[cols[i] * stride + cols[j]];
  return Math.max(0, result);
}
