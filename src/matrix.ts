import { instantiate } from "../.generated/factor.js";
import { binary } from "../.generated/wasm.ts";

const bytes = Uint8Array.from(atob(binary), (ch) => ch.charCodeAt(0));
const kernel = await instantiate(await WebAssembly.compile(bytes), {
  env: {},
  choice: Math,
  fit: {
    fail(message: string) {
      throw Error(message);
    },
  },
});

function compute<T>(run: () => T) {
  try {
    return run();
  } finally {
    kernel.collect();
  }
}

export function estimate(
  stages: Uint16Array,
  counts: Float64Array,
  start: Float64Array,
  variance: number,
  tolerance: number,
) {
  const { order, location, factor } = compute(() =>
    kernel.fit(stages, counts, start, variance, tolerance),
  );
  return { order, location, factor: new Factor(factor) };
}

class Factor {
  readonly ptr: Int32Array;
  readonly rows: Uint16Array;
  readonly values: Float64Array;
  constructor({ ptr, rows, values }: ReturnType<typeof kernel.fit>["factor"]) {
    this.ptr = ptr;
    this.rows = rows;
    this.values = values;
  }

  covariance(indices: number[]) {
    return compute(() => kernel.covariance(this.ptr, this.rows, this.values, Uint16Array.from(indices)));
  }
  backsolve(rhs: Float64Array, width: number) {
    return compute(() => kernel.backward(this.ptr, this.rows, this.values, rhs, width));
  }
  variances() {
    return compute(() => kernel.variances(this.ptr, this.rows, this.values));
  }
}

export function rankBounds(draws: Float64Array, n: number, samples: number, tail: number) {
  return compute(() => kernel.bounds(draws, n, samples, tail));
}

export function scoreCandidates(
  loss: Float64Array,
  c: Float64Array,
  means: Float64Array,
  candidates: Uint16Array,
  size: number,
) {
  return compute(() => kernel.score(loss, c, means, candidates, size));
}
