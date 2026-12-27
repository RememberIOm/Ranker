import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { call } from "./client.ts";
import type { Action, Board, Vote } from "./domain.ts";
import { Icon } from "./icon.tsx";
import { pageSize, type Snapshot } from "./protocol.ts";

export const tabs = ["대결", "랭킹", "관리", "내역", "내 랭킹"] as const;
export type Tab = (typeof tabs)[number] | "홈";
export type Navigation = {
  go: (tab: Tab) => void;
  ask: (message: string, ok: () => void) => void;
  notify: (message: string) => void;
  run: (job: () => Promise<void>) => void;
  restore: (file: File) => void;
};
export type Controls = Navigation & {
  state: Snapshot;
  change: (action: Action, after?: (next: Snapshot) => void) => void;
  recalculate: () => void;
  focus?: number;
  play: (focus?: number) => void;
};
export const version = ({ key, revision }: Pick<Snapshot, "key" | "revision">) => ({ key, revision });
export const score = (b: Board, mu: number, digits = 1) => (b.center + mu * b.scale).toFixed(digits);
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
    <div class="mt-5 flex items-center justify-between gap-3 text-sm">
      <button type="button" class="btn-secondary" disabled={!page} onClick={() => set(page - 1)}>
        이전
      </button>
      <span>
        {page + 1} / {pages}
      </span>
      <button
        type="button"
        class="btn-secondary"
        disabled={page + 1 >= pages}
        onClick={() => set(page + 1)}
      >
        다음
      </button>
    </div>
  );
}

export function Modal({
  title,
  close,
  children,
  cls,
}: {
  title: string;
  close: () => void;
  children: ComponentChildren;
  cls: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      class={`card animate-bounce-in w-[calc(100%-2rem)] p-5 sm:p-6 ${cls}`}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      {children}
    </dialog>
  );
}

export function Upload({ restore, home = false }: Pick<Navigation, "restore"> & { home?: boolean }) {
  return (
    <form
      class="mt-4 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const file = new FormData(e.currentTarget).get("file");
        if (file instanceof File) restore(file);
      }}
    >
      <input
        type="file"
        name="file"
        accept="application/json,.json"
        required
        aria-label="백업 파일(JSON) 선택"
        class={`field-input cursor-pointer py-2.5 file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:px-3 file:py-1.5 file:text-xs file:font-bold ${home ? "file:bg-violet-100 file:text-violet-700 dark:file:bg-violet-500/20 dark:file:text-violet-300" : "file:bg-amber-100 file:text-amber-700 dark:file:bg-amber-500/20 dark:file:text-amber-300"}`}
      />
      <button
        type="submit"
        class={home ? "btn-primary" : "btn-primary self-start bg-amber-600 hover:bg-amber-500"}
      >
        <Icon name="upload" />
        {home ? "불러오기" : "파일 불러오기"}
      </button>
    </form>
  );
}

export function Download({
  state,
  run,
  history = false,
}: Pick<Controls, "state" | "run"> & { history?: boolean }) {
  return (
    <button
      type="button"
      class={
        history
          ? "mb-4 block text-sm font-semibold text-violet-600 underline dark:text-violet-400"
          : "btn-primary mt-5 bg-emerald-600 hover:bg-emerald-500"
      }
      onClick={() =>
        run(async () => {
          const file = await call("export", version(state));
          const link = document.createElement("a");
          link.href = URL.createObjectURL(file);
          link.download = `${state.board.title}.json`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        })
      }
    >
      {history ? (
        "내역 포함 백업 받기"
      ) : (
        <>
          <Icon name="download" />
          파일 받기
        </>
      )}
    </button>
  );
}
