// Newton 반복 중에는 원래 간선만 CSR로 저장한다. 각 행의 열은 처음 관측한 순서다.
export class Precision {
  ptr: Int32Array;
  cols: Uint16Array;
  values: Float64Array;
  diagonal: Float64Array;
  private r: Float64Array;
  private p: Float64Array;
  private q: Float64Array;
  step: Float64Array;

  constructor(ptr: Int32Array, cols: Uint16Array) {
    const n = ptr.length - 1;
    this.ptr = ptr;
    this.cols = cols;
    this.values = new Float64Array(cols.length);
    this.diagonal = new Float64Array(n);
    this.r = new Float64Array(n);
    this.p = new Float64Array(n);
    this.q = new Float64Array(n);
    this.step = new Float64Array(n);
  }

  // 대각 전처리 켤레기울기법. 한 행의 곱은 레지스터에 모아 한 번만 쓴다.
  solve(rhs: Float64Array): bool {
    const d = this.diagonal,
      ptr = this.ptr,
      cols = this.cols,
      values = this.values;
    const n = d.length,
      r = this.r,
      p = this.p,
      q = this.q,
      x = this.step;
    let norm = 0.0;
    for (let i = 0; i < n; i++) {
      x[i] = 0;
      r[i] = rhs[i];
      p[i] = r[i] / d[i];
      norm += r[i] * p[i];
    }
    const target = norm * f64.EPSILON;
    for (let iteration = 0; iteration < n * 2 && norm > target; iteration++) {
      for (let i = 0; i < n; i++) {
        const pi = p[i],
          end = ptr[i + 1];
        let sum = d[i] * pi;
        for (let k = ptr[i]; k < end; k++) {
          const j = cols[k],
            a = values[k];
          sum += a * p[j];
          q[j] += a * pi;
        }
        q[i] = sum;
      }
      let dot = 0.0;
      for (let i = 0; i < n; i++) dot += p[i] * q[i];
      const alpha = norm / dot;
      let next = 0.0;
      for (let i = 0; i < n; i++) {
        x[i] += alpha * p[i];
        r[i] -= alpha * q[i];
        next += (r[i] * r[i]) / d[i];
      }
      const beta = next / norm;
      for (let i = 0; i < n; i++) p[i] = r[i] / d[i] + beta * p[i];
      norm = next;
    }
    return norm <= target;
  }

  // 소거 트리에서 선행 이웃부터 루트까지 따라가며 한 행의 비영 원소를 한 번씩 찾는다.
  // 첫 순회는 열 길이를 세고 두 번째 순회는 정렬된 CSC에 원소를 직접 배치한다.
  expand(): Columns {
    const n = this.diagonal.length;
    const parent = new Int32Array(n),
      seen = new Int32Array(n);
    const cursor = new Int32Array(n),
      work = new Float64Array(n);
    const ptr = new Int32Array(n + 1);
    let rows = new Uint16Array(0),
      data = new Float64Array(0);
    for (let pass = 0; pass < 2; pass++) {
      parent.fill(n);
      seen.fill(-1);
      for (let i = 0; i < n; i++) {
        if (pass) {
          const pos = cursor[i]++;
          rows[pos] = u16(i);
          data[pos] = this.diagonal[i];
          for (let k = this.ptr[i]; k < this.ptr[i + 1]; k++) work[this.cols[k]] = this.values[k];
        } else ptr[i + 1]++;
        for (let k = this.ptr[i]; k < this.ptr[i + 1]; k++) {
          let j: i32 = this.cols[k];
          while (j < i && seen[j] !== i) {
            seen[j] = i;
            if (pass) {
              const pos = cursor[j]++;
              rows[pos] = u16(i);
              data[pos] = work[j];
              work[j] = 0;
            } else ptr[j + 1]++;
            if (parent[j] === n) parent[j] = i;
            j = parent[j];
          }
        }
      }
      if (!pass) {
        for (let i = 0; i < n; i++) {
          cursor[i] = ptr[i];
          ptr[i + 1] += ptr[i];
        }
        rows = new Uint16Array(ptr[n]);
        data = new Float64Array(ptr[n]);
      }
    }
    return { ptr, rows, values: data };
  }
}

export class Columns {
  ptr!: Int32Array;
  rows!: Uint16Array;
  values!: Float64Array;
}
