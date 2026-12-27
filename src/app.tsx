import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Battle } from "./battle.tsx";
import { call } from "./client.ts";
import { limits } from "./domain.ts";
import { Items, Preferences } from "./manage.tsx";
import type { Snapshot } from "./protocol.ts";
import { History, Ranking } from "./report.tsx";
import type { Metadata } from "./storage.ts";
import { type Controls, version } from "./ui.tsx";
import "./style.css";

const tabs = ["대결", "순위", "내역", "관리"] as const;
type Tab = (typeof tabs)[number];
type Run = Controls["run"];

function Library({
  list,
  run,
  open,
}: {
  list: Metadata[];
  run: Run;
  open: (s: Snapshot, tab: Tab) => void;
}) {
  return (
    <>
      <div class="hero">
        <div>
          <small class="eyebrow">MY RANKINGS</small>
          <h1>내 랭킹</h1>
          <p>둘씩 또는 셋씩 비교해 나만의 순위를 만들어 보세요.</p>
        </div>
        <div class="podium" aria-hidden="true">
          <span>2</span>
          <span>1</span>
          <span>3</span>
        </div>
      </div>
      <section class="create">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const title = String(new FormData(e.currentTarget).get("title"));
            run(async () => open(await call("create", title), "관리"));
          }}
        >
          <label>
            새 랭킹 이름
            <input
              name="title"
              placeholder="예) 다시 가고 싶은 여행지"
              required
              maxLength={limits.title}
            />
          </label>
          <button type="submit" class="primary">
            ＋ 만들기
          </button>
        </form>
        <label class="upload">
          JSON 백업 불러오기
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file)
                run(async () => {
                  const p = await call("preview", file);
                  if (
                    confirm(
                      `‘${p.title}’ · 항목 ${p.items}개 · 상세 내역 ${p.votes}건\n새 랭킹으로 불러올까요?`,
                    )
                  )
                    open(await call("import", null), "순위");
                  else await call("cancel", null);
                });
            }}
          />
        </label>
      </section>
      {list.length > 0 && (
        <div class="library">
          <h2>
            저장한 랭킹 <small>{list.length}</small>
          </h2>
          {list.map((meta) => (
            <button
              class="entry line"
              type="button"
              key={meta.key}
              onClick={() =>
                run(async () => {
                  const next = await call("open", meta.key);
                  open(next, next.result.match.length ? "순위" : "관리");
                })
              }
            >
              <span>
                <strong>{meta.title}</strong>
                <small>
                  {new Date(meta.updated).toLocaleString("ko-KR")} 수정 · 상세 내역 {meta.count}건
                </small>
              </span>
              <span>열기 ↗</span>
            </button>
          ))}
        </div>
      )}
      <p class="note">
        이 브라우저에만 저장됩니다. 사이트 데이터를 지우거나 기기를 바꾸기 전에 관리에서 JSON 백업을 받아
        두세요.
      </p>
    </>
  );
}

function App() {
  const [list, setList] = useState<Metadata[]>([]);
  const [state, setState] = useState<Snapshot>();
  const [tab, setTab] = useState<Tab>("관리");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run: Run = async (job) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장 상태를 확인해 주세요.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  function open(s: Snapshot, selected: Tab) {
    history.replaceState(null, "", `#${s.key}`);
    setState(s);
    setTab(selected);
    window.scrollTo(0, 0);
  }
  async function library() {
    history.replaceState(null, "", location.pathname);
    setList(await call("list", null));
    setState(undefined);
  }
  // 주소에는 탭에서 연 랭킹만 남긴다. 해시 조각은 HTTP 요청에 포함되지 않는다.
  useEffect(() => {
    run(async () => {
      const key = location.hash.slice(1);
      if (key) {
        const s = await call("open", key);
        open(s, s.result.match.length ? "대결" : "관리");
      } else await library();
    });
  }, []);
  function workspace(s: Snapshot) {
    const props: Controls = {
      state: s,
      run,
      change: (action, after) =>
        run(async () => {
          const next = await call("change", { ...version(s), action });
          setState(next);
          after?.(next);
        }),
      play: (focus) => run(async () => open(await call("rematch", { ...version(s), focus }), "대결")),
    };
    return (
      <>
        <div class="heading">
          <button type="button" class="link" onClick={() => run(library)}>
            ← 내 랭킹
          </button>
          <h1>{s.board.title}</h1>
          <small>
            항목 {s.board.items.length}개 · 기준 {s.board.criteria.length}개 ·{" "}
            {s.board.size === 2 ? "1대1" : "3개 비교"}
          </small>
        </div>
        <nav>
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              aria-current={t === tab ? "page" : undefined}
              onClick={() => {
                setTab(t);
                setError("");
              }}
            >
              {t}
            </button>
          ))}
        </nav>
        {tab === "관리" && (
          <>
            <Items {...props} />
            <Preferences {...props} />
            <section>
              <h2>데이터</h2>
              <p>JSON 파일에는 이름과 투표 내역이 포함됩니다. 안전한 곳에 보관하세요.</p>
              <div class="line">
                <button
                  type="button"
                  onClick={() =>
                    run(async () => {
                      const file = await call("export", version(s));
                      const link = document.createElement("a");
                      link.href = URL.createObjectURL(file);
                      link.download = `${s.board.title}.json`;
                      link.click();
                      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
                    })
                  }
                >
                  JSON 백업 받기
                </button>
                <button
                  type="button"
                  class="danger"
                  onClick={() => {
                    if (
                      confirm(
                        `‘${s.board.title}’의 모든 항목과 투표를 이 브라우저에서 삭제할까요? 되돌릴 수 없습니다.`,
                      )
                    )
                      run(async () => {
                        await call("delete", version(s));
                        await library();
                      });
                  }}
                >
                  랭킹 삭제
                </button>
              </div>
            </section>
          </>
        )}
        {tab === "대결" && <Battle {...props} />}
        {tab === "순위" && <Ranking {...props} />}
        {tab === "내역" && <History {...props} />}
      </>
    );
  }
  return (
    <>
      <header>
        <div class="line">
          <button class="brand" type="button" onClick={() => run(library)} disabled={busy}>
            <img src="/mark.svg" width="34" height="34" alt="" />
            Ranker
          </button>
          <small class="local" role="status">
            {busy ? "처리 중…" : "이 브라우저에 저장"}
          </small>
        </div>
      </header>
      {error && (
        <div class="alert" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError("")}>
            닫기
          </button>
        </div>
      )}
      <main inert={busy} aria-busy={busy}>
        {state ? workspace(state) : <Library list={list} open={open} run={run} />}
      </main>
    </>
  );
}
render(<App />, document.getElementById("app")!);
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {
    const p = document.createElement("p");
    p.textContent = "오프라인 실행을 준비하지 못했습니다. 다시 열 때 연결이 필요합니다.";
    document.body.append(p);
  });
}
