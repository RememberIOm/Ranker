import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { call } from "./client.ts";
import type { Vote } from "./domain.ts";
import { Icon } from "./icon.tsx";
import { ItemActions, ItemEdit } from "./manage.tsx";
import { minEvaluations, pageSize, topRank } from "./protocol.ts";
import type { Row } from "./rank.ts";
import { type Controls, Download, describeVote, Pages, score, version } from "./ui.tsx";

function Distribution({
  rows,
  state: { board: b },
  criterion,
}: {
  rows: Row[];
  state: Controls["state"];
  criterion: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const category = b.criteria[criterion]?.label ?? "종합 점수";
  const color = criterion === -1 ? "violet" : (b.criteria[criterion].color ?? "blue");
  useEffect(() => {
    const canvas = ref.current!;
    let live = true;
    let chart: { destroy: () => void } | undefined;
    const observer = new MutationObserver(() => draw());
    function draw() {
      void import("./chart.ts").then(({ distribution }) => {
        if (!live) return;
        chart?.destroy();
        chart = distribution(
          canvas,
          rows.map((r) => b.center + r.mu * b.scale),
          getComputedStyle(canvas).color,
        );
      });
    }
    draw();
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      live = false;
      observer.disconnect();
      chart?.destroy();
    };
  }, [rows, b, color]);
  return (
    <section class="card mb-6 p-4 sm:p-5">
      <h2 class="font-display text-sm font-bold tracking-wide text-zinc-700 dark:text-zinc-300">
        점수 분포 · {category}
      </h2>
      <div class="mt-3 h-52 sm:h-64">
        <canvas
          ref={ref}
          class={`text-${color}-600`}
          role="img"
          aria-label={`${category} 점수 분포 (항목 ${rows.length}개). 자세한 점수는 아래 표에 있습니다.`}
        />
      </div>
    </section>
  );
}

function RankingRow({
  row: r,
  controls,
  criterion,
  range,
}: {
  row: Row;
  controls: Controls;
  criterion: number;
  range?: number[];
}) {
  const { board: b, result } = controls.state;
  const [editing, edit] = useState(false);
  const item = { item: r, controls, edit };
  const menu = useRef<HTMLDivElement>(null);
  return (
    <tr class="group transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
      <td class="px-4 py-3 tabular-nums">
        <span
          class={`font-display font-extrabold ${r.rank === 1 ? "text-amber-500" : r.rank > 3 ? "text-zinc-400" : "text-violet-500 dark:text-violet-400"}`}
        >
          {r.rank}
        </span>
        {range && (
          <span class="block text-[10px] text-zinc-400" title="90% 순위 범위">
            {range.join("–")}위
          </span>
        )}
      </td>
      <td class={editing ? "min-w-80 px-4 py-3" : "min-w-24 max-w-64 px-4 py-3"}>
        {editing ? <ItemEdit {...item} /> : <span class="font-semibold">{r.name}</span>}
      </td>
      <td class="px-4 py-3 text-right whitespace-nowrap">
        <span
          class={`font-display font-bold ${criterion === -1 ? "text-violet-600 dark:text-violet-400" : ""}`}
        >
          {score(b, r.total)}
        </span>
        {criterion === -1 && (
          <span class="text-[10px] text-zinc-400"> ±{(r.sd * b.scale).toFixed(1)}</span>
        )}
        {result.insufficient.has(r.id) && <span class="badge ml-1">평가 부족</span>}
      </td>
      {r.scores.map(({ mu, sd }, i) => {
        const c = b.criteria[i],
          color = c.color ?? "blue";
        return (
          <td key={c.id} class="px-4 py-3 text-right whitespace-nowrap">
            <span
              class={
                criterion === i ? `font-bold text-${color}-600 dark:text-${color}-400` : "font-medium"
              }
            >
              {score(b, mu)}
            </span>
            <span class="text-[10px] text-zinc-400"> ±{(b.scale * sd).toFixed(1)}</span>
          </td>
        );
      })}
      <td class="px-4 py-3 text-right text-zinc-500">{r.count}</td>
      <td class="px-2 py-3 text-right">
        <button
          type="button"
          class="icon-btn pointer-fine:lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100"
          aria-label={`${r.name} 메뉴`}
          popovertarget={`menu-${r.id}`}
        >
          <svg viewBox="0 0 24 24" fill="currentColor" class="size-5" aria-hidden="true">
            <circle cx="12" cy="5" r="1.7" />
            <circle cx="12" cy="12" r="1.7" />
            <circle cx="12" cy="19" r="1.7" />
          </svg>
        </button>
        <div
          id={`menu-${r.id}`}
          ref={menu}
          popover="auto"
          class="dropdown-menu text-left"
          onClickCapture={() => menu.current?.hidePopover()}
        >
          <ItemActions {...item} menu />
        </div>
      </td>
    </tr>
  );
}

