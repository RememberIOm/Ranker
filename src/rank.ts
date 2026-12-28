import { type Board, limits, matchSize, type Tallies } from "./domain.ts";
import { random, selectMatch } from "./match.ts";
import { rankBounds } from "./matrix.ts";
import { covariance, fit, type Model, predict, tolerance } from "./model.ts";
import { minEvaluations } from "./protocol.ts";

export type Estimate = {
  means: Map<number, number>;
  deviations: Map<number, number>;
  prediction?: number[];
};
export type Result = {
  match: number[];
  estimates: Estimate[];
  ranks: Map<number, number>;
  counts: Map<number, number>;
  insufficient: Set<number>;
};
export type Row = {
  total: number;
  scores: { mu: number; sd: number }[];
  id: number;
  mu: number;
  sd: number;
  count: number;
  name: string;
  rank: number;
};
export const sampling = { draws: 1000, coverage: 0.9 };

function weights(b: Board) {
  const total = b.criteria.reduce((sum, c) => sum + c.weight, 0);
  return b.criteria.map((c) => c.weight / total);
}

const variances = new WeakMap<Model, Float64Array>();
export function ranked(b: Board, models: Model[], criterion: number): Row[] {
  const normalized = weights(b);
  const columns = models.map((m, j) => {
    const diag = variances.get(m) ?? m.factor.variances();
    variances.set(m, diag);
    return { m, diag, weight: normalized[j] };
  });
  const rows = b.items.map(({ id, name }) => {
    let total = 0,
      variance = 0,
      count = 0;
    const scores = columns.map(({ m, diag, weight }, j) => {
      const mu = m.location.get(id) ?? 0;
      const v = diag[m.index.get(id) ?? -1] ?? m.variance;
      total += weight * mu;
      variance += weight ** 2 * v;
      if (criterion < 0 || criterion === j) count += m.counts.get(id) ?? 0;
      return { mu, sd: Math.sqrt(v) };
    });
    const selected = scores[criterion] ?? { mu: total, sd: Math.sqrt(variance) };
    return { id, name, rank: 0, total, scores, count, ...selected };
  });
  return assignRanks(rows).sort(
    (a, b) => a.rank - b.rank || a.name.localeCompare(b.name, "ko") || a.id - b.id,
  );
}

function assignRanks<T extends { mu: number; rank: number }>(rows: T[]) {
  rows.sort((a, b) => b.mu - a.mu);
  let leader = 0;
  for (const [i, r] of rows.entries()) {
    const top = rows[leader].mu;
    if (top - r.mu > tolerance * Math.max(1, Math.abs(top))) leader = i;
    r.rank = leader + 1;
  }
  return rows;
}

type Cache = Map<number, { model: Model; answered: number }>;
export function analyze(
  b: Board,
  tallies: Tallies,
  seed: number,
  previous?: Cache,
  focus?: number,
  exclude?: number[],
) {
  const ids = b.items.map((i) => i.id);
  const size = matchSize(b);
  const normalized = weights(b);
  const cache: Cache = new Map();
  const criteria = b.criteria.map((c, i) => {
    const t = tallies.get(c.id)!;
    const last = previous?.get(c.id);
    // 한 번에 한 표만 변경하므로 응답 수가 같으면 관측도 변하지 않았다.
    let model = last?.model;
    if (!model || last?.answered !== t.answered || model.variance !== b.sigma ** 2) {
      const all = new Set(ids);
      for (const { groups } of t.rows.values())
        for (const group of groups) for (const id of group) all.add(id);
      if (all.size > limits.items)
        throw Error(`과거 대결 상대를 포함해 기준당 ${limits.items}개까지 계산할 수 있습니다.`);
      model = fit([...t.rows.values()], b.sigma, model?.location);
    } else if (new Set([...ids, ...model.counts.keys()]).size > limits.items) {
      throw Error(`과거 대결 상대를 포함해 기준당 ${limits.items}개까지 계산할 수 있습니다.`);
    }
    cache.set(c.id, { model, answered: t.answered });
    // Jeffreys 사전분포를 적용한 기준별 응답률의 사후평균
    const response = (t.answered + 0.5) / (t.answered + t.skipped + 1);
    return { model, weight: normalized[i], response };
  });
  const models = criteria.map((c) => c.model);
  const match = ids.length >= size ? selectMatch(ids, size, seed, criteria, focus, exclude) : [];
  const predictions =
    match.length === 2 && !b.blind ? models.map((m) => predict(m, match[0], match[1])) : [];
  return { models, cache, match, predictions };
}

