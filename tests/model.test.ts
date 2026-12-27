import assert from "node:assert/strict";
import test from "node:test";
import { covariance, fit, predict } from "../src/model.ts";
import reference from "./reference.json" with { type: "json" };

function close(actual: number[], expected: number[]) {
  assert.equal(actual.length, expected.length);
  for (const [i, x] of actual.entries())
    assert.ok(Math.abs(x - expected[i]) < 1e-9, `${i}: ${x} != ${expected[i]}`);
}

for (const { sigma, rows, counts, location, covariance: matrix, probabilities } of reference) {
  test(`SciPy 기준값과 MAP, 결합 공분산, 분산, 예측 일치 (σ=${sigma})`, () => {
    const observations = rows.map((groups, i) => ({ groups, count: counts[i] }));
    const model = fit(observations, sigma);
    const ids = Array.from({ length: location.length - 2 }, (_, i) => i + 1);
    const keys = [...ids, -2, -3];
    close(
      keys.map((id) => model.location.get(id)!),
      location,
    );
    close([...covariance(model, ids)], matrix.flat());
    const diag = model.factor.variances();
    close(
      keys.map((id) => diag[model.index.get(id)!]),
      matrix.map((row, i) => row[i]),
    );
    close(predict(model, 1, 2), probabilities);
    const other = fit(observations.reverse(), sigma, fit(observations.slice(1), sigma).location);
    close(
      keys.map((id) => other.location.get(id)!),
      location,
    );
  });
}