export function Ranking(props: Controls) {
  const { state, run, go } = props;
  const { board: b, result } = state;
  const [criterion, setCriterion] = useState(-1);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [ranges, setRanges] = useState<Map<number, number[]>>();
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setRanges(undefined);
    setError("");
    call("ranking", { ...version(state), criterion })
      .then((r) => {
        if (live) setRows(r);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [state, criterion]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (
      rows?.filter(
        (r) =>
          r.name.toLowerCase().includes(query) &&
          (filter === "top"
            ? r.rank <= topRank
            : filter === "uncertain"
              ? result.insufficient.has(r.id)
              : true),
      ) ?? []
    );
  }, [rows, search, filter, result]);
  const at = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const sorts = [{ id: 0, label: "종합", color: "violet" }, ...b.criteria];
  function sort(i: number) {
    if (i === criterion) return;
    setPage(0);
    setRows(undefined);
    setCriterion(i);
  }
  return (
    <div class="animate-fade-in">
      <header class="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 class="page-title">
          <Icon name="trophy" cls="size-7 text-amber-500" />
          랭킹
        </h1>
        {rows && rows.length > 1 && !ranges && (
          <button
            type="button"
            class="btn-secondary"
            onClick={() =>
              run(async () => setRanges(await call("intervals", { ...version(state), criterion })))
            }
          >
            90% 순위 범위 계산
          </button>
        )}
      </header>
      <form
        class="mb-5 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(0);
        }}
      >
        <label class="block min-w-28 flex-1">
          <span class="field-label">항목 검색</span>
          <input
            type="search"
            value={search}
            onInput={(e) => {
              setSearch(e.currentTarget.value);
              setPage(0);
            }}
            placeholder="이름으로 검색"
            class="field-input"
          />
        </label>
        <label class="block">
          <span class="field-label">표시할 항목</span>
          <select
            value={filter}
            class="field-input"
            onChange={(e) => {
              setFilter(e.currentTarget.value);
              setPage(0);
            }}
          >
            <option value="all">전체</option>
            <option value="uncertain">평가 부족</option>
            <option value="top">상위 {topRank}위</option>
          </select>
        </label>
        <button type="submit" class="btn-primary">
          적용
        </button>
      </form>
      <p class="mb-5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        종합 점수는 기준별 점수에 가중치를 반영한 평균입니다. ±는 점수의 추정 표준편차입니다. 한
        기준이라도 투표가 {minEvaluations}번 미만이면 ‘평가 부족’으로 표시합니다. 응답 수는 선택한
        기준에서 평가한 횟수입니다. {ranges && "순위 옆 숫자는 90% 확률로 예상되는 순위 구간입니다."}
      </p>
      <nav class="mb-6 flex gap-2 overflow-x-auto pb-1 scrollbar-hide" aria-label="랭킹 정렬">
        {sorts.map((c, i) => (
          <button
            key={c.id}
            type="button"
            aria-current={criterion === i - 1 ? "page" : undefined}
            onClick={() => sort(i - 1)}
            title={c.label}
            class={`min-h-11 max-w-64 shrink-0 truncate rounded-full px-4 text-sm font-bold transition ${criterion === i - 1 ? `bg-${c.color ?? "blue"}-600 text-white shadow-sm` : "border border-zinc-300 bg-white text-zinc-600 hover:border-violet-400 hover:text-violet-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"}`}
          >
            {c.label}
          </button>
        ))}
      </nav>
      {error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p role="status">순위를 계산하고 있습니다…</p>
      ) : filtered.length ? (
        <>
          <Distribution rows={filtered} state={state} criterion={criterion} />
          <div class="card relative overflow-x-auto">
            <table aria-label="순위표" class="w-full min-w-max text-left text-sm tabular-nums">
              <thead class="border-b border-zinc-200 text-xs font-bold tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <tr>
                  <th class="px-4 py-3.5">#</th>
                  <th class="px-4 py-3.5">항목</th>
                  {sorts.map((c, i) => (
                    <th key={c.id} class="px-4 py-3.5 text-right">
                      <button
                        type="button"
                        title={c.label}
                        class={`min-h-9 max-w-56 truncate px-1.5 hover:text-violet-600 ${criterion === i - 1 ? `text-${c.color ?? "blue"}-600 dark:text-${c.color ?? "blue"}-400` : ""}`}
                        onClick={() => sort(i - 1)}
                      >
                        {c.label}
                      </button>
                    </th>
                  ))}
                  <th class="px-4 py-3.5 text-right">응답 수</th>
                  <th>
                    <span class="sr-only">항목 메뉴</span>
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {filtered.slice(at * pageSize, (at + 1) * pageSize).map((r) => (
                  <RankingRow
                    key={r.id}
                    row={r}
                    controls={props}
                    criterion={criterion}
                    range={ranges?.get(r.id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <Pages page={at} count={filtered.length} set={setPage} />
        </>
      ) : (
        <section class="card px-5 py-12 text-center" role="status">
          <p class="mb-4 muted">
            {rows.length ? "조건에 맞는 항목이 없습니다." : "아직 추가한 항목이 없습니다."}
          </p>
          <button
            type="button"
            class="btn-primary"
            onClick={() => {
              if (!rows.length) go("관리");
              else {
                setSearch("");
                setFilter("all");
                setPage(0);
              }
            }}
          >
            {rows.length ? "필터 초기화" : "항목 추가"}
          </button>
        </section>
      )}
    </div>
  );
}
export function History({ state, change, go, ask, run, recalculate }: Controls) {
  const [page, setPage] = useState(0);
  const [votes, setVotes] = useState<Vote[]>([]);
  const [error, setError] = useState("");
  const at = Math.min(page, Math.max(0, Math.ceil(state.count / pageSize) - 1));
  useEffect(() => {
    let live = true;
    call("history", { ...version(state), page: at })
      .then((rows) => {
        if (live) setVotes(rows);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [state, at]);
  return (
    <div class="mx-auto max-w-3xl">
      <header class="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="font-display text-2xl font-bold">투표 내역</h1>
          <p class="mt-2 muted">투표 {state.count}건</p>
        </div>
        <button type="button" class="btn-primary" onClick={() => go("대결")}>
          대결로 돌아가기
        </button>
      </header>
      {state.count > 0 && (
        <button
          type="button"
          class="btn-secondary mb-5"
          onClick={() =>
            ask("마지막 투표를 취소할까요? 남은 투표로 점수를 다시 계산합니다.", () =>
              change({ type: "undo" }, () => setPage(0)),
            )
          }
        >
          마지막 투표 취소
        </button>
      )}
      {state.accumulated && <p class="mb-4 muted">비운 내역의 응답도 점수에 반영됩니다.</p>}
      {error && <p role="alert">{error}</p>}
      <div class="flex flex-col gap-3">
        {votes.map((vote, i) => (
          <article key={state.count - at * pageSize - i} class="card p-5">
            <div class="mb-2 flex flex-wrap justify-between gap-2">
              <h2 class="font-bold">{vote.items.map((item) => item.name).join(" · ")}</h2>
              <span class="text-xs text-zinc-500">{vote.items.length === 3 ? "3개 비교" : "1대1"}</span>
            </div>
            <p class="mb-3 text-xs text-zinc-500">
              <time dateTime={new Date(vote.time).toISOString()}>
                {new Date(vote.time).toLocaleString("ko-KR")}
              </time>
            </p>
            <ul class="flex flex-col gap-1 text-sm text-zinc-600 dark:text-zinc-300">
              {vote.answers.map((a, j) => (
                <li key={a.id}>{describeVote(vote, j)}</li>
              ))}
            </ul>
          </article>
        ))}
        {!state.count && <p class="card p-8 text-center muted">아직 투표 내역이 없습니다.</p>}
      </div>
      <Pages page={at} count={state.count} set={setPage} />
      <details class="card mt-6 p-5">
        <summary class="font-semibold">현재 설정으로 다시 계산</summary>
        <p class="my-4 muted leading-relaxed">
          누적 응답과 상세 내역을 다시 읽어 점수를 계산합니다. 삭제한 기준은 제외됩니다.
        </p>
        <button
          type="button"
          class="btn-secondary"
          onClick={() => ask("현재 설정으로 다시 계산할까요?", recalculate)}
        >
          다시 계산
        </button>
      </details>
      {state.count > 0 && (
        <details class="card mt-5 p-5">
          <summary class="font-semibold">내역 비우기</summary>
          <p class="my-4 muted">
            점수와 누적 응답은 남기고 상세 내역만 비웁니다. 비운 뒤에는 이전 투표를 취소할 수 없습니다.
          </p>
          <Download state={state} run={run} history />
          <button
            type="button"
            class="btn-secondary"
            onClick={() =>
              ask("상세 내역을 비울까요? 점수는 그대로입니다.", () =>
                change({ type: "clear" }, () => setPage(0)),
              )
            }
          >
            내역 비우기
          </button>
        </details>
      )}
    </div>
  );
}
