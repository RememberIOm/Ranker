import { Choice } from "./choice";
import { projectLoss } from "./factor";

// 단독 1위를 뽑았을 때만 나머지 두 항목의 Fisher 정보가 추가된다.
function information(main: Choice, rest: Choice, means: Float64Array, cols: Int32Array): void {
  const n = cols.length,
    size = n - 2;
  const pair = means[cols[size]],
    triple = means[cols[size + 1]];
  main.evaluate(means[cols[0]], means[cols[1]], means[cols[2]], pair, triple, size);
  const info = main.cov;
  if (size === 3) {
    for (let first = 0; first < size; first++) {
      const a = first === 0 ? 1 : 0,
        b = first === 2 ? 1 : 2;
      rest.evaluate(means[cols[a]], means[cols[b]], 0, pair, triple, 2);
      const mass = main.p[1 << first];
      for (let i = 0; i < n - 1; i++) {
        const row = i < first ? i : i + 1;
        for (let j = 0; j <= i; j++) {
          const col = j < first ? j : j + 1;
          info[row * n + col] += mass * rest.cov[i * (n - 1) + j];
        }
      }
    }
  }
  for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) info[j * n + i] = info[i * n + j];
}

function swap(m: StaticArray<f64>, n: i32, a: i32, b: i32): void {
  for (let j = 0; j < n; j++) {
    const v = m[a * n + j];
    m[a * n + j] = m[b * n + j];
    m[b * n + j] = v;
  }
}

// Woodbury 항등식에 따라 tr((I + F C)⁻¹ F G)를 작은 선형계 하나로 계산한다.
function reduction(
  f: StaticArray<f64>,
  c: Float64Array,
  g: Float64Array,
  cols: Int32Array,
  stride: i32,
  a: StaticArray<f64>,
): f64 {
  const n = cols.length;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      let value = f64(i === j);
      for (let k = 0; k < n; k++) value += f[i * n + k] * c[cols[k] * stride + cols[j]];
      a[i * n + j] = value;
    }
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r * n + i]) > Math.abs(a[pivot * n + i])) pivot = r;
    if (i !== pivot) {
      swap(a, n, i, pivot);
      swap(f, n, i, pivot);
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
  let result = 0.0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) result += f[i * n + j] * g[cols[i] * stride + cols[j]];
  return max(0.0, result);
}

export function score(
  loss: Float64Array,
  c: Float64Array,
  means: Float64Array,
  candidates: Uint16Array,
  size: i32,
): Float64Array {
  const n = means.length;
  const gram = projectLoss(loss, c, n);
  const gains = new Float64Array(candidates.length / size);
  const cols = new Int32Array(size + 2);
  cols[size] = n - 2;
  cols[size + 1] = n - 1;
  const main = new Choice(),
    rest = new Choice();
  const system = new StaticArray<f64>(cols.length * cols.length);
  for (let i = 0; i < gains.length; i++) {
    for (let j = 0; j < size; j++) cols[j] = candidates[i * size + j];
    information(main, rest, means, cols);
    gains[i] = reduction(main.cov, c, gram, cols, n, system);
  }
  return gains;
}
