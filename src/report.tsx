import { useEffect, useState } from "preact/hooks";
import { call } from "./client.ts";
import type { Vote } from "./domain.ts";
import { pageSize } from "./protocol.ts";
import type { Row } from "./rank.ts";
import { type Controls, describeVote, Pages, score, version } from "./ui.tsx";

export function Ranking({ state, play, run }: Controls) {
  const { board: b, result } = state;
  const [criterion, setCriterion] = useState(-1);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [ranges, setRanges] = useState<Map<number, number[]>>();
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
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
  if (error)
    return (
      <section>
        <p role="alert">{error}</p>
      </section>
    );
  if (!rows) return <section role="status">순위를 계산하고 있습니다…</section>;
  const filtered = rows.filter((r) => r.name.toLowerCase().includes(search.trim().toLowerCase()));
  if (!rows.length) return <section>관리에서 항목을 추가하면 순위가 표시됩니다.</section>;
  return (
    <section>
      <div class="line">
        <h2>순위표</h2>
        {rows.length > 1 && !ranges && (
          <button
            type="button"
            onClick={() =>
              run(async () => {
                setRanges(await call("intervals", { ...version(state), criterion }));
              })
            }
          >
            90% 순위 범위 계산
          </button>
        )}
      </div>
      <div class="fields">
        <label>
          정렬 기준
          <select
            value={criterion}
            onChange={(e) => {
              setRows(undefined);
              setCriterion(Number(e.currentTarget.value));
              setPage(0);
              setRanges(undefined);
            }}
          >
            <option value="-1">종합 점수</option>
            {b.criteria.map((c, i) => (
              <option key={c.id} value={i}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          항목 검색
          <input
            type="search"
            value={search}
            onInput={(e) => {
              setSearch(e.currentTarget.value);
              setPage(0);
            }}
            placeholder="이름으로 찾기"
          />
        </label>
      </div>
      <p>점수 옆의 ±는 추정 표준편차입니다. 응답 수는 선택한 기준에서 평가한 횟수입니다.</p>
      {ranges && <p>90% 범위는 현재 응답에서 추정한 순위 분포의 가운데 90%입니다.</p>}
      {!filtered.length ? (
        <p>검색 결과가 없습니다.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>순위</th>
              <th>항목</th>
              <th>점수</th>
              <th>응답</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(page * pageSize, (page + 1) * pageSize).map((r) => (
              <tr key={r.id}>
                <td>
                  <b>{r.rank}</b>
                  {ranges && <small>{ranges.get(r.id)?.join("–")}위</small>}
                </td>
                <td>
                  <strong>{r.name}</strong>
                  {result.match.length > 0 && (
                    <button type="button" class="link" onClick={() => play(r.id)}>
                      이 항목 대결
                    </button>
                  )}
                </td>
                <td>
                  {score(b, r.mu)}
                  <small>± {(r.sd * b.scale).toFixed(1)}</small>
                </td>
                <td>{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pages page={page} count={filtered.length} set={setPage} />
    </section>
  );
}

export function History({ state, change }: Controls) {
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
    <section>
      <div class="line">
        <h2>
          투표 내역 <small>{state.count}</small>
        </h2>
        {state.count > 0 && (
          <button
            type="button"
            onClick={() => {
              if (confirm("가장 최근 투표를 취소하고 점수를 다시 계산할까요?"))
                change({ type: "undo" }, () => setPage(0));
            }}
          >
            마지막 투표 취소
          </button>
        )}
      </div>
      {state.accumulated && <p>비운 내역의 응답도 점수에 반영됩니다.</p>}
      {!state.count && <p>저장된 상세 내역이 없습니다.</p>}
      {error && <p role="alert">{error}</p>}
      {votes.map((vote, i) => (
        <article key={state.count - at * pageSize - i}>
          <small>
            #{state.count - at * pageSize - i} · {new Date(vote.time).toLocaleString("ko-KR")}
          </small>
          <h3>{vote.items.map((item) => item.name).join(" / ")}</h3>
          {vote.answers.map((a, j) => (
            <div key={a.id}>{describeVote(vote, j)}</div>
          ))}
        </article>
      ))}
      <Pages page={at} count={state.count} set={setPage} />
      {state.count > 0 && (
        <button
          type="button"
          class="danger"
          onClick={() => {
            if (
              confirm(
                "점수와 누적 응답은 유지합니다. 상세 내역을 비우면 해당 투표는 취소할 수 없습니다. 비울까요?",
              )
            )
              change({ type: "clear" }, () => setPage(0));
          }}
        >
          상세 내역 비우기
        </button>
      )}
    </section>
  );
}
