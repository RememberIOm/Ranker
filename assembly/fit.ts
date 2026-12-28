import { Choice } from "./choice";
import { cholesky } from "./factor";
import { minimumDegree } from "./order";
// biome-ignore lint/style/useImportType: AssemblyScript에는 type import가 없다.
import { Columns, Precision } from "./precision";

// 사용자에게 표시할 오류는 런타임의 소스 파일·행 번호를 덧붙이지 않는다.
declare function fail(message: string): void;

const maxSteps = 100;
const armijo = 0.25;

// 입력 한 행은 응답 순서의 항목 세 칸과 선택된 그룹 크기다. 빈 칸에는 항목 수를 넣는다.
function orderOf(stages: Uint16Array, n: i32): Uint16Array {
  const width = (n + 31) >>> 5;
  const graph = new Uint32Array(n * width);
  for (let at = 0; at < stages.length; at += 4)
    for (let i = 1; i < 3; i++) {
      const a: i32 = stages[at + i];
      if (a === n) break;
      for (let j = 0; j < i; j++) {
        const b: i32 = stages[at + j];
        graph[a * width + (b >>> 5)] |= 1 << b;
        graph[b * width + (a >>> 5)] |= 1 << a;
      }
    }
  return minimumDegree(graph, n);
}

// 소거 순서로 정렬하면서 관측된 그룹을 비트 마스크로 바꾼다.
function reorder(stages: Uint16Array, order: Uint16Array): void {
  const n = order.length;
  const index = new Uint16Array(n + 1);
  for (let i = 0; i < n; i++) index[order[i]] = u16(i);
  index[n] = u16(n);
  for (let at = 0; at < stages.length; at += 4) {
    const width: i32 = stages[at + 3];
    let mask = 0;
    for (let i = 0; i < 3; i++) {
      const id = index[stages[at + i]];
      let j = i;
      while (j && stages[at + j - 1] > id) {
        stages[at + j] = stages[at + j - 1];
        j--;
      }
      stages[at + j] = id;
      if (i < width) mask = (1 << (i + 1)) - 1;
      else mask = (mask & ((1 << j) - 1)) | ((mask >> j) << (j + 1));
    }
    stages[at + 3] = u16(mask);
  }
}

// 아래 삼각 좌표를 일시적인 정수 표로 변환한다. 반복 계산에는 단계별 CSR 위치만 남긴다.
function pattern(stages: Uint16Array, items: i32, offsets: Int32Array): Precision {
  const n = items + 2;
  const edges = new Int32Array((n * (n - 1)) / 2);
  const ptr = new Int32Array(n + 1);
  const cursor = new Int32Array(n);
  let cols = new Uint16Array(0);
  for (let pass = 0; pass < 2; pass++) {
    let pos = 0;
    for (let at = 0; at < stages.length; at += 4) {
      const size = stages[at + 2] === items ? 2 : 3;
      for (let i = 1; i < size + 2; i++) {
        const row: i32 = i < size ? i32(stages[at + i]) : items + i - size;
        for (let j = 0; j < i; j++) {
          const col: i32 = j < size ? i32(stages[at + j]) : items;
          const key = (row * (row - 1)) / 2 + col;
          if (!pass) {
            if (!edges[key]) {
              edges[key] = -1;
              ptr[row + 1]++;
            }
          } else {
            if (edges[key] < 0) {
              const k = cursor[row]++;
              cols[k] = u16(col);
              edges[key] = k;
            }
            offsets[pos++] = edges[key];
          }
        }
      }
    }
    if (!pass) {
      for (let i = 0; i < n; i++) {
        cursor[i] = ptr[i];
        ptr[i + 1] += ptr[i];
      }
      cols = new Uint16Array(ptr[n]);
    }
  }
  return new Precision(ptr, cols);
}

class Objective {
  stages: Uint16Array;
  counts: Float64Array;
  prior: f64;
  offsets: Int32Array;
  hessian: Precision;
  gradient: Float64Array;
  choice: Choice = new Choice();

