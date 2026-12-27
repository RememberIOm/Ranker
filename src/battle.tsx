import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./icon.tsx";
import type { Snapshot } from "./protocol.ts";
import { type Controls, Modal, score } from "./ui.tsx";

type Choice = { best?: number; worst?: number; tie?: boolean; skip?: boolean };
function partition(ids: number[], { best, worst, tie, skip }: Choice) {
  if (skip) return null;
  if (!tie && (!best || (ids.length === 3 && !worst))) return undefined;
  const rest = ids.filter((id) => id !== best && id !== worst);
  return [...(best ? [[best]] : []), rest, ...(worst ? [[worst]] : [])];
}
function select(c: Choice, id: number, three: boolean): Choice {
  if (!three) return { best: id };
  if (c.tie && !c.best) return { best: id };
  if (c.best === id) return { worst: c.worst };
  if (c.worst === id) return { best: c.best };
  if (!c.best) return { best: id, worst: c.worst };
  return { best: c.best, worst: id };
}
function role(c: Choice, id: number) {
  if (c.best === id) return "최고";
  if (c.worst === id) return "최하";
  if (c.tie) return "동률";
  if (c.best && c.worst) return "중간";
  return "";
}
const roleClass = { 최고: "sel-best", 최하: "sel-worst", 동률: "sel-tied", 중간: "sel-middle", "": "" };
const accents = ["violet", "rose", "sky"];

