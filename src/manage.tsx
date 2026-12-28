import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { colors, type Item, limits, type Settings } from "./domain.ts";
import { Icon } from "./icon.tsx";
import { pageSize } from "./protocol.ts";
import { type Controls, Download, Pages, Upload } from "./ui.tsx";

const sections = [
  ["항목", "list"],
  ["평가 기준", "adjustments"],
  ["설정", "bolt"],
  ["데이터", "database"],
] as const;

export function Manage(props: Controls) {
  const { board } = props.state;
  const [section, setSection] = useState("항목");
  return (
    <div class="animate-fade-in">
      <header class="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 class="page-title">
          <Icon name="cog" cls="size-7 text-violet-600 dark:text-violet-400" />
          관리
        </h1>
        <span class="rounded-full border border-zinc-200 bg-white px-3.5 py-1.5 text-xs font-bold text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          항목 {board.items.length}개 · 기준 {board.criteria.length}개
        </span>
      </header>
      <nav aria-label="관리 메뉴" class="card mb-6 flex gap-1 p-1.5 shadow-none">
        {sections.map(([label, icon]) => (
          <button
            type="button"
            key={label}
            onClick={() => setSection(label)}
            aria-current={section === label ? "page" : undefined}
            class="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl px-1 text-sm font-bold whitespace-nowrap transition text-zinc-500 hover:bg-zinc-100 aria-[current]:bg-violet-600 aria-[current]:text-white aria-[current]:shadow-sm dark:text-zinc-400 dark:hover:bg-zinc-800 sm:px-3"
          >
            <Icon name={icon} cls="size-4 max-[390px]:hidden" />
            {label}
          </button>
        ))}
      </nav>
      {section === "항목" && <Items {...props} />}
      {section === "평가 기준" && <Criteria {...props} />}
      {section === "설정" && <Preferences {...props} />}
      {section === "데이터" && (
        <div class="grid gap-5 md:grid-cols-2">
          <section class="card animate-slide-up border-emerald-200 p-5 sm:p-6 dark:border-emerald-500/30">
            <h2 class="flex items-center gap-2 font-display text-base font-bold text-emerald-700 dark:text-emerald-400">
              <Icon name="download" />
              백업 받기
            </h2>
            <p class="mt-2 muted">항목, 평가 기준, 설정, 투표 내역을 JSON 파일로 받습니다.</p>
            <Download {...props} />
          </section>
          <section class="card animate-slide-up border-amber-200 p-5 sm:p-6 dark:border-amber-500/30 [animation-delay:60ms]">
            <h2 class="flex items-center gap-2 font-display text-base font-bold text-amber-700 dark:text-amber-400">
              <Icon name="upload" />
              백업 불러오기
            </h2>
            <p class="mt-2 muted">파일을 확인한 뒤 새 랭킹으로 불러옵니다.</p>
            <Upload restore={props.restore} />
          </section>
        </div>
      )}
    </div>
  );
}

