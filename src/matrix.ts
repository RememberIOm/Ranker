import { instantiate } from "../.generated/factor.js";
import { binary } from "../.generated/wasm.ts";

const bytes = Uint8Array.from(atob(binary), (ch) => ch.charCodeAt(0));
const kernel = await instantiate(await WebAssembly.compile(bytes), { env: {} });

function compute<T>(run: () => T) {
  try {
    return run();
  } finally {
    kernel.collect();
  }
}

// 제거 트리에서 선행 이웃부터 루트까지 올라가며 각 행의 비영 원소를 한 번씩 찾는다.
// 첫 순회에서 열 크기를 세고 두 번째 순회에서 정렬된 CSC 배열을 바로 채운다.
function pattern(neighbors: Map<number, number>[], visit: (col: number, row: number) => void) {
  const n = neighbors.length;
  const parent = new Int32Array(n).fill(n);
  const seen = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    visit(i, i);
    for (let j of neighbors[i].keys()) {
      while (j < i && seen[j] !== i) {
        seen[j] = i;
        visit(j, i);
        if (parent[j] === n) parent[j] = i;
        j = parent[j];
      }
    }
  }
}

export class Factor {
  readonly ptr: Int32Array;
  readonly rows: Uint16Array;
  readonly values: Float64Array;
  constructor(matrix: Precision) {
    const { offsets, diagonal, values } = matrix;
    const n = diagonal.length;
    const ptr = new Int32Array(n + 1);
    pattern(offsets, (j) => ptr[j + 1]++);
    for (let j = 0; j < n; j++) ptr[j + 1] += ptr[j];
    const cursor = ptr.slice();
    const rows = new Uint16Array(ptr[n]);
    const data = new Float64Array(ptr[n]);
    // 원래 행에 있는 값만 흩어 놓아 fill-in마다 Map을 조회하지 않는다.
    const work = new Float64Array(n);
    pattern(offsets, (j, i) => {
      const pos = cursor[j]++;
      rows[pos] = i;
      if (i === j) {
        data[pos] = diagonal[i];
        for (const [col, k] of offsets[i]) work[col] = values[k];
      } else {
        data[pos] = work[j];
        work[j] = 0;
      }
    });
    this.ptr = ptr;
    this.rows = rows;
    this.values = compute(() => kernel.cholesky(ptr, rows, data));
  }

  inverseColumns(indices: number[]) {
    return compute(() => kernel.forward(this.ptr, this.rows, this.values, Uint16Array.from(indices)));
  }
  backsolve(rhs: Float64Array, width: number) {
    return compute(() => kernel.backward(this.ptr, this.rows, this.values, rhs, width));
  }
  variances() {
    return compute(() => kernel.variances(this.ptr, this.rows, this.values));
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
    return new Factor(this);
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
  const graph = new Uint32Array(n * words);
  const row: number[] = [];
  for (const groups of edges) {
    row.length = 0;
    for (const group of groups)
      for (const id of group) {
        const i = index.get(id)!;
        for (const j of row) {
          graph[i * words + (j >>> 5)] |= 1 << j;
          graph[j * words + (i >>> 5)] |= 1 << i;
        }
        row.push(i);
      }
  }
  const order = compute(() => kernel.minimumDegree(graph, n));
  return Array.from(order, (i) => ids[i]);
}

export function rankBounds(draws: Float64Array, n: number, samples: number, tail: number) {
  return compute(() => kernel.bounds(draws, n, samples, tail));
}