function Result({
  state,
  previous,
  close,
  undo,
}: {
  state: Snapshot;
  previous: Snapshot["result"];
  close: () => void;
  undo: () => void;
}) {
  const { board: b, last: vote, result } = state;
  const [auto, setAuto] = useState(b.autoSkip);
  const seconds = b.seconds ?? 3;
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!auto) return;
    const timer = setTimeout(close, seconds * 1000);
    const animation = bar.current?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
      duration: seconds * 1000,
      fill: "forwards",
    });
    return () => {
      clearTimeout(timer);
      animation?.cancel();
    };
  }, [auto, seconds, close]);
  if (!vote) return null;
  const three = vote.items.length === 3;
  return (
    <Modal title="대결 결과" close={close} cls={three ? "max-w-xl" : "max-w-lg"}>
      <h2 class="text-center font-display text-[11px] font-extrabold tracking-widest text-violet-600 dark:text-violet-400">
        대결 결과
      </h2>
      <div class="mt-2 flex items-center justify-center gap-3 text-center font-display font-bold">
        {vote.items.map((item, i) => (
          <span
            key={item.id}
            class={`min-w-0 truncate ${three ? "flex-1 text-sm sm:text-base" : "sm:text-lg"}`}
          >
            {!three && i === 1 && (
              <span class="mr-3 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold text-zinc-500 dark:bg-zinc-800">
                VS
              </span>
            )}
            {item.name}
          </span>
        ))}
      </div>
      <div class="mt-4 flex max-h-[45dvh] flex-col gap-2 overflow-y-auto pr-1">
        {vote.answers.every((a) => !a.groups) && (
          <p class="py-2 text-center text-xs text-zinc-500">모든 기준을 건너뛰어 점수가 그대로입니다.</p>
        )}
        {vote.answers.map(({ id, label, groups }, j) => {
          const color = b.criteria[j].color ?? "blue";
          if (!groups)
            return (
              <p key={id} class="rounded-xl bg-zinc-50 px-3 py-3 text-center muted dark:bg-zinc-800/60">
                {label} · 건너뜀
              </p>
            );
          const winner = groups[0].length === 1 ? groups[0][0] : undefined;
          const worst = groups.at(-1)!;
          const center = (
            <div
              title={label}
              class={`${three ? "" : "max-w-24 truncate"} text-center text-[11px] font-extrabold tracking-wide text-${color}-600 dark:text-${color}-400`}
            >
              {!three && (
                <span class="mr-1 text-sm">
                  {winner === undefined ? "=" : winner === vote.items[0].id ? "◀" : "▶"}
                </span>
              )}
              {label}
            </div>
          );
          const values = vote.items.map((item, i) => {
            const estimate = result.estimates[j];
            const mu = estimate.means.get(item.id)!;
            const diff = (mu - previous.estimates[j].means.get(item.id)!) * b.scale;
            const icon =
              winner === item.id
                ? "crown"
                : worst.length === 1 && worst[0] === item.id
                  ? "arrow-down"
                  : groups.length < 3
                    ? "equals"
                    : undefined;
            return (
              <div
                key={item.id}
                class={`flex flex-wrap items-center justify-center gap-x-1.5 text-center tabular-nums ${three ? "flex-col" : i === 1 ? "max-sm:flex-col sm:flex-row-reverse" : "max-sm:flex-col"}`}
              >
                <span class="font-display text-sm font-bold">
                  {score(b, mu, 0)}
                  <span class="text-[10px] font-medium text-zinc-400">
                    ±{Math.round(estimate.deviations.get(item.id)! * b.scale)}
                  </span>
                </span>
                <span
                  class={`text-xs font-bold ${diff > 0 ? "text-emerald-600 dark:text-emerald-400" : diff < 0 ? "text-rose-600 dark:text-rose-400" : "text-zinc-400"}`}
                >
                  {diff > 0 ? "+" : ""}
                  {diff.toFixed(1)}
                </span>
                {three && icon && (
                  <Icon
                    name={icon}
                    cls={icon === "arrow-down" ? "size-4 text-rose-500" : "size-4 text-amber-500"}
                  />
                )}
              </div>
            );
          });
          return (
            <div
              key={id}
              class="animate-result-row rounded-xl bg-zinc-50 px-3 py-2.5 dark:bg-zinc-800/60"
            >
              <span class="sr-only">
                {groups
                  .map((group) => group.map((x) => vote.items.find((a) => a.id === x)?.name).join(" = "))
                  .join(" 〉 ")}
              </span>
              {three ? (
                <>
                  {center}
                  <div class="mt-1.5 grid grid-cols-3 gap-2">{values}</div>
                </>
              ) : (
                <div class="grid grid-cols-[1fr_minmax(0,auto)_1fr] items-center gap-2">
                  {values[0]}
                  {center}
                  {values[1]}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {auto ? (
        <div class="mt-5">
          <div class="rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div ref={bar} class="h-1.5 origin-left rounded-full bg-violet-500" />
          </div>
          <div class="mt-3 flex items-center justify-between gap-3">
            <p class="text-xs text-zinc-500">{seconds}초 뒤 다음 대결로 넘어갑니다</p>
            <button type="button" class="btn-secondary px-4 py-2 text-xs" onClick={() => setAuto(false)}>
              멈추기
            </button>
          </div>
        </div>
      ) : (
        <div class="mt-5 flex flex-wrap justify-center gap-2">
          <button type="button" class="btn-primary py-3 sm:px-10" onClick={close}>
            <Icon name="swords" />
            다음 대결
          </button>
          <button type="button" class="btn-ghost" onClick={undo}>
            투표 취소
          </button>
        </div>
      )}
    </Modal>
  );
}

function Criterion({
  state,
  index: j,
  c,
  choose,
  names,
}: {
  state: Snapshot;
  index: number;
  c: Choice;
  choose: (c: Choice) => void;
  names: string[];
}) {
  const {
    board: b,
    result: { match: ids, estimates },
  } = state;
  const { color = "blue", label } = b.criteria[j];
  const three = ids.length === 3;
  const estimate = estimates[j];
  const probs = estimate.prediction?.map((p) => `${(p * 100).toFixed(1)}%`);
  const done = partition(ids, c) !== undefined;
  const allTied = !!c.tie && !c.best && !c.worst;
  const worstOnly = !!c.worst && !!c.tie;
  function option(id: number, i: number) {
    const selected = role(c, id);
    const active = three
      ? roleClass[selected]
      : c.best === id
        ? i === 0
          ? "selected-1"
          : "selected-2"
        : "";
    return (
      <button
        key={id}
        type="button"
        class={`vote-btn min-w-0 ${active}`}
        aria-label={`${label}: ${names[i]} ${three && selected ? selected : "선택"}`}
        aria-pressed={!!active}
        onClick={() => choose(select(c, id, three))}
      >
        <span
          class={`font-display text-xs font-extrabold text-${accents[i]}-600 dark:text-${accents[i]}-400`}
        >
          {"ABC"[i]}
        </span>
        {b.blind ? (
          <span class="text-sm font-semibold">선택</span>
        ) : (
          <>
            <span class="font-display font-bold tabular-nums text-base sm:text-lg">
              {score(b, estimate.means.get(id)!, 0)}
              <span class="ml-0.5 text-[11px] font-medium text-zinc-400">
                ±{Math.round(estimate.deviations.get(id)! * b.scale)}
              </span>
            </span>
            {probs && (
              <span class="text-xs font-semibold text-zinc-500 dark:text-zinc-400">{probs[i * 2]}</span>
            )}
          </>
        )}
        {three && <span class="role-icon">{selected}</span>}
      </button>
    );
  }
  return (
    <section class={`criteria-card animate-slide-up ${done ? "voted" : ""}`}>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <h3 class={`mr-auto text-lg font-bold text-${color}-600 dark:text-${color}-400`}>{label}</h3>
        {three && (
          <>
            {c.best && (
              <button
                type="button"
                class="mode-chip"
                aria-pressed={!!c.tie}
                onClick={() => choose({ best: c.best, tie: !c.tie })}
              >
                나머지 동률
              </button>
            )}
            {((c.best && !c.worst) || (!c.best && c.worst)) && (
              <button
                type="button"
                class="mode-chip"
                aria-pressed={worstOnly}
                onClick={() =>
                  choose(worstOnly ? { best: c.worst } : { worst: c.best ?? c.worst, tie: true })
                }
              >
                이것만 최하
              </button>
            )}
            <button
              type="button"
              class="mode-chip"
              aria-pressed={allTied}
              onClick={() => choose(allTied ? {} : { tie: true })}
            >
              모두 동률
            </button>
          </>
        )}
        <button
          type="button"
          class="mode-chip"
          aria-pressed={!!c.skip}
          onClick={() => choose(c.skip ? {} : { skip: true })}
        >
          건너뛰기
        </button>
      </div>
      {probs && (
        <div
          class="mb-3 flex h-2 w-full gap-px overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
          role="img"
          aria-label={`${label} 예상 승·무·패 ${probs.join(" · ")}`}
        >
          <div class="bg-violet-500" style={{ width: probs[0] }} />
          <div class="bg-zinc-300 dark:bg-zinc-600" style={{ width: probs[1] }} />
          <div class="bg-rose-500" style={{ width: probs[2] }} />
        </div>
      )}
      {three ? (
        <div class="grid grid-cols-3 gap-2">{ids.map(option)}</div>
      ) : (
        <div class="grid grid-cols-[1fr_auto_1fr] gap-2">
          {option(ids[0], 0)}
          <button
            type="button"
            class={`vote-btn min-w-24 sm:min-w-32 ${allTied ? "selected-draw" : ""}`}
            aria-label={`${label}: 무승부 선택`}
            aria-pressed={allTied}
            onClick={() => choose({ tie: true })}
          >
            <span class="text-base font-bold">무승부</span>
            {probs && (
              <span class="text-xs font-semibold text-zinc-500 dark:text-zinc-400">{probs[1]}</span>
            )}
          </button>
          {option(ids[1], 1)}
        </div>
      )}
    </section>
  );
}

export function Battle({ state, change, play, go, focus }: Controls) {
  const {
    board: b,
    result: { match: ids, ranks, counts },
  } = state;
  const [choices, setChoices] = useState<Choice[]>([]);
  const [previous, setPrevious] = useState<Snapshot["result"]>();
  const submit = useRef<HTMLButtonElement>(null);
  const closeResult = useCallback(() => {
    setPrevious(undefined);
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>(".vote-btn")?.focus({ preventScroll: true }),
    );
  }, []);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key === "Enter" &&
        !e.repeat &&
        !document.querySelector("dialog[open],main[inert]")
      ) {
        e.preventDefault();
        submit.current?.click();
      }
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  if (!ids.length)
    return (
      <section class="flex min-h-[60dvh] flex-col items-center justify-center text-center">
        <div class="animate-float text-7xl" aria-hidden="true">
          📭
        </div>
        <h1 class="animate-slide-up mt-6 font-display text-2xl font-bold sm:text-3xl">
          항목이 부족합니다
        </h1>
        <p class="animate-slide-up mt-3 muted">대결하려면 항목이 2개 이상 있어야 합니다.</p>
        <button
          type="button"
          class="btn-primary animate-slide-up mt-8 px-8 py-3.5 text-base"
          onClick={() => go("관리")}
        >
          항목 추가
        </button>
      </section>
    );
  const answers = b.criteria.map((_, i) => partition(ids, choices[i] ?? {}));
  const total = answers.length,
    done = answers.filter((a) => a !== undefined).length;
  const three = ids.length === 3;
  const names = ids.map((id) => b.items.find((i) => i.id === id)!.name);
  const quick = (choice: Choice) => setChoices(b.criteria.map(() => choice));
  return (
    <div class="mx-auto max-w-3xl">
      {focus && (
        <div class="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-violet-300/70 bg-violet-100/60 px-4 py-3 text-sm font-semibold text-violet-800 dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-300">
          <Icon name="target" />
          <span class="mr-auto truncate">‘{names[ids.indexOf(focus)]}’ 집중 평가 중</span>
          <button class="shrink-0 p-2 font-bold" type="button" onClick={() => go("관리")}>
            종료
          </button>
        </div>
      )}
      <h1 class="sr-only">{names.join(" 대 ")} 대결</h1>
      <header class="mb-6 text-center">
        <p class="inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-white px-4 py-1.5 text-[11px] font-bold tracking-widest text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <span class="text-violet-600 dark:text-violet-400">대결</span> · {three ? "3개 비교" : "1대1"}
        </p>
        <h2 class="mt-3 font-display text-xl font-bold sm:text-2xl">
          기준마다 {three ? "최고와 최하를 순서대로" : "더 나은 쪽을"} 고르세요
        </h2>
        <p class="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          {b.blind && "점수와 순위는 투표 전에 숨깁니다. "}잘 모르는 기준은 건너뛰어도 됩니다.
          Ctrl+Enter로 저장합니다.
        </p>
      </header>
      <div
        class={`sticky [@media(max-height:32rem)]:static top-[7.25rem] z-20 mb-6 grid rounded-2xl bg-zinc-50/90 backdrop-blur-md sm:gap-4 md:top-16 dark:bg-zinc-950/90 ${three ? "grid-cols-3 gap-2" : "grid-cols-2 gap-3"}`}
      >
        {ids.map((id, i) => (
          <div
            key={id}
            class={`card animate-slide-up relative min-w-0 text-center sm:p-5 ${three ? "p-3" : "p-4"}`}
          >
            <span
              class={`absolute top-0 left-0 rounded-br-xl bg-${accents[i]}-500 px-2 py-0.5 font-display text-xs font-extrabold text-white`}
            >
              {"ABC"[i]}
            </span>
            <strong
              class={`mt-3 block max-h-[18dvh] overflow-y-auto font-display font-bold ${three ? "text-sm sm:text-lg" : "text-lg sm:text-xl"}`}
            >
              {names[i]}
            </strong>
            {!b.blind && (
              <div class="mt-2 flex flex-wrap items-center justify-center gap-1 text-[11px] font-semibold sm:text-xs">
                <span
                  class={`rounded-full bg-${accents[i]}-100 px-2 py-0.5 text-${accents[i]}-700 dark:bg-${accents[i]}-500/15 dark:text-${accents[i]}-300`}
                >
                  #{ranks.get(id)} / {b.items.length}
                </span>
                <span class="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                  응답 {counts.get(id)}회
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
      <div class="flex flex-col gap-3">
        {b.criteria.map((c, i) => (
          <Criterion
            key={c.id}
            state={state}
            index={i}
            c={choices[i] ?? {}}
            names={names}
            choose={(choice) => {
              const next = choices.slice();
              next[i] = choice;
              setChoices(next);
            }}
          />
        ))}
      </div>
      <div class="mt-4 flex flex-wrap justify-center gap-2">
        {ids.map((id, i) => (
          <button key={id} type="button" class="mode-chip" onClick={() => quick({ best: id })}>
            모두 {"ABC"[i]}
            {three ? " 최고" : ""}
          </button>
        ))}
        <button type="button" class="mode-chip" onClick={() => quick({ tie: true })}>
          {three ? "모두 동률" : "모두 무승부"}
        </button>
        <button type="button" class="mode-chip" onClick={() => quick({ skip: true })}>
          모두 건너뛰기
        </button>
        <button type="button" class="mode-chip" onClick={() => setChoices([])}>
          초기화
        </button>
        <button
          type="button"
          class="mode-chip"
          onClick={() => {
            setChoices([]);
            play(focus);
          }}
        >
          다시 뽑기
        </button>
      </div>
      <div class="sticky bottom-0 z-30 mt-6 -mx-4 sm:-mx-6 pb-[env(safe-area-inset-bottom)]">
        <div class="flex items-center gap-3 border-t border-zinc-200/70 bg-zinc-50/90 px-4 py-3 backdrop-blur-md sm:px-6 dark:border-zinc-800/70 dark:bg-zinc-950/90">
          <svg
            viewBox="0 0 32 32"
            class="size-12 -rotate-90"
            role="progressbar"
            aria-valuenow={done}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-label="투표 진행률"
          >
            <title>투표 진행률</title>
            <circle
              cx="16"
              cy="16"
              r="14"
              fill="none"
              stroke-width="3.5"
              class="stroke-zinc-200 dark:stroke-zinc-800"
            />
            <circle
              cx="16"
              cy="16"
              r="14"
              fill="none"
              stroke-width="3.5"
              stroke-linecap="round"
              pathLength="1"
              stroke-dasharray="1"
              stroke-dashoffset={1 - done / total}
              class="stroke-violet-500 transition-[stroke-dashoffset] duration-300"
            />
          </svg>
          <div class="min-w-0 flex-1" aria-live="polite">
            <p class="font-display text-sm font-extrabold tabular-nums">
              {done}/{total}
            </p>
            <p class="truncate text-xs font-medium text-zinc-500 dark:text-zinc-400">
              {done === total ? "선택 완료" : `${total - done}개 남음`}
            </p>
          </div>
          <button
            ref={submit}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            type="button"
            class="btn-primary shrink-0 px-6 py-3"
            disabled={done !== total}
            onClick={() => {
              if (done !== total) return;
              change({ type: "vote", ids, answers: answers as (number[][] | null)[] }, () => {
                setPrevious(state.result);
                setChoices([]);
                window.scrollTo({ top: 0, behavior: "instant" });
              });
            }}
          >
            <Icon name="swords" />
            투표 저장
          </button>
        </div>
      </div>
      {previous && (
        <Result
          state={state}
          previous={previous}
          close={closeResult}
          undo={() => {
            setPrevious(undefined);
            change({ type: "undo" });
          }}
        />
      )}
    </div>
  );
}