type ItemControls = { item: Item; controls: Controls; edit: (editing: boolean) => void };
export function ItemEdit({ item, controls, edit }: ItemControls) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.select();
  }, []);

  return (
    <form
      class="flex min-h-11 items-center gap-2"
      onKeyDown={(e) => {
        if (e.key === "Escape") edit(false);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name"));
        controls.change({ type: "item", id: item.id, name }, () => edit(false));
      }}
    >
      <input
        type="text"
        name="name"
        ref={input}
        defaultValue={item.name}
        maxLength={limits.name}
        required
        autoComplete="off"
        aria-label="새 이름"
        class="field-input min-h-10 flex-1 px-3 text-sm"
      />
      <button type="submit" class="btn-primary min-h-10 px-3 text-xs">
        저장
      </button>
      <button type="button" class="btn-ghost min-h-10 px-3 text-xs" onClick={() => edit(false)}>
        취소
      </button>
    </form>
  );
}
export function ItemActions({ item, controls, edit, menu = false }: ItemControls & { menu?: boolean }) {
  const cls = menu ? "menu-item" : "action-chip max-sm:px-1.5";
  return (
    <>
      {!!controls.state.result.match.length && (
        <button type="button" class={cls} onClick={() => controls.play(item.id)}>
          <Icon name="target" cls="size-4" />
          집중 평가
        </button>
      )}
      <button type="button" class={cls} onClick={() => edit(true)}>
        <Icon name="pencil" cls="size-4" />
        수정
      </button>
      <button
        type="button"
        class={`${cls} danger`}
        onClick={() =>
          controls.ask(`‘${item.name}’ 항목을 삭제할까요? 과거 비교는 상대의 점수에 남습니다.`, () =>
            controls.change({ type: "item", id: item.id, name: null }),
          )
        }
      >
        <Icon name="trash" cls="size-4" />
        삭제
      </button>
    </>
  );
}
function Items(props: Controls) {
  const {
    state: { board: b, result },
    change,
  } = props;
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<number>();
  const at = Math.min(page, Math.max(0, Math.ceil(b.items.length / pageSize) - 1));
  function add(form: HTMLFormElement) {
    const field = form.querySelector("input,textarea") as HTMLInputElement | HTMLTextAreaElement;
    change({ type: "add", names: field.value.split("\n") }, (next) => {
      form.reset();
      setPage(Math.floor((next.board.items.length - 1) / pageSize));
      requestAnimationFrame(() => {
        // 저장 직후 다른 입력란으로 이동했다면 그곳에서 입력을 이어 간다.
        if (document.activeElement === document.body || form.contains(document.activeElement))
          field.focus({ preventScroll: true });
      });
    });
  }
  return (
    <div class="grid gap-5 lg:grid-cols-2">
      <div class="flex flex-col gap-5">
        <section class="card animate-slide-up p-5">
          <h2 class="font-display text-base font-bold">항목 추가</h2>
          <form
            class="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add(e.currentTarget);
            }}
          >
            <input
              type="text"
              placeholder="항목 이름"
              aria-label="추가할 항목 이름"
              maxLength={limits.name}
              required
              autoComplete="off"
              class="field-input flex-1"
            />
            <button type="submit" class="btn-primary shrink-0 px-5">
              추가
            </button>
          </form>
        </section>
        <section class="card animate-slide-up p-5 [animation-delay:60ms]">
          <h2 class="font-display text-base font-bold">여러 항목 추가</h2>
          <form
            class="mt-3 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              add(e.currentTarget);
            }}
          >
            <textarea
              aria-label="줄바꿈으로 구분한 항목 이름"
              required
              rows={6}
              class="field-input min-h-32 resize-y py-2.5 leading-relaxed"
              placeholder={"한 줄에 하나씩\n항목 1\n항목 2\n항목 3"}
            />
            <button type="submit" class="btn-primary self-end px-5">
              모두 추가
            </button>
          </form>
        </section>
      </div>
      <section class="card animate-slide-up min-w-0 self-start [animation-delay:120ms]">
        <h2 class="border-b border-zinc-200 px-5 py-4 font-display text-base font-bold dark:border-zinc-800">
          항목 목록
        </h2>
        <ul id="item-list" aria-live="polite" class="divide-y divide-zinc-100 dark:divide-zinc-800/70">
          {b.items.slice(at * pageSize, (at + 1) * pageSize).map((item) => {
            const row = {
              item,
              controls: props,
              edit: (on: boolean) => setEditing(on ? item.id : undefined),
            };
            return (
              <li
                key={item.id}
                class="group px-4 py-2.5 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
              >
                {editing === item.id ? (
                  <ItemEdit {...row} />
                ) : (
                  <div class="flex min-h-11 flex-wrap items-center gap-x-3">
                    <span class="size-2 shrink-0 rounded-full bg-violet-500" />
                    <span class="min-w-0 flex-1 truncate text-sm font-semibold" title={item.name}>
                      {item.name}
                    </span>
                    {result.insufficient.has(item.id) && <span class="badge">평가 부족</span>}
                    <div class="flex shrink-0 justify-end gap-0.5 transition-opacity max-sm:w-full pointer-fine:sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                      <ItemActions {...row} />
                    </div>
                  </div>
                )}
              </li>
            );
          })}
          {!b.items.length && (
            <li class="flex flex-col items-center gap-3 py-12 muted">
              <Icon name="inbox" cls="size-10 text-zinc-400" />
              아직 항목이 없습니다.
            </li>
          )}
        </ul>
        {b.items.length > pageSize && (
          <div class="p-4 pt-0">
            <Pages page={at} count={b.items.length} set={setPage} />
          </div>
        )}
      </section>
    </div>
  );
}

