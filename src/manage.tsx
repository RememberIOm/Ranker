import { useState } from "preact/hooks";
import { limits, type Settings } from "./domain.ts";
import { pageSize } from "./protocol.ts";
import { type Controls, Pages } from "./ui.tsx";

export function Items({ state, change }: Controls) {
  const { board: b } = state;
  const [names, setNames] = useState("");
  const [page, setPage] = useState(0);
  const at = Math.min(page, Math.max(0, Math.ceil(b.items.length / pageSize) - 1));
  return (
    <section>
      <div class="line">
        <h2>
          항목 <small>{b.items.length}</small>
        </h2>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          change({ type: "add", names: names.split("\n") }, (next) => {
            setNames("");
            setPage(Math.floor((next.board.items.length - 1) / pageSize));
          });
        }}
      >
        <label>
          추가할 항목 이름
          <textarea
            rows={4}
            required
            placeholder={"한 줄에 하나씩 입력하세요.\n예) 제주도\n부산\n강릉"}
            value={names}
            onInput={(e) => setNames(e.currentTarget.value)}
          />
        </label>
        <div class="line">
          <small>같은 이름은 한 번만 추가할 수 있어요.</small>
          <button class="primary" type="submit">
            항목 추가
          </button>
        </div>
      </form>
      <div class="rows">
        {b.items.slice(at * pageSize, (at + 1) * pageSize).map((item) => (
          <div class="line" key={item.id}>
            <strong>{item.name}</strong>
            <div class="actions">
              <button
                type="button"
                onClick={() => {
                  const name = prompt("새 이름", item.name);
                  if (name !== null) change({ type: "item", id: item.id, name });
                }}
              >
                수정
              </button>
              <button
                type="button"
                class="danger"
                onClick={() => {
                  if (confirm(`‘${item.name}’ 항목을 삭제할까요? 과거 비교는 상대의 점수에 남습니다.`))
                    change({ type: "item", id: item.id, name: null });
                }}
              >
                삭제
              </button>
            </div>
          </div>
        ))}
      </div>
      <Pages page={at} count={b.items.length} set={setPage} />
    </section>
  );
}

export function Preferences({ state, change }: Controls) {
  const b = state.board;
  const [criteria, setCriteria] = useState(() => b.criteria.map((c) => ({ ...c, key: c.id })));
  const [saved, setSaved] = useState(false);
  const [next, setNext] = useState(-1);
  return (
    <section>
      <form
        onInput={() => setSaved(false)}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const settings: Settings = {
            title: String(data.get("title")),
            size: Number(data.get("size")) === 3 ? 3 : 2,
            blind: data.has("blind"),
            sigma: Number(data.get("sigma")),
            scale: Number(data.get("scale")),
            center: Number(data.get("center")),
            criteria: criteria.map((c) => ({
              id: c.id,
              label: String(data.get(`label${c.key}`)),
              weight: Number(data.get(`weight${c.key}`)),
            })),
          };
          if (
            b.criteria.some((c) => !criteria.some((x) => x.id === c.id)) &&
            !confirm("삭제한 기준의 응답은 순위 계산에서 영구 제외됩니다. 저장할까요?")
          )
            return;
          change({ type: "settings", settings }, (next) => {
            setCriteria(next.board.criteria.map((c) => ({ ...c, key: c.id })));
            setSaved(true);
          });
        }}
      >
        <h2>대결 설정</h2>
        <label>
          랭킹 이름
          <input name="title" required maxLength={limits.title} defaultValue={b.title} />
        </label>
        <div class="line">
          <label>
            비교 방식
            <select name="size" defaultValue={String(b.size)}>
              <option value="2">1대1</option>
              <option value="3">3개 비교</option>
            </select>
          </label>
          <label class="check">
            <input name="blind" type="checkbox" defaultChecked={b.blind} />
            블라인드 평가
          </label>
        </div>
        <h3>평가 기준</h3>
        <small>가중치가 클수록 종합 점수에 많이 반영됩니다.</small>
        {criteria.map((c) => (
          <div key={c.key} class="criterion">
            <label>
              기준 이름
              <input name={`label${c.key}`} required maxLength={limits.label} defaultValue={c.label} />
            </label>
            <label>
              가중치
              <input
                name={`weight${c.key}`}
                type="number"
                defaultValue={c.weight}
                required
                min="0.000001"
                max="1000000"
                step="any"
              />
            </label>
            <button
              type="button"
              disabled={criteria.length === 1}
              aria-label="기준 삭제"
              onClick={() => {
                setCriteria(criteria.filter((x) => x.key !== c.key));
                setSaved(false);
              }}
            >
              −
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={criteria.length >= limits.criteria}
          onClick={() => {
            setCriteria([...criteria, { id: 0, label: "", weight: 1, key: next }]);
            setNext(next - 1);
            setSaved(false);
          }}
        >
          ＋ 기준 추가
        </button>
        <details>
          <summary>점수 계산과 표시</summary>
          <div class="fields">
            <label>
              초기 표준편차
              <input
                type="number"
                required
                step="any"
                min=".1"
                max="10"
                name="sigma"
                defaultValue={b.sigma}
              />
            </label>
            <label>
              중심점
              <input
                type="number"
                required
                step="any"
                min="0"
                max="100000"
                name="center"
                defaultValue={b.center}
              />
            </label>
            <label>
              배율
              <input
                type="number"
                required
                step="any"
                min=".000001"
                max="10000"
                name="scale"
                defaultValue={b.scale}
              />
            </label>
          </div>
        </details>
        <div class="line">
          <small role="status">{saved ? "설정을 저장했습니다." : ""}</small>
          <button type="submit" class="primary">
            설정 저장
          </button>
        </div>
      </form>
    </section>
  );
}