// 메인 스레드에는 대결과 직전 결과에 필요한 점수만 보낸다.
export function resultOf(b: Board, analysis: ReturnType<typeof analyze>, last: number[]): Result {
  const { models, match, predictions } = analysis;
  const ranks = new Map<number, number>(),
    counts = new Map<number, number>(),
    insufficient = new Set<number>();
  for (const { id } of b.items)
    if (models.some((m) => (m.counts.get(id) ?? 0) < minEvaluations)) insufficient.add(id);
  if (!b.blind && match.length) {
    const normalized = weights(b);
    const rows = assignRanks(
      b.items.map((item) => ({
        ...item,
        rank: 0,
        mu: models.reduce((sum, m, i) => sum + (m.location.get(item.id) ?? 0) * normalized[i], 0),
      })),
    );
    for (const row of rows)
      if (match.includes(row.id)) {
        ranks.set(row.id, row.rank);
        counts.set(
          row.id,
          models.reduce((sum, m) => sum + (m.counts.get(row.id) ?? 0), 0),
        );
      }
  }
  const shown = [...new Set(b.blind ? last : [...match, ...last])];
  return {
    match,
    ranks,
    counts,
    insufficient,
    estimates: models.map((m, i) => {
      const deviations = new Map<number, number>();
      if (shown.length) {
        const cov = covariance(m, shown);
        for (const [j, id] of shown.entries())
          deviations.set(id, Math.sqrt(cov[j * (shown.length + 3)]));
      }
      return {
        means: new Map([...match, ...last].map((id) => [id, m.location.get(id) ?? 0])),
        deviations,
        prediction: predictions[i],
      };
    }),
  };
}

export function intervals(b: Board, models: Model[], criterion: number) {
  const n = b.items.length,
    rng = random(0);
  const draws = new Float64Array(sampling.draws * n);
  const normalized = weights(b);
  for (const [j, m] of models.entries()) {
    if (criterion >= 0 && criterion !== j) continue;
    const scale = criterion < 0 ? normalized[j] : 1;
    const normal = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
    const width = sampling.draws;
    const z = new Float64Array(m.index.size * width);
    const indices = b.items.map((i) => m.index.get(i.id));
    // 난수 소비 순서는 표본 우선으로 고정하고, 삼각계 풀이는 항목별로 묶는다.
    for (let s = 0; s < width; s++) {
      for (let i = 0; i < m.index.size; i++) z[i * width + s] = normal();
      for (let i = 0; i < n; i++)
        if (indices[i] === undefined) draws[s * n + i] += scale * (normal() * b.sigma);
    }
    const solved = m.factor.backsolve(z, width);
    for (let i = 0; i < n; i++) {
      const row = indices[i];
      if (row === undefined) continue;
      const mean = m.location.get(b.items[i].id)!;
      for (let s = 0; s < width; s++) draws[s * n + i] += scale * (mean + solved[row * width + s]);
    }
  }
  const tail = Math.round(((sampling.draws - 1) * (1 - sampling.coverage)) / 2);
  const bounds = rankBounds(draws, n, sampling.draws, tail);
  return new Map(b.items.map(({ id }, i) => [id, [bounds[i * 2], bounds[i * 2 + 1]]]));
}