function Criteria({ state: { board: b }, change, ask, notify }: Controls) {
  const [criteria, setCriteria] = useState(b.criteria);
  return (
    <section class="card animate-slide-up p-5 sm:p-6">
      <h2 class="font-display text-base font-bold">평가 기준</h2>
      <p class="mt-1 muted">
        가중치가 클수록 종합 점수에 많이 반영됩니다. 삭제한 기준의 응답은 순위 계산에서 제외됩니다.
      </p>
      <form
        class="mt-5"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const rows = criteria.map((c) => ({
            id: Math.max(0, c.id),
            label: String(data.get(`label${c.id}`)),
            weight: Number(data.get(`weight${c.id}`)),
            color: c.color ?? ("blue" as const),
          }));
          const save = () =>
            change({ type: "settings", settings: { ...b, criteria: rows } }, (s) => {
              setCriteria(s.board.criteria);
              notify("평가 기준을 저장했습니다.");
            });
          if (b.criteria.some((c) => !rows.some((x) => x.id === c.id)))
            ask("삭제한 기준의 응답은 순위 계산에서 영구 제외됩니다. 저장할까요?", save);
          else save();
        }}
      >
        <div class="flex flex-col gap-3">
          {criteria.map((c) => (
            <div
              key={c.id}
              class="flex flex-wrap gap-4 rounded-2xl border border-zinc-200 bg-zinc-50/60 p-4 items-end dark:border-zinc-800 dark:bg-zinc-950/40"
            >
              <label class="min-w-36 flex-1">
                <span class="field-label">이름</span>
                <input
                  class="field-input"
                  aria-label="기준 이름"
                  required
                  name={`label${c.id}`}
                  defaultValue={c.label}
                  maxLength={limits.label}
                  placeholder="평가 기준 이름"
                />
              </label>
              <div class="max-lg:w-full">
                <span class="field-label">색상</span>
                <div class="flex flex-wrap gap-1.5">
                  {colors.map((color) => (
                    <button
                      type="button"
                      key={color}
                      aria-label={`색상: ${color}`}
                      title={color}
                      aria-pressed={(c.color ?? "blue") === color}
                      class={`color-swatch bg-${color}-500 ${(c.color ?? "blue") === color ? "swatch-selected" : ""}`}
                      onClick={() =>
                        setCriteria(criteria.map((row) => (row === c ? { ...c, color } : row)))
                      }
                    />
                  ))}
                </div>
              </div>
              <label>
                <span class="field-label">가중치</span>
                <input
                  class="field-input w-28"
                  type="number"
                  required
                  name={`weight${c.id}`}
                  defaultValue={c.weight}
                  step="any"
                  min="0.000001"
                  max="1000000"
                />
              </label>
              <button
                type="button"
                class="icon-btn danger"
                aria-label="기준 삭제"
                disabled={criteria.length === 1}
                onClick={() => setCriteria(criteria.filter((x) => x !== c))}
              >
                <Icon name="trash" />
              </button>
            </div>
          ))}
        </div>
        <div class="mt-5 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            class="btn-secondary"
            disabled={criteria.length >= limits.criteria}
            onClick={() =>
              setCriteria([
                ...criteria,
                {
                  id: Math.min(0, ...criteria.map((c) => c.id)) - 1,
                  label: "",
                  weight: 1,
                  color: "gray",
                },
              ])
            }
          >
            기준 추가
          </button>
          <button type="submit" class="btn-primary px-8">
            저장
          </button>
        </div>
      </form>
    </section>
  );
}

