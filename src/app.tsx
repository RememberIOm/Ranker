import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Battle } from "./battle.tsx";
import { call } from "./client.ts";
import { Icon } from "./icon.tsx";
import { Home, Library, Preview } from "./library.tsx";
import { Manage } from "./manage.tsx";
import type { Commands, Snapshot } from "./protocol.ts";
import { History, Ranking } from "./report.tsx";
import type { Metadata } from "./storage.ts";
import { type Controls, Modal, type Navigation, type Tab, tabs, version } from "./ui.tsx";
import "./style.css";

let theme: string | null = null;
try {
  theme = localStorage.getItem("color-theme");
} catch {
  // 저장소를 차단한 브라우저에서도 테마와 오류 안내를 표시한다.
}
document.documentElement.classList.toggle(
  "dark",
  theme === "dark" || (!theme && matchMedia("(prefers-color-scheme: dark)").matches),
);

function Header({ go, tab }: { go: Navigation["go"]; tab: Tab }) {
  return (
    <header class="sticky [@media(max-height:32rem)]:static top-0 z-40 border-b border-zinc-200/70 bg-zinc-50/85 backdrop-blur-md dark:border-zinc-800/70 dark:bg-zinc-950/85">
      <nav
        aria-label="주요 메뉴"
        class="mx-auto flex min-h-16 w-full max-w-6xl flex-wrap items-center justify-between px-4 sm:px-6"
      >
        <button
          type="button"
          class="flex h-16 items-center gap-2 font-display text-xl font-extrabold tracking-tight text-zinc-900 dark:text-white"
          onClick={() => go("홈")}
        >
          <span class="flex size-8 items-center justify-center rounded-lg bg-linear-to-br from-violet-600 to-fuchsia-600 text-white shadow-sm">
            <Icon name="swords" cls="size-4.5" />
          </span>
          Ranker
        </button>
        <div class="order-last flex w-full items-center gap-1 pb-2 md:order-none md:w-auto md:pb-0">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              class="nav-link flex-1 justify-center whitespace-nowrap max-sm:px-1"
              aria-current={tab === t ? "page" : undefined}
              onClick={() => go(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <button
          class="icon-btn"
          type="button"
          aria-label="테마 전환"
          title="테마 전환"
          onClick={() => {
            const dark = document.documentElement.classList.toggle("dark");
            try {
              localStorage.setItem("color-theme", dark ? "dark" : "light");
            } catch {
              // 이 탭에서만 테마를 바꾼다.
            }
          }}
        >
          <Icon name="light" cls="hidden size-5 dark:block" />
          <Icon name="dark" cls="size-5 dark:hidden" />
        </button>
      </nav>
    </header>
  );
}

function App() {
  const [list, setList] = useState<Metadata[]>([]);
  const [active, setActive] = useState<string>();
  const [state, setState] = useState<Snapshot>();
  const [tab, setTab] = useState<Tab>("홈");
  const [focus, setFocus] = useState<number>();
  const [preview, setPreview] = useState<Commands["preview"][1]>();
  const [question, setQuestion] = useState<{ message: string; ok: () => void }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const lock = useRef(false);
  const run: Navigation["run"] = async (job) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장 상태를 확인해 주세요.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  function open(s: Snapshot | undefined, selected: Tab, focused?: number) {
    history.replaceState(null, "", s ? `#${s.key}` : location.pathname);
    setState(s);
    if (s) setActive(s.key);
    setFocus(focused);
    setTab(selected);
    setPreview(undefined);
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function refresh(rows: Metadata[]) {
    setList(rows);
    setActive((key) => (rows.some((m) => m.key === key) ? key : rows[0]?.key));
  }
  useEffect(() => {
    run(async () => {
      const key = location.hash.slice(1);
      if (key) {
        const s = await call("open", key);
        open(s, s.result.match.length ? "대결" : "관리");
      } else refresh(await call("list", null));
    });
  }, []);
  // 첫 조회 중에도 헤더는 활성 상태다. 조회가 끝나면 복원된 랭킹에서 마지막 선택을 연다.
  const startup = useRef<{ target?: Tab } | null>({});
  useLayoutEffect(() => {
    if (busy || !startup.current) return;
    const { target } = startup.current;
    startup.current = null;
    if (target) go(target);
  }, [busy]);
  function go(target: Tab) {
    if (startup.current) {
      startup.current.target = target;
      return;
    }
    run(async () => {
      if (preview) await call("cancel", null);
      if (target === "홈" || target === "내 랭킹" || !active) {
        refresh(await call("list", null));
        open(undefined, target === "홈" ? "홈" : "내 랭킹");
      } else open(state ?? (await call("open", active)), target);
    });
  }
  const nav: Navigation = {
    go,
    run,
    ask: (message, ok) => setQuestion({ message, ok }),
    notify: setNotice,
    restore: (file) =>
      run(async () => {
        setPreview(await call("preview", file));
        window.scrollTo({ top: 0, behavior: "instant" });
      }),
  };
  function workspace(s: Snapshot) {
    const props: Controls = {
      ...nav,
      state: s,
      recalculate: () =>
        run(async () => {
          setState(await call("recalculate", version(s)));
          setNotice("점수를 다시 계산했습니다.");
        }),
      focus,
      change: (action, after) =>
        run(async () => {
          const next = await call("change", { ...version(s), action, focus });
          setState(next);
          after?.(next);
        }),
      play: (id) =>
        run(async () => open(await call("rematch", { ...version(s), focus: id }), "대결", id)),
    };
    switch (tab) {
      case "대결":
        return <Battle {...props} />;
      case "랭킹":
        return <Ranking {...props} />;
      case "내역":
        return <History {...props} />;
      default:
        return <Manage {...props} />;
    }
  }
  useEffect(() => {
    document.title = [
      preview ? "백업 불러오기 확인" : tab === "홈" ? "" : tab,
      state?.board.title,
      "Ranker",
    ]
      .filter(Boolean)
      .join(" · ");
  }, [tab, preview, state?.board.title]);
  return (
    <>
      <button type="button" class="skip-link" onClick={() => document.getElementById("main")?.focus()}>
        본문으로 건너뛰기
      </button>
      <Header go={go} tab={tab} />
      <main
        id="main"
        tabIndex={-1}
        inert={busy}
        aria-busy={busy}
        class="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6"
      >
        {preview && (
          <Preview
            data={preview}
            state={state}
            cancel={() =>
              run(async () => {
                await call("cancel", null);
                setPreview(undefined);
              })
            }
            accept={() => run(async () => open(await call("import", null), "랭킹"))}
          />
        )}
        <div hidden={!!preview}>
          {state ? (
            workspace(state)
          ) : tab === "내 랭킹" ? (
            <Library {...nav} active={active} list={list} open={open} refresh={refresh} />
          ) : (
            <Home {...nav} active={active} open={open} />
          )}
        </div>
      </main>
      <footer class="border-t border-zinc-200/70 py-6 text-center text-xs text-zinc-500 dark:border-zinc-800/70">
        Ranker ·{" "}
        <a
          href="https://github.com/RememberIOm/Ranker"
          class="underline hover:text-zinc-700 dark:hover:text-zinc-300"
        >
          소스 코드
        </a>{" "}
        · AGPL-3.0
      </footer>
      <div class="pointer-events-none fixed top-20 right-4 z-50 max-w-[calc(100%-2rem)]">
        {error && (
          <div class="toast toast-error animate-toast-in" role="alert">
            {error}
            <button type="button" class="shrink-0 font-bold" onClick={() => setError("")}>
              닫기
            </button>
          </div>
        )}
        <div role="status">
          {busy ? (
            <span class="toast card pointer-events-none animate-fade-in [animation-delay:250ms]">
              처리 중…
            </span>
          ) : (
            notice && (
              <div class="toast toast-success animate-toast-in pointer-events-none">{notice}</div>
            )
          )}
        </div>
      </div>
      {question && (
        <Modal title="확인" cls="max-w-sm" close={() => setQuestion(undefined)}>
          <p class="text-sm leading-relaxed whitespace-pre-line">{question.message}</p>
          <div class="mt-6 flex justify-end gap-2">
            <button type="button" class="btn-secondary" onClick={() => setQuestion(undefined)}>
              취소
            </button>
            <button
              type="button"
              class="btn-primary"
              onClick={() => {
                setQuestion(undefined);
                question.ok();
              }}
            >
              확인
            </button>
          </div>
        </Modal>
      )}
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
