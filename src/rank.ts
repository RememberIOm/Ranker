import { type Board, limits, type Tallies } from "./domain.ts";
import { candidates, random } from "./match.ts";
import { fit, type Model, predict, tolerance } from "./model.ts";

export type Estimate = { means: Map<number, number>; prediction?: number[] };
export type Result = { match: number[]; estimates: Estimate[] };
export type Row = { id: number; mu: number; sd: number; count: number; name: string; rank: number };
export const sampling = { draws: 1000, coverage: 0.9 };

const variances = new WeakMap<Model, Float64Array>();
export function ranked(b: Board, models: Model[], criterion: number): Row[] {
  const weight = b.criteria.reduce((s, c) => s + c.weight, 0);
  const rows = b.items.map(({ id, name }) => ({ id, name, rank: 0, count: 0, mu: 0, sd: 0 }));
  for (const [j, m] of models.entries()) {
    if (criterion >= 0 && criterion !== j) continue;
    const scale = criterion < 0 ? b.criteria[j].weight / weight : 1;
    const diag = variances.get(m) ?? m.factor.variances();
    variances.set(m, diag);
    for (const row of rows) {
      row.mu += scale * (m.location.get(row.id) ?? 0);
      row.sd += scale ** 2 * (diag[m.index.get(row.id) ?? -1] ?? m.variance);
      row.count += m.counts.get(row.id) ?? 0;
    }
  }
  for (const r of rows) r.sd = Math.sqrt(r.sd);
  rows.sort((a, b) => b.mu - a.mu);
  let leader = 0;
  for (const [i, r] of rows.entries()) {
    const top = rows[leader].mu;
    if (top - r.mu > tolerance * Math.max(1, Math.abs(top))) leader = i;
    r.rank = leader + 1;
  }
  return rows.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, "ko") || a.id - b.id);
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
  const round = ids.length >= b.size ? candidates(ids, b.size, seed, focus, exclude) : null;
  const cache: Cache = new Map();
  const models = b.criteria.map((c) => {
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
    round?.add(model, (c.weight ** 2 * (t.answered + 0.5)) / (t.answered + t.skipped + 1));
    return model;
  });
  const match = round?.best() ?? [];
  const predictions =
    match.length === 2 && !b.blind ? models.map((m) => predict(m, match[0], match[1])) : [];
  return { models, cache, match, predictions };
}

// 메인 스레드에는 대결과 직전 결과에 필요한 점수만 보낸다.
export function resultOf(analysis: ReturnType<typeof analyze>, last: number[]): Result {
  const { models, match, predictions } = analysis;
  return {
    match,
    estimates: models.map((m, i) => ({
      means: new Map([...match, ...last].map((id) => [id, m.location.get(id) ?? 0])),
      prediction: predictions[i],
    })),
  };
}

export function intervals(b: Board, models: Model[], criterion: number) {
  const n = b.items.length,
    rng = random(0);
  const draws = new Float64Array(sampling.draws * n);
  const total = b.criteria.reduce((s, c) => s + c.weight, 0);
  for (const [j, m] of models.entries()) {
    if (criterion >= 0 && criterion !== j) continue;
    const scale = criterion < 0 ? b.criteria[j].weight / total : 1;
    const normal = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
    const z = new Float64Array(m.index.size);
    const indices = b.items.map((i) => m.index.get(i.id));
    const means = b.items.map((i) => m.location.get(i.id) ?? 0);
    for (let s = 0; s < sampling.draws; s++) {
      for (let i = 0; i < z.length; i++) z[i] = normal();
      m.factor.backsolve(z);
      for (let i = 0; i < n; i++)
        draws[s * n + i] += scale * (means[i] + (z[indices[i] ?? -1] ?? normal() * b.sigma));
    }
  }
  const ranks = b.items.map(() => new Uint16Array(sampling.draws));
  const order = Uint16Array.from(b.items.keys());
  for (let s = 0; s < sampling.draws; s++) {
    const at = s * n;
    order.sort((a, b) => draws[at + b] - draws[at + a]);
    for (let i = 0; i < n; i++) ranks[order[i]][s] = i + 1;
  }
  const tail = Math.round(((sampling.draws - 1) * (1 - sampling.coverage)) / 2);
  return new Map(
    ranks.map((row, i) => {
      row.sort();
      return [b.items[i].id, [row[tail], row[sampling.draws - 1 - tail]]];
    }),
  );
}