function Preferences({ state: { board: b }, change, notify }: Controls) {
  return (
    <section class="card animate-slide-up p-5 sm:p-6">
      <h2 class="font-display text-base font-bold">대결 설정</h2>
      <form
        class="mt-6 flex flex-col gap-8"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const settings: Settings = {
            title: String(data.get("title")),
            criteria: b.criteria,
            size: data.get("size") === "3" ? 3 : 2,
            blind: data.has("blind"),
            autoSkip: data.has("autoSkip"),
            seconds: Number(data.get("seconds")),
            sigma: Number(data.get("sigma")),
            center: Number(data.get("center")),
            scale: Number(data.get("scale")),
          };
          change({ type: "settings", settings }, () => notify("설정을 저장했습니다."));
        }}
      >
        <fieldset class="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
          <legend class="sr-only">일반 설정</legend>
          <label>
            <span class="field-label">랭킹 이름</span>
            <input
              class="field-input"
              required
              name="title"
              maxLength={limits.title}
              defaultValue={b.title}
            />
          </label>

          <div class="mt-4">
            <span class="field-label">비교 방식</span>
            <span class="field-help block">항목이 2개뿐이면 1대1로 진행합니다.</span>
            <div class="mt-2 grid gap-3 sm:grid-cols-2">
              <label class="cursor-pointer">
                <input
                  type="radio"
                  name="size"
                  value="2"
                  class="peer sr-only"
                  defaultChecked={b.size === 2}
                />
                <span class="block rounded-xl border-2 border-zinc-200 bg-zinc-50/60 px-4 py-3.5 transition peer-checked:border-violet-500 peer-checked:bg-violet-50 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-500/50 dark:border-zinc-700 dark:bg-zinc-950/40 dark:peer-checked:border-violet-400 dark:peer-checked:bg-violet-500/10">
                  <span class="block font-display text-sm font-bold">1대1</span>
                  <span class="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
                    둘 중 더 나은 쪽
                  </span>
                </span>
              </label>
              <label class="cursor-pointer">
                <input
                  type="radio"
                  name="size"
                  value="3"
                  class="peer sr-only"
                  defaultChecked={b.size === 3}
                />
                <span class="block rounded-xl border-2 border-zinc-200 bg-zinc-50/60 px-4 py-3.5 transition peer-checked:border-violet-500 peer-checked:bg-violet-50 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-500/50 dark:border-zinc-700 dark:bg-zinc-950/40 dark:peer-checked:border-violet-400 dark:peer-checked:bg-violet-500/10">
                  <span class="block font-display text-sm font-bold">3개 비교</span>
                  <span class="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
                    셋 중 최고와 최하
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div class="mt-5">
            <label class="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                name="blind"
                defaultChecked={b.blind}
                class="mt-0.5 h-5 w-5 shrink-0 rounded accent-violet-600"
              />
              <span>
                <span class="block text-sm font-semibold">블라인드 평가</span>
                <span class="field-help mt-0.5 block">
                  투표하기 전에는 점수, 순위, 예상 확률을 숨깁니다.
                </span>
              </span>
            </label>
          </div>
          <div class="mt-5">
            <label class="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                name="autoSkip"
                defaultChecked={b.autoSkip}
                class="mt-0.5 h-5 w-5 shrink-0 cursor-pointer rounded accent-violet-600"
              />
              <span>
                <span class="block text-sm font-semibold">결과 자동 넘기기</span>
                <span class="field-help mt-0.5 block">
                  결과 창을 정해진 시간 뒤에 닫고 다음 대결로 넘어갑니다.
                </span>
              </span>
            </label>
          </div>

          <div class="mt-5">
            <label class="block">
              <span class="field-label">대기 시간 (초)</span>
              <input
                type="number"
                name="seconds"
                required
                defaultValue={b.seconds ?? 3}
                step="any"
                min="0.5"
                max="60"
                inputMode="decimal"
                class="field-input max-w-48"
              />
            </label>
            <p class="field-hint">보통 2~5초</p>
          </div>
        </fieldset>

        <details class="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
          <summary class="cursor-pointer font-bold">고급 설정 · 점수 계산과 표시</summary>
          <p class="my-4 text-sm text-zinc-500">
            초기 점수 변동 폭을 바꾸면 지금까지의 투표로 점수를 다시 계산합니다. 점수 표시 설정은 보이는
            숫자만 바꿀 뿐 순위에는 영향이 없습니다.
          </p>
          <div class="flex flex-col gap-5">
            <fieldset class="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
              <legend class="px-2 font-display text-sm font-extrabold tracking-wide text-violet-600 uppercase dark:text-violet-400">
                점수 계산
              </legend>
              <p class="text-xs text-zinc-500 dark:text-zinc-400">
                투표가 적을 때 점수가 얼마나 크게 움직일지 정합니다.
              </p>
              <div class="mt-4">
                <label class="block">
                  <span class="field-label">
                    초기 점수 변동 폭{" "}
                    <span class="font-normal text-zinc-500 dark:text-zinc-400">(σ)</span>
                  </span>
                  <span class="field-help block">
                    값이 클수록 적은 투표로도 점수 차이가 크게 벌어집니다.
                  </span>
                  <input
                    type="number"
                    name="sigma"
                    required
                    defaultValue={b.sigma}
                    step="any"
                    min="0.1"
                    max="10"
                    inputMode="decimal"
                    class="field-input max-w-48"
                  />
                </label>
                <p class="field-hint">보통 1.5~3</p>
              </div>
            </fieldset>

            <fieldset class="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
              <legend class="px-2 font-display text-sm font-extrabold tracking-wide text-violet-600 uppercase dark:text-violet-400">
                점수 표시
              </legend>
              <p class="text-xs text-zinc-500 dark:text-zinc-400">
                표시 점수 = 내부 점수 × 배율 + 중심점
              </p>
              <div class="mt-4 grid gap-5 md:grid-cols-2">
                <div>
                  <label class="block">
                    <span class="field-label">중심점</span>
                    <span class="field-help block">기준이 되는 평균 점수</span>
                    <input
                      type="number"
                      name="center"
                      required
                      defaultValue={b.center}
                      step="any"
                      min="0"
                      max="100000"
                      inputMode="decimal"
                      class="field-input"
                    />
                  </label>
                  <p class="field-hint">기본값 1200</p>
                </div>
                <div>
                  <label class="block">
                    <span class="field-label">배율</span>
                    <span class="field-help block">내부 점수 1이 표시 점수로 몇 점인지</span>
                    <input
                      type="number"
                      name="scale"
                      required
                      defaultValue={b.scale}
                      step="any"
                      min="0.000001"
                      max="10000"
                      inputMode="decimal"
                      class="field-input"
                    />
                  </label>
                  <p class="field-hint">기본값 173.72 (Elo와 같은 간격)</p>
                </div>
              </div>
            </fieldset>
          </div>
        </details>
        <button type="submit" class="btn-primary self-end px-8 py-3">
          저장
        </button>
      </form>
    </section>
  );
}
