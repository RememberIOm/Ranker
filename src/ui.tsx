import type { Action, Board, Vote } from "./domain.ts";
import { pageSize, type Snapshot } from "./protocol.ts";

export type Controls = {
  state: Snapshot;
  change: (action: Action, after?: (next: Snapshot) => void) => void;
  run: (job: () => Promise<void>) => void;
  play: (focus?: number) => void;
};
export const version = ({ key, revision }: Snapshot) => ({ key, revision });
export const score = (b: Board, mu: number) => (b.center + mu * b.scale).toFixed(1);
export function describeVote(vote: Vote, index: number) {
  const answer = vote.answers[index];
  const groups = answer.groups?.map((g) =>
    g.map((id) => vote.items.find((i) => i.id === id)?.name).join(" = "),
  );
  return `${answer.label} · ${groups?.join(" 〉 ") ?? "건너뜀"}`;
}

export function Pages({
  count,
  page,
  set,
}: {
  count: number;
  page: number;
  set: (index: number) => void;
}) {
  const pages = Math.ceil(count / pageSize);
  if (pages < 2) return null;
  return (
    <div class="pages line">
      <button type="button" disabled={!page} onClick={() => set(page - 1)}>
        이전
      </button>
      <span>
        {page + 1} / {pages}
      </span>
      <button type="button" disabled={page + 1 >= pages} onClick={() => set(page + 1)}>
        다음
      </button>
    </div>
  );
}
