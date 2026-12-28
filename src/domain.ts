import * as v from "valibot";
import type { Observation } from "./model.ts";

export const limits = {
  items: 1500,
  criteria: 64,
  events: 100_000,
  bytes: 64 * 1024 * 1024,
  title: 100,
  label: 200,
  name: 500,
};
const integer = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max));
const id = integer(1);
const text = (length: number) => v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(length));
const positive = (max: number) => v.pipe(v.number(), v.minValue(0.000001), v.maxValue(max));
const unique = <T>(list: T[]) => new Set(list).size === list.length;
const distinct = <T extends { id: number }>(list: T[]) => unique(list.map((x) => x.id));
const item = v.strictObject({ id, name: text(limits.name) });
export const colors = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "cyan",
  "blue",
  "indigo",
  "purple",
  "pink",
  "gray",
] as const;
const criterion = v.strictObject({
  id,
  label: text(limits.label),
  weight: positive(1e6),
  color: v.optional(v.picklist(colors)),
});
const settings = v.strictObject({
  title: text(limits.title),
  size: v.picklist([2, 3]),
  blind: v.boolean(),
  autoSkip: v.optional(v.boolean()),
  seconds: v.optional(v.pipe(v.number(), v.minValue(0.5), v.maxValue(60))),
  sigma: v.pipe(v.number(), v.minValue(0.1), v.maxValue(10)),
  center: v.pipe(v.number(), v.minValue(0), v.maxValue(1e5)),
  scale: positive(1e4),
  criteria: v.pipe(
    v.array(criterion),
    v.minLength(1),
    v.maxLength(limits.criteria),
    v.check(distinct),
    v.check((values) => unique(values.map((c) => c.label))),
  ),
});
const board = v.pipe(
  v.strictObject({
    ...settings.entries,
    items: v.pipe(
      v.array(item),
      v.maxLength(limits.items),
      v.check(distinct),
      v.check((values) => unique(values.map((i) => i.name))),
    ),
    nextItem: id,
    nextCriterion: id,
  }),
  v.check(
    (b) => b.items.every((i) => i.id < b.nextItem) && b.criteria.every((c) => c.id < b.nextCriterion),
  ),
);

export type Vote = {
  time: number;
  items: Item[];
  answers: { id: number; label: string; groups: number[][] | null }[];
};

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// 한 응답 안에서 모든 항목은 정확히 한 그룹에 속해야 한다.
function validGroups(value: unknown, items?: Item[]): value is number[][] {
  if (!Array.isArray(value) || !value.length || value.length > 3) return false;
  const seen: number[] = [];
  for (const group of value) {
    if (!Array.isArray(group) || !group.length || group.length + seen.length > 3) return false;
    for (const id of group) {
      if (!isId(id) || seen.includes(id)) return false;
      seen.push(id);
    }
  }
  return items
    ? seen.length === items.length && items.every((i) => seen.includes(i.id))
    : seen.length >= 2;
}

function fields(value: unknown, count: number): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === count
  );
}

// 최대 10만 건을 읽으므로 중첩 배열마다 검증 결과 객체를 만들지 않는다.
// 백업과 새 투표에 같은 검사를 적용하고 필드 순서와 공백을 정규화한다.
function parseVote(value: unknown): Vote | undefined {
  if (!fields(value, 3)) return;
  const { time, items, answers } = value;
  if (
    typeof time !== "number" ||
    !Number.isSafeInteger(time) ||
    time < 0 ||
    time > 8640000000000000 ||
    !Array.isArray(items) ||
    items.length < 2 ||
    items.length > 3 ||
    !Array.isArray(answers) ||
    !answers.length ||
    answers.length > limits.criteria
  )
    return;
  const vote: Vote = { time, items: [], answers: [] };
  for (const item of items) {
    if (!fields(item, 2) || !isId(item.id) || typeof item.name !== "string") return;
    const name = item.name.trim();
    if (!name || name.length > limits.name || vote.items.some((i) => i.id === item.id)) return;
    vote.items.push({ id: item.id, name });
  }
  for (const answer of answers) {
    if (!fields(answer, 3) || !isId(answer.id) || typeof answer.label !== "string") return;
    const label = answer.label.trim();
    if (!label || label.length > limits.label || vote.answers.some((a) => a.id === answer.id)) return;
    const groups = answer.groups;
    if (groups !== null && !validGroups(groups, vote.items)) return;
    vote.answers.push({ id: answer.id, label, groups });
  }
  return vote;
}

const groups = v.custom<number[][]>((value) => validGroups(value));
const summary = v.strictObject({
  id,
  skipped: integer(0),
  rows: v.array(v.strictObject({ groups, count: integer(1) })),
});
const backup = v.strictObject({
  format: v.literal("ranker-local-1"),
  board,
  baseline: v.pipe(v.array(summary), v.maxLength(limits.criteria), v.check(distinct)),
  history: v.custom<unknown[]>((value) => Array.isArray(value) && value.length <= limits.events),
});

export type Board = v.InferOutput<typeof board>;
export type Settings = v.InferOutput<typeof settings>;
export type Item = v.InferOutput<typeof item>;
export type Summary = v.InferOutput<typeof summary>;
export type Backup = Omit<v.InferOutput<typeof backup>, "history"> & { history: Vote[] };
export type Action =
  | { type: "settings"; settings: Settings }
  | { type: "add"; names: string[] }
  | { type: "item"; id: number; name: string | null }
  | { type: "vote"; ids: number[]; answers: (number[][] | null)[] }
  | { type: "undo" | "clear" };

export function validateBoard(value: unknown) {
  const parsed = v.safeParse(board, value);
  if (!parsed.success) throw Error("이름의 길이와 중복, 항목 수, 기준과 설정의 범위를 확인해 주세요.");
  return parsed.output;
}

