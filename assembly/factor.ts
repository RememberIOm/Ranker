export { bounds, minimumDegree } from "./order";

// 열마다 대각 원소부터 행 번호순으로 정렬한 CSC 형식이다.
// 소거 그래프에서 같은 열에 속한 후속 행들은 모두 서로 연결되어 있다.
// 두 열의 남은 길이가 같으면 행 번호도 같으므로 연속한 메모리를 바로 갱신한다.
function subtract(dst: usize, src: usize, x: f64, count: i32): void {
  const weight = f64x2.splat(x);
  for (; count >= 2; count -= 2) {
    v128.store(dst, f64x2.sub(v128.load(dst), f64x2.mul(weight, v128.load(src))));
    dst += 16;
    src += 16;
  }
  if (count) store<f64>(dst, load<f64>(dst) - x * load<f64>(src));
}

export function cholesky(ptr: Int32Array, row: Uint16Array, a: Float64Array): Float64Array {
  for (let i = 0; i + 1 < ptr.length; i++) {
    const start = ptr[i],
      end = ptr[i + 1];
    if (!(a[start] > 0)) throw new Error("점수의 불확실성을 계산하지 못했습니다.");
    const pivot = Math.sqrt(a[start]);
    a[start] = pivot;
    for (let k = start + 1; k < end; k++) a[k] /= pivot;
    for (let k = start + 1; k < end; k++) {
      const j: i32 = row[k];
      let dest = ptr[j];
      const x = a[k];
      if (end - k === ptr[j + 1] - dest) {
        subtract(a.dataStart + dest * 8, a.dataStart + k * 8, x, end - k);
      } else {
        for (let t = k; t < end; t++) {
          const r = row[t];
          while (row[dest] < r) dest++;
          a[dest] -= x * a[t];
        }
      }
    }
  }
  return a;
}

// Takahashi 재귀식. 역행렬의 아래 삼각 부분만 저장하고 대칭인 두 항을 함께 누적한다.
export function variances(ptr: Int32Array, row: Uint16Array, a: Float64Array): Float64Array {
  const result = new Float64Array(ptr.length - 1);
  const inv = new Float64Array(a.length);
  const origin = inv.dataStart,
    data = a.dataStart;
  for (let i = result.length - 1; i >= 0; i--) {
    const start = ptr[i],
      end = ptr[i + 1];
    for (let k = start + 1; k < end; k++) {
      const j: i32 = row[k];
      let src = ptr[j];
      const x = a[k];
      let sum = inv[src] * x;
      if (end - k === ptr[j + 1] - src) {
        let t = k + 1;
        let other = origin + (src + 1) * 8;
        const weight = f64x2.splat(x);
        let dot = f64x2.splat(0);
        for (; t + 1 < end; t += 2) {
          const v = v128.load(other);
          const dst = origin + t * 8;
          dot = f64x2.add(dot, f64x2.mul(v, v128.load(data + t * 8)));
          v128.store(dst, f64x2.add(v128.load(dst), f64x2.mul(v, weight)));
          other += 16;
        }
        sum += f64x2.extract_lane(dot, 0) + f64x2.extract_lane(dot, 1);
        if (t < end) {
          const v = load<f64>(other);
          sum += v * a[t];
          inv[t] += v * x;
        }
      } else {
        for (let t = k + 1; t < end; t++) {
          const r = row[t];
          while (row[src] < r) src++;
          const v = inv[src];
          sum += v * a[t];
          inv[t] += v * x;
        }
      }
      inv[k] += sum;
    }
    const pivot = a[start];
    let d = 1 / pivot;
    for (let k = start + 1; k < end; k++) {
      inv[k] = -inv[k] / pivot;
      d -= a[k] * inv[k];
    }
    result[i] = inv[start] = d / pivot;
  }
  return result;
}

// 선택한 열들에 대해 L⁻¹을 적용한다. 인덱스는 오름차순이다.
export function forward(
  ptr: Int32Array,
  row: Uint16Array,
  a: Float64Array,
  indices: Uint16Array,
): Float64Array {
  const width = indices.length;
  const rhs = new Float64Array((ptr.length - 1) * width);
  let used = 0;
  for (let i = 0; i + 1 < ptr.length; i++) {
    const base = i * width,
      start = ptr[i];
    while (used < width && indices[used] === i) {
      rhs[base + used] = 1;
      used++;
    }
    if (!used) continue;
    for (let k = 0; k < used; k++) rhs[base + k] /= a[start];
    for (let j = start + 1; j < ptr[i + 1]; j++)
      subtract(rhs.dataStart + row[j] * width * 8, rhs.dataStart + base * 8, a[j], used);
  }
  return rhs;
}

// 같은 인자를 쓰는 모든 표본을 행 우선으로 묶어 Lᵀ으로 한 번에 푼다.
export function backward(
  ptr: Int32Array,
  row: Uint16Array,
  a: Float64Array,
  rhs: Float64Array,
  width: i32,
): Float64Array {
  for (let i = ptr.length - 2; i >= 0; i--) {
    const base = i * width,
      start = ptr[i];
    for (let j = start + 1; j < ptr[i + 1]; j++)
      subtract(rhs.dataStart + base * 8, rhs.dataStart + row[j] * width * 8, a[j], width);
    for (let k = 0; k < width; k++) rhs[base + k] /= a[start];
  }
  return rhs;
}

// minimal 런타임은 호출이 끝나고 JS로 결과를 복사한 뒤에만 수거한다.
export function collect(): void {
  __collect();
}