  constructor(stages: Uint16Array, counts: Float64Array, variance: f64, items: i32) {
    this.stages = stages;
    this.counts = counts;
    this.prior = 1 / variance;
    const offsets = new Int32Array(10 * counts.length);
    this.offsets = offsets;
    this.hessian = pattern(stages, items, offsets);
    this.gradient = new Float64Array(items + 2);
  }

  evaluate(x: Float64Array): f64 {
    const items = x.length - 2;
    const g = this.gradient,
      d = this.hessian.diagonal,
      values = this.hessian.values;
    let value = 0.0;
    for (let i = 0; i < x.length; i++) {
      const precision = i < items ? this.prior : 1.0;
      value += 0.5 * (x[i] * x[i]) * precision;
      g[i] = x[i] * precision;
      d[i] = precision;
    }
    values.fill(0);
    const choice = this.choice,
      stages = this.stages;
    let pos = 0;
    for (let at = 0; at < stages.length; at += 4) {
      const a = stages[at],
        b = stages[at + 1],
        c = stages[at + 2];
      const size = c === items ? 2 : 3;
      const count = this.counts[at >>> 2];
      const mask: i32 = stages[at + 3],
        width = popcnt(mask);
      let loss = choice.evaluate(x[a], x[b], x[c], x[items], x[items + 1], size);
      const unit = 1.0 / f64(width);
      for (let i = 0; i < size + 2; i++) {
        const row: i32 = i < size ? i32(stages[at + i]) : items + i - size;
        const observed = i < size ? (mask & (1 << i) ? unit : 0.0) : f64(width === i - size + 2);
        loss -= observed * x[row];
        g[row] += count * (choice.mean[i] - observed);
        const base = i * (size + 2);
        d[row] += count * choice.cov[base + i];
        for (let j = 0; j < i; j++, pos++) values[this.offsets[pos]] += count * choice.cov[base + j];
      }
      value += count * loss;
    }
    return value;
  }

  minimize(x: Float64Array, tolerance: f64): void {
    const n = x.length,
      trial = new Float64Array(n);
    const h = this.hessian,
      step = h.step;
    let value = this.evaluate(x);
    for (let iteration = 0; iteration < maxSteps; iteration++) {
      if (!h.solve(this.gradient)) fail("점수의 계산 오차가 허용 범위를 넘었습니다.");
      let decrement = 0.0;
      for (let i = 0; i < n; i++) decrement += step[i] * this.gradient[i];
      if (!Number.isFinite(decrement) || decrement < 0) break;
      if (decrement <= tolerance * max(1.0, value)) {
        if (decrement > 0) {
          for (let i = 0; i < n; i++) x[i] -= step[i];
          this.evaluate(x);
        }
        return;
      }
      let scale = 1.0;
      while (scale > f64.EPSILON) {
        for (let i = 0; i < n; i++) trial[i] = x[i] - scale * step[i];
        // 승인된 점의 기울기와 Hessian을 바로 다음 반복에서 사용한다.
        const next = this.evaluate(trial);
        if (next <= value - armijo * scale * decrement) {
          value = next;
          break;
        }
        scale /= 2;
      }
      if (scale <= f64.EPSILON) break;
      x.set(trial);
    }
    fail("점수가 수렴하지 않아 저장하지 않았습니다.");
    unreachable();
  }
}

class Fit {
  order!: Uint16Array;
  location!: Float64Array;
  factor!: Columns;
}

export function fit(
  stages: Uint16Array,
  counts: Float64Array,
  start: Float64Array,
  variance: f64,
  tolerance: f64,
): Fit {
  const items = start.length - 2;
  const order = orderOf(stages, items);
  reorder(stages, order);
  const location = start.slice();
  for (let i = 0; i < items; i++) location[i] = start[order[i]];
  const objective = new Objective(stages, counts, variance, items);
  objective.minimize(location, tolerance);
  const factor = objective.hessian.expand();
  cholesky(factor.ptr, factor.rows, factor.values);
  return { order, location, factor };
}
