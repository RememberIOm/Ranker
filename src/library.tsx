import { call } from "./client.ts";
import { limits } from "./domain.ts";
import { Icon } from "./icon.tsx";
import type { Commands, Snapshot } from "./protocol.ts";
import type { Metadata } from "./storage.ts";
import { type Navigation, type Tab, Upload, version } from "./ui.tsx";

type LibraryProps = Navigation & { active?: string; open: (s: Snapshot, t: Tab) => void };

export function Home({ go, active, open, run, restore }: LibraryProps) {
  return (
    <section class="flex min-h-[70dvh] flex-col items-center justify-center py-8 text-center">
      <span class="animate-fade-in inline-flex items-center gap-1.5 rounded-full border border-violet-300/60 bg-violet-100/70 px-4 py-1.5 text-xs font-bold tracking-widest text-violet-700 uppercase dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-300">
        <Icon name="bolt" cls="size-3.5" />
        비교로 만드는 개인 랭킹
      </span>
      <h1 class="animate-slide-up mt-6 font-display text-6xl leading-[0.95] font-extrabold tracking-tight sm:text-7xl">
        <span class="block text-zinc-900 dark:text-white">Battle</span>
        <span class="block bg-linear-to-r from-violet-600 via-fuchsia-500 to-pink-500 bg-clip-text text-transparent">
          Ranker
        </span>
      </h1>
      <p class="animate-slide-up mt-6 text-base leading-relaxed text-zinc-600 sm:text-lg dark:text-zinc-400 [animation-delay:80ms]">
        두세 개씩 놓고 더 나은 쪽을 고르면 순위가 정해집니다.
      </p>
      {active ? (
        <>
          <div class="animate-slide-up mt-10 flex flex-col items-center gap-3 sm:flex-row [animation-delay:160ms]">
            <button
              type="button"
              class="btn-primary w-full px-8 py-3.5 text-base sm:w-auto"
              onClick={() => go("대결")}
            >
              <Icon name="swords" />
              대결하기
            </button>
            <button
              type="button"
              class="btn-secondary w-full px-8 py-3.5 text-base sm:w-auto"
              onClick={() => go("랭킹")}
            >
              <Icon name="trophy" />
              랭킹 보기
            </button>
          </div>
          <div class="animate-slide-up mt-8 flex items-center gap-4 text-sm font-semibold text-violet-600 dark:text-violet-400 [animation-delay:240ms]">
            <button type="button" class="hover:underline underline-offset-4" onClick={() => go("관리")}>
              항목·기준 관리
            </button>
            <button
              type="button"
              class="hover:underline underline-offset-4"
              onClick={() => go("내 랭킹")}
            >
              내 랭킹
            </button>
          </div>
        </>
      ) : (
        <>
          <div class="animate-slide-up mt-10 w-full max-w-md [animation-delay:160ms]">
            <div class="card p-6 text-left">
              <h2 class="flex items-center gap-2 font-display text-lg font-bold">
                <Icon name="folder-open" cls="size-5 text-violet-600 dark:text-violet-400" />
                백업 파일로 시작
              </h2>
              <p class="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
                받아둔 백업 파일(JSON)을 올리면 이어서 쓸 수 있습니다.
              </p>
              <Upload restore={restore} home />
            </div>
            <div class="my-6 flex items-center gap-4" aria-hidden="true">
              <span class="h-px flex-1 bg-zinc-300 dark:bg-zinc-700" />
              <span class="text-xs font-semibold text-zinc-500">또는</span>
              <span class="h-px flex-1 bg-zinc-300 dark:bg-zinc-700" />
            </div>
            <button
              type="button"
              class="btn-secondary w-full py-3.5"
              onClick={() => run(async () => open(await call("create", "새 랭킹"), "관리"))}
            >
              <Icon name="sparkles" />새 랭킹 만들기
            </button>
          </div>
          <p class="animate-fade-in mt-10 text-xs leading-relaxed text-zinc-500 [animation-delay:320ms]">
            이 브라우저에만 저장됩니다. 백업은 관리 메뉴의 데이터 탭에서 받으세요.
          </p>
        </>
      )}
    </section>
  );
}