export function createBoard(title: string): Board {
  return validateBoard({
    title,
    size: 2,
    blind: true,
    sigma: 2,
    center: 1200,
    scale: 173.72,
    criteria: [{ id: 1, label: "선호도", weight: 1 }],
    items: [],
    nextItem: 1,
    nextCriterion: 2,
  });
}

export function editBoard(b: Board, action: Action): Board {
  switch (action.type) {
    case "add": {
      let nextItem = b.nextItem;
      const added = action.names
        .map((name) => name.trim())
        .filter(Boolean)
        .map((name) => ({ name, id: nextItem++ }));
      if (!added.length) throw Error("추가할 항목 이름을 입력해 주세요.");
      return validateBoard({ ...b, nextItem, items: b.items.concat(added) });
    }
    case "item": {
      if (!b.items.some((i) => i.id === action.id)) throw Error("없는 항목입니다.");
      const items =
        action.name === null
          ? b.items.filter((i) => i.id !== action.id)
          : b.items.map((i) => (i.id === action.id ? { ...i, name: action.name! } : i));
      return validateBoard({ ...b, items });
    }
    case "settings": {
      let nextCriterion = b.nextCriterion;
      const criteria = action.settings.criteria.map((c) => {
        if (c.id === 0) return { ...c, id: nextCriterion++ };
        if (!b.criteria.some((x) => x.id === c.id)) throw Error("없는 기준입니다.");
        return c;
      });
      return validateBoard({ ...b, ...action.settings, criteria, nextCriterion });
    }
    default:
      return b;
  }
}

// 항목이 둘뿐이면 비교 방식 설정을 바꾸지 않고 1대1로 진행한다.
export const matchSize = (b: Board) => (b.items.length === 2 ? 2 : b.size);

export function makeVote(b: Board, ids: number[], answers: (number[][] | null)[]): Vote {
  if (ids.length !== matchSize(b) || answers.length !== b.criteria.length)
    throw Error("모든 기준에 응답해 주세요.");
  const parsed = parseVote({
    time: Date.now(),
    items: ids.map((id) => b.items.find((i) => i.id === id)),
    answers: b.criteria.map(({ id, label }, i) => ({ id, label, groups: answers[i] })),
  });
  if (!parsed) throw Error("선택한 순위와 대결 항목이 맞지 않습니다.");
  return parsed;
}

export class Tally {
  rows = new Map<string, Observation>();
  skipped = 0;
  answered = 0;
  record(groups: number[][] | null, delta: number) {
    if (!groups) this.skipped += delta;
    else {
      const ordered = groups.every((g) => g.length === 1)
        ? groups
        : groups.map((g) => (g.length === 1 ? g : g.toSorted((a, b) => a - b)));
      const key = JSON.stringify(ordered);
      const count = (this.rows.get(key)?.count ?? 0) + delta;
      if (count < 0) throw Error("투표 내역이 일치하지 않습니다.");
      if (count) this.rows.set(key, { groups: ordered, count });
      else this.rows.delete(key);
      this.answered += delta;
    }
    if (this.skipped < 0 || this.answered + this.skipped > Number.MAX_SAFE_INTEGER)
      throw Error("투표 수가 범위를 벗어났습니다.");
  }
}
export type Tallies = Map<number, Tally>;
export function record(tallies: Tallies, vote: Vote, delta: number) {
  for (const a of vote.answers) tallies.get(a.id)?.record(a.groups, delta);
}

export function aggregate(b: Board, baseline: Summary[], history: Iterable<Vote>) {
  const tallies = new Map(b.criteria.map((c) => [c.id, new Tally()]));
  for (const s of baseline) {
    const tally = tallies.get(s.id);
    if (!tally) throw Error("누적 내역의 기준이 존재하지 않습니다.");
    tally.record(null, s.skipped);
    for (const row of s.rows) tally.record(row.groups, row.count);
  }
  for (const vote of history) record(tallies, vote, 1);
  return tallies;
}
export function summarize(tallies: Tallies): Summary[] {
  return Array.from(tallies, ([id, t]) => ({ id, skipped: t.skipped, rows: [...t.rows.values()] }));
}

const encoder = new TextEncoder();
export function utf8Length(text: string) {
  return encoder.encode(text).length;
}
export const bytes = (value: unknown) => utf8Length(JSON.stringify(value));
export function parseBackup(raw: string): Backup {
  const invalid = "유효한 Ranker 로컬 백업이 아닙니다.";
  if (raw.length > limits.bytes || (raw.length * 3 > limits.bytes && utf8Length(raw) > limits.bytes))
    throw Error("백업 용량 한도를 넘었습니다.");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error(invalid);
  }
  const parsed = v.safeParse(backup, data, { abortEarly: true });
  if (!parsed.success) throw Error(invalid);
  const { board, baseline, history } = parsed.output;
  if (
    baseline.some((s) => s.rows.some((r) => r.groups.some((g) => g.some((id) => id >= board.nextItem))))
  )
    throw Error(invalid);
  if (!normalizeHistory(history, board)) throw Error(invalid);
  return { format: parsed.output.format, board, baseline, history };
}

// 원본 배열의 각 원소를 검증 직후 교체해 투표 객체 두 벌을 붙잡아 두지 않는다.
function normalizeHistory(history: unknown[], board: Board): history is Vote[] {
  for (let i = 0; i < history.length; i++) {
    const vote = parseVote(history[i]);
    if (
      !vote ||
      vote.items.some((item) => item.id >= board.nextItem) ||
      vote.answers.some((answer) => answer.id >= board.nextCriterion)
    )
      return false;
    history[i] = vote;
  }
  return true;
}
