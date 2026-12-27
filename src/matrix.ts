// 최종 Hessian의 Cholesky 인자를 열별로 보관해 예측과 순위 계산에서 공유한다.
type Column = { rows: Uint16Array; values: Float64Array };

export class Factor {
  readonly columns: Column[];
  readonly diagonal: Float64Array;
  constructor(neighbors: Map<number, number>[]) {
    const n = neighbors.length;
    this.diagonal = new Float64Array(n);
    // 제거 트리에서 각 행의 선행 이웃부터 루트까지 올라가며 fill-in을 한 번씩 찾는다.
    const rows = Array.from({ length: n }, (): number[] => []);
    const seen = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      for (let j of neighbors[i].keys()) {
        while (j < i && seen[j] !== i) {
          seen[j] = i;
          rows[j].push(i);
          j = rows[j][0];
        }
      }
    }
    this.columns = rows.map((rows) => ({
      rows: Uint16Array.from(rows),
      values: new Float64Array(rows.length),
    }));
  }

  // 오른쪽 부분 행렬을 열 단위로 갱신한다. 작업 벡터 하나만 밀집 배열로 편다.
  decompose() {
    const { columns, diagonal } = this;
    const work = new Float64Array(columns.length);
    for (let i = 0; i < columns.length; i++) {
      if (!(diagonal[i] > 0)) throw Error("점수의 불확실성을 계산하지 못했습니다.");
      const pivot = Math.sqrt(diagonal[i]);
      diagonal[i] = pivot;
      const { rows, values } = columns[i];
      for (let j = 0; j < rows.length; j++) {
        values[j] /= pivot;
        work[rows[j]] = values[j];
      }
      for (let j = 0; j < rows.length; j++) {
        const col = columns[rows[j]],
          x = values[j];
        diagonal[rows[j]] -= x * x;
        // 현재 열에 속한 모든 후속 행은 서로 연결되어 있다.
        for (let k = 0; k < col.rows.length; k++) col.values[k] -= x * work[col.rows[k]];
      }
      for (const row of rows) work[row] = 0;
    }
  }

  // 필요한 단위벡터에 대해 L⁻¹을 동시에 적용한다. 최초 비영 원소 이전의 열은 건너뛴다.
  inverseColumns(indices: number[]) {
    const width = indices.length;
    const rhs = new Float64Array(this.columns.length * width);
    for (let j = 0; j < width; j++) rhs[indices[j] * width + j] = 1;
    let used = 0;
    for (let i = 0; i < this.columns.length; i++) {
      if (indices[used] === i) used++;
      if (!used) continue;
      const { rows, values } = this.columns[i],
        base = i * width;
      for (let k = 0; k < used; k++) rhs[base + k] /= this.diagonal[i];
      for (let j = 0; j < rows.length; j++) {
        const at = rows[j] * width,
          x = values[j];
        for (let k = 0; k < used; k++) rhs[at + k] -= x * rhs[base + k];
      }
    }
    return rhs;
  }

  backsolve(x: Float64Array) {
    for (let i = x.length - 1; i >= 0; i--) {
      const { rows, values } = this.columns[i];
      let value = x[i];
      for (let j = 0; j < rows.length; j++) value -= values[j] * x[rows[j]];
      x[i] = value / this.diagonal[i];
    }
  }

  // Takahashi 재귀식으로 분산에 필요한 역행렬 원소만 계산한다.
  variances() {
    const { columns, diagonal } = this;
    const inverse = columns.map((c) => new Float64Array(c.rows.length));
    const result = new Float64Array(columns.length);
    const scratch = new Float64Array(columns.length),
      member = new Uint8Array(columns.length);
    const work = new Float64Array(columns.length);
    for (let i = columns.length - 1; i >= 0; i--) {
      const { rows, values } = columns[i];
      for (let j = 0; j < rows.length; j++) {
        work[rows[j]] = values[j];
        member[rows[j]] = 1;
      }
      for (let j = 0; j < rows.length; j++) {
        const r = rows[j],
          other = columns[r].rows;
        let sum = result[r] * values[j];
        // 후속 부분 행렬의 대칭인 두 항을 동시에 누적한다.
        for (let k = 0; k < other.length; k++) {
          const v = inverse[r][k];
          sum += v * work[other[k]];
          const dest = other[k];
          if (member[dest]) scratch[dest] += v * values[j];
        }
        scratch[r] += sum;
      }
      let diag = 1 / diagonal[i];
      for (let j = 0; j < rows.length; j++) {
        const r = rows[j];
        inverse[i][j] = -scratch[r] / diagonal[i];
        diag -= values[j] * inverse[i][j];
        member[r] = work[r] = scratch[r] = 0;
      }
      result[i] = diag / diagonal[i];
    }
    return result;
  }
}

