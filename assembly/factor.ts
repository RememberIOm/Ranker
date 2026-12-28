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

// 대진 후보 전체에서 한 번만 CᵀLC를 구한다. L의 마지막 두 행과 열은 동률 모수로 모두 0이다.
export function projectLoss(loss: Float64Array, c: Float64Array, n: i32): Float64Array {
  const lc = new Float64Array(n * n);
  const gram = new Float64Array(n * n);
  for (let i = 0; i < n - 2; i++) {
    for (let j = 0; j < n - 2; j++) {
      const w = loss[i * n + j];
      if (w !== 0) subtract(lc.dataStart + i * n * 8, c.dataStart + j * n * 8, -w, n);
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - 2; j++) {
      const v = c[i * n + j];
      if (v !== 0) subtract(gram.dataStart + i * n * 8, lc.dataStart + j * n * 8, -v, i + 1);
    }
    for (let j = 0; j < i; j++) gram[j * n + i] = gram[i * n + j];
  }
  return gram;
}

// 소거 후 남은 행이 모두 이웃이면 남은 부분 전체가 조밀하다.
// 피벗 네 개를 먼저 풀어 뒤쪽 열을 한 번 읽고 쓰면서 네 번 갱신한다.
function denseBlock(ptr: Int32Array, a: Float64Array, first: i32): void {
  const limit = first + 4;
  for (let i = first; i < limit; i++) {
    const start = ptr[i],
      end = ptr[i + 1];
    normalize(a, start, end);
    for (let j = i + 1; j < limit; j++) {
      const k = start + j - i;
      subtract(a.dataStart + ptr[j] * 8, a.dataStart + k * 8, a[k], end - k);
    }
  }
  const origin = a.dataStart;
  for (let j = limit; j + 1 < ptr.length; j++) {
    const dst = origin + ptr[j] * 8;
    const count = ptr[j + 1] - ptr[j];
    const p = origin + (ptr[first + 1] - count) * 8;
    const q = origin + (ptr[first + 2] - count) * 8;
    const r = origin + (ptr[first + 3] - count) * 8;
    const s = origin + (ptr[first + 4] - count) * 8;
    const w = v128.load64_splat(p),
      x = v128.load64_splat(q);
    const y = v128.load64_splat(r),
      z = v128.load64_splat(s);
    subtractFour(dst, count, p, q, r, s, w, x, y, z);
  }
}

function subtractFour(
  dst: usize,
  count: i32,
  p: usize,
  q: usize,
  r: usize,
  s: usize,
  w: v128,
  x: v128,
  y: v128,
  z: v128,
): void {
  for (let left = count; left >= 2; left -= 2) {
    let v = f64x2.sub(v128.load(dst), f64x2.mul(w, v128.load(p)));
    v = f64x2.sub(v, f64x2.mul(x, v128.load(q)));
    v = f64x2.sub(v, f64x2.mul(y, v128.load(r)));
    v128.store(dst, f64x2.sub(v, f64x2.mul(z, v128.load(s))));
    dst += 16;
    p += 16;
    q += 16;
    r += 16;
    s += 16;
  }
  if (count & 1) {
    let v = load<f64>(dst) - f64x2.extract_lane(w, 0) * load<f64>(p);
    v -= f64x2.extract_lane(x, 0) * load<f64>(q);
    v -= f64x2.extract_lane(y, 0) * load<f64>(r);
    store<f64>(dst, v - f64x2.extract_lane(z, 0) * load<f64>(s));
  }
}

function normalize(a: Float64Array, start: i32, end: i32): void {
  if (!(a[start] > 0)) throw new Error("점수의 불확실성을 계산하지 못했습니다.");
  const pivot = Math.sqrt(a[start]);
  a[start] = pivot;
  for (let k = start + 1; k < end; k++) a[k] /= pivot;
}

export function cholesky(ptr: Int32Array, row: Uint16Array, a: Float64Array): Float64Array {
  for (let i = 0; i + 1 < ptr.length; i++) {
    const start = ptr[i],
      end = ptr[i + 1];
    if (end - start === ptr.length - 1 - i && end - start >= 4) {
      denseBlock(ptr, a, i);
      i += 3;
      continue;
    }
    normalize(a, start, end);
    for (let k = start + 1; k < end; k++) {
      const j: i32 = row[k];
      let dest = ptr[j];
      const x = a[k];
      if (end - k === ptr[j + 1] - dest) {
        subtract(a.dataStart + dest * 8, a.dataStart + k * 8, x, end - k);
      } else if (ptr[j + 1] - dest === ptr.length - 1 - j) {
        const shift = dest - j;
        for (let t = k; t < end; t++) {
          const target = shift + row[t];
          a[target] -= x * a[t];
        }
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
      } else if (ptr[j + 1] - src === ptr.length - 1 - j) {
        const shift = src - j;
        for (let t = k + 1; t < end; t++) {
          const v = inv[shift + row[t]];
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
export function covariance(
  ptr: Int32Array,
  row: Uint16Array,
  a: Float64Array,
  indices: Uint16Array,
): Float64Array {
  const width = indices.length;
  const rhs = new Float64Array((ptr.length - 1) * width);
  const gram = new Float64Array(width * width);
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
    // 해가 확정된 행부터 (L⁻¹)ᵀL⁻¹의 아래 삼각 부분에 누적한다.
    for (let k = 0; k < used; k++)
      subtract(gram.dataStart + k * width * 8, rhs.dataStart + base * 8, -rhs[base + k], k + 1);
    for (let j = start + 1; j < ptr[i + 1]; j++)
      subtract(rhs.dataStart + row[j] * width * 8, rhs.dataStart + base * 8, a[j], used);
  }
  return gram;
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
    const end = ptr[i + 1],
      dst = rhs.dataStart + base * 8;
    let j = start + 1;
    for (; j + 3 < end; j += 4) {
      subtractFour(
        dst,
        width,
        rhs.dataStart + row[j] * width * 8,
        rhs.dataStart + row[j + 1] * width * 8,
        rhs.dataStart + row[j + 2] * width * 8,
        rhs.dataStart + row[j + 3] * width * 8,
        f64x2.splat(a[j]),
        f64x2.splat(a[j + 1]),
        f64x2.splat(a[j + 2]),
        f64x2.splat(a[j + 3]),
      );
    }
    for (; j < end; j++) subtract(dst, rhs.dataStart + row[j] * width * 8, a[j], width);
    for (let k = 0; k < width; k++) rhs[base + k] /= a[start];
  }
  return rhs;
}

// minimal 런타임은 호출이 끝나고 JS로 결과를 복사한 뒤에만 수거한다.
export function collect(): void {
  __collect();
}