export function Library({
  list,
  active,
  run,
  ask,
  open,
  refresh,
  restore,
}: LibraryProps & { list: Metadata[]; refresh: (list: Metadata[]) => void }) {
  return (
    <div class="mx-auto max-w-3xl">
      <h1 class="mb-2 font-display text-2xl font-bold">내 랭킹</h1>
      <p class="mb-6 muted leading-relaxed">
        이 브라우저에만 저장됩니다. 사이트 데이터를 지우거나 기기를 바꾸기 전에 JSON 백업을 받아 두세요.
      </p>
      <section class="card mb-6 p-5">
        <h2 class="mb-3 font-bold">새 랭킹 만들기</h2>
        <form
          class="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const title = String(new FormData(e.currentTarget).get("name"));
            run(async () => open(await call("create", title), "관리"));
          }}
        >
          <input
            class="field-input flex-1"
            aria-label="새 랭킹 이름"
            name="name"
            maxLength={limits.title}
            placeholder="예) 영화, 음식, 여행지"
            required
          />
          <button type="submit" class="btn-primary">
            만들기
          </button>
        </form>
      </section>
      <ul class="mb-6 flex flex-col gap-3">
        {list.map((meta) => (
          <li key={meta.key + meta.revision} class="card p-5">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 class="font-bold">{meta.title}</h2>
                <p class="mt-1 text-xs text-zinc-500">
                  {new Date(meta.updated).toLocaleString("ko-KR")} 수정 · 상세 내역 {meta.count}건{" "}
                  {meta.key === active && " · 지금 열림"}
                </p>
              </div>
              <button
                type="button"
                class="btn-primary"
                onClick={() =>
                  run(async () => {
                    const next = await call("open", meta.key);
                    open(next, next.result.match.length ? "랭킹" : "관리");
                  })
                }
              >
                열기
              </button>
            </div>
            <details class="mt-4">
              <summary class="text-sm font-semibold text-zinc-500">이름 수정</summary>
              <form
                class="mt-3 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const title = String(new FormData(e.currentTarget).get("name"));
                  run(async () => refresh(await call("rename", { ...version(meta), title })));
                }}
              >
                <input
                  aria-label={`${meta.title}의 새 이름`}
                  class="field-input flex-1"
                  required
                  name="name"
                  defaultValue={meta.title}
                  maxLength={limits.title}
                />
                <button class="btn-secondary" type="submit">
                  저장
                </button>
              </form>
            </details>
            <button
              type="button"
              class="btn-ghost danger mt-3"
              onClick={() =>
                ask(
                  `‘${meta.title}’ 랭킹을 삭제할까요? 항목, 점수, 투표 내역이 모두 사라지며 되돌릴 수 없습니다.`,
                  () => run(async () => refresh(await call("delete", version(meta)))),
                )
              }
            >
              삭제
            </button>
          </li>
        ))}
        {!list.length && <li class="card p-8 text-center muted">아직 랭킹이 없습니다.</li>}
      </ul>
      <section class="card p-5">
        <h2 class="font-bold">백업 불러오기</h2>
        <Upload restore={restore} />
      </section>
    </div>
  );
}

export function Preview({
  data,
  state,
  cancel,
  accept,
}: {
  data: Commands["preview"][1];
  state?: Snapshot;
  cancel: () => void;
  accept: () => void;
}) {
  return (
    <div class="mx-auto max-w-2xl">
      <h1 class="mb-2 font-display text-2xl font-bold">백업 불러오기 확인</h1>
      <p class="mb-6 muted">‘{data.title}’ 랭킹을 새로 추가합니다. 기존 랭킹은 그대로 유지됩니다.</p>
      <section class="card p-5 sm:p-6">
        <table class="w-full text-left text-sm">
          <thead>
            <tr class="border-b border-zinc-200 dark:border-zinc-800">
              <th class="py-3">구분</th>
              {state && <th>현재</th>}
              <th>백업 파일</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["항목", state?.board.items.length, data.items, "개"],
              ["평가 기준", state?.board.criteria.length, data.criteria, "개"],
              ["투표 내역", state?.count, data.votes, "건"],
            ].map(([name, before, after, unit]) => (
              <tr key={name}>
                <th scope="row" class="py-3">
                  {name}
                </th>
                {state && (
                  <td>
                    {before}
                    {unit}
                  </td>
                )}
                <td>
                  {after}
                  {unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="mt-5 flex flex-wrap gap-3">
          <button type="button" class="btn-primary" onClick={accept}>
            새 랭킹으로 불러오기
          </button>
          <button type="button" class="btn-secondary" onClick={cancel}>
            취소
          </button>
        </div>
      </section>
    </div>
  );
}