// Newton 방향은 대각 전처리 켤레기울기법으로 구한다. 채워지는 원소 없이 원래 희소 행렬만 곱한다.
export class Precision {
  readonly diagonal: Float64Array;
  readonly cols: Uint16Array;
  readonly rows: Uint16Array;
  readonly values: Float64Array;
  readonly offsets: Map<number, number>[];
  constructor(neighbors: Set<number>[]) {
    const count = neighbors.reduce((s, row) => s + row.size, 0);
    this.diagonal = new Float64Array(neighbors.length);
    this.rows = new Uint16Array(count);
    this.cols = new Uint16Array(count);
    this.values = new Float64Array(count);
    let k = 0;
    this.offsets = neighbors.map((cols, i) => {
      const positions = new Map<number, number>();
      for (const j of cols) {
        this.rows[k] = i;
        this.cols[k] = j;
        positions.set(j, k++);
      }
      return positions;
    });
  }
  factorize() {
    const factor = new Factor(this.offsets);
    factor.diagonal.set(this.diagonal);
    for (const [j, col] of factor.columns.entries()) {
      for (let k = 0; k < col.rows.length; k++) {
        const at = this.offsets[col.rows[k]].get(j);
        if (at !== undefined) col.values[k] = this.values[at];
      }
    }
    factor.decompose();
    return factor;
  }
  solve(rhs: Float64Array) {
    const { diagonal: d, rows, cols, values } = this;
    const n = d.length,
      r = rhs.slice(),
      p = new Float64Array(n),
      q = new Float64Array(n),
      x = new Float64Array(n);
    let norm = 0;
    for (let i = 0; i < n; i++) {
      p[i] = r[i] / d[i];
      norm += r[i] * p[i];
    }
    const target = norm * Number.EPSILON;
    for (let iteration = 0; iteration < n * 2 && norm > target; iteration++) {
      for (let i = 0; i < n; i++) q[i] = d[i] * p[i];
      for (let k = 0; k < values.length; k++) {
        const i = rows[k],
          j = cols[k],
          a = values[k];
        q[i] += a * p[j];
        q[j] += a * p[i];
      }
      let dot = 0;
      for (let i = 0; i < n; i++) dot += p[i] * q[i];
      const alpha = norm / dot;
      let next = 0;
      for (let i = 0; i < n; i++) {
        x[i] += alpha * p[i];
        r[i] -= alpha * q[i];
        next += (r[i] * r[i]) / d[i];
      }
      const beta = next / norm;
      for (let i = 0; i < n; i++) p[i] = r[i] / d[i] + beta * p[i];
      norm = next;
    }
    if (!(norm <= target)) throw Error("점수의 계산 오차가 허용 범위를 넘었습니다.");
    return x;
  }
}

// 최소 차수 소거 순서. 비트 집합으로 이웃 간 새 간선을 한 번에 추가한다.
export function eliminationOrder(ids: number[], edges: Iterable<number[][]>) {
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length,
    words = Math.ceil(n / 32);
  const graph = ids.map(() => new Uint32Array(words)),
    degree = new Int32Array(n);
  for (const groups of edges) {
    const row = groups.flat().map((id) => index.get(id)!);
    for (const i of row)
      for (const j of row) {
        if (i === j || graph[i][j >>> 5] & (1 << j)) continue;
        graph[i][j >>> 5] |= 1 << j;
        degree[i]++;
      }
  }
  const order: number[] = [];
  while (order.length < n) {
    let min = 0;
    for (let j = 1; j < n; j++) if (degree[j] < degree[min]) min = j;
    const row = graph[min];
    if (degree[min] === n - order.length - 1) {
      for (let j = 0; j < n; j++) if (degree[j] < n) order.push(ids[j]);
      break;
    }
    order.push(ids[min]);
    degree[min] = n;
    for (let i = 0; i < words; i++) {
      for (let mask = row[i]; mask; mask &= mask - 1) {
        const j = i * 32 + 31 - Math.clz32(mask & -mask);
        const target = graph[j];
        target[min >>> 5] &= ~(1 << min);
        // 소거한 이웃과 아래 OR에서 생길 자기 자신을 제외하고 새 이웃의 비트를 센다.
        let d = degree[j] - 2;
        for (let k = 0; k < words; k++) {
          let added = row[k] & ~target[k];
          target[k] |= row[k];
          added -= (added >>> 1) & 0x55555555;
          added = (added & 0x33333333) + ((added >>> 2) & 0x33333333);
          d += (((added + (added >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
        }
        target[j >>> 5] &= ~(1 << j);
        degree[j] = d;
      }
    }
  }
  return order;
}
