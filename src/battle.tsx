import { useState } from "preact/hooks";
import { type Controls, describeVote, score } from "./ui.tsx";

type Choice = { best?: number; worst?: number; tie?: boolean; skip?: boolean };
function partition(ids: number[], { best, worst, tie, skip }: Choice) {
  if (skip) return null;
  if (!tie && !best && !worst) return undefined;
  if (ids.length === 3 && !tie && (!best || !worst)) return undefined;
  const rest = ids.filter((i) => i !== best && i !== worst);
  return [...(best ? [[best]] : []), ...(rest.length ? [rest] : []), ...(worst ? [[worst]] : [])];
}

export function Battle({ state, change, play }: Controls) {
  const {
    board: b,
    result: { match: ids, estimates },
  } = state;
  const [choices, setChoices] = useState<Choice[]>([]);
  const [previous, setPrevious] = useState<typeof state>();
  const answers = b.criteria.map((_, i) => partition(ids, choices[i] ?? {}));
  function select(i: number, c: Choice) {
    const next = choices.slice();
    next[i] = c;
    setChoices(next);
  }
  if (previous && state.last) {
    const vote = state.last;
    return (
      <section class="result">
        <small class="eyebrow">저장 완료</small>
        <h2>대결 결과</h2>
        {vote.answers.map((a, j) => (
          <div key={a.id} class="response">
            <h3>{describeVote(vote, j)}</h3>
            {a.groups &&
              vote.items.map((item) => {
                const mu = estimates[j].means.get(item.id)!;
                const diff = (mu - previous.result.estimates[j].means.get(item.id)!) * b.scale;
                return (
                  <div key={item.id} class="line">
                    <span>{item.name}</span>
                    <strong>
                      {score(b, mu)}{" "}
                      <small>
                        {diff > 0 ? "+" : ""}
                        {diff.toFixed(1)}
                      </small>
                    </strong>
                  </div>
                );
              })}
          </div>
        ))}
        <div class="line">
          <button type="button" onClick={() => change({ type: "undo" }, () => setPrevious(undefined))}>
            투표 취소
          </button>
          <button type="button" class="primary" onClick={() => setPrevious(undefined)}>
            다음 대결 →
          </button>
        </div>
      </section>
    );
  }
  if (!ids.length) return <section>관리에서 항목을 {b.size}개 이상 추가해 주세요.</section>;
  const three = ids.length === 3;
  const names = ids.map((id) => b.items.find((i) => i.id === id)!.name);
  const letter = (i: number) => String.fromCharCode(65 + i);
  const quick = (choice: Choice) => setChoices(b.criteria.map(() => choice));
  return (
    <div class="battle">
      <div class="line">
        <h2>{three ? "순위를 정해 주세요" : "어느 쪽이 더 좋나요?"}</h2>
        <button
          type="button"
          onClick={() => {
            setChoices([]);
            play();
          }}
        >
          다시 뽑기
        </button>
      </div>
      <div class="cards">
        {names.map((name, i) => (
          <div key={ids[i]} class="card">
            <b>{letter(i)}</b>
            <strong>{name}</strong>
          </div>
        ))}
      </div>
      {three && (
        <p>최고와 최하를 고르세요. 두 항목이 동률이면 한쪽만 고른 뒤 ‘나머지 동률’을 누르세요.</p>
      )}
      {b.criteria.length > 1 && (
        <div class="actions wrap">
          {ids.map((id, i) => (
            <button key={id} type="button" onClick={() => quick({ best: id })}>
              모두 {letter(i)}
              {three ? " 최고" : ""}
            </button>
          ))}
          <button type="button" onClick={() => quick({ tie: true })}>
            모두 동률
          </button>
          <button type="button" onClick={() => quick({ skip: true })}>
            모두 건너뛰기
          </button>
        </div>
      )}
      {b.criteria.map(({ id, label }, j) => {
        const c = choices[j] ?? {};
        const estimate = estimates[j];
        return (
          <section key={id} class="choice">
            <div class="line">
              <h3>{label}</h3>
              <small>
                {answers[j] === undefined ? "선택 전" : answers[j] === null ? "건너뜀" : "✓ 선택 완료"}
              </small>
            </div>
            {!b.blind && (
              <small>
                {ids.map((id, i) => `${letter(i)} ${score(b, estimate.means.get(id)!)}`).join("  ·  ")}
                {estimate.prediction &&
                  " / 예상 승·무·패 " +
                    estimate.prediction.map((p) => `${(100 * p).toFixed(1)}%`).join(" · ")}
              </small>
            )}
            {(["best", "worst"] as const).map((role) =>
              role === "worst" && !three ? null : (
                <div key={role} class="buttons">
                  {ids.map((id, i) => {
                    const other = role === "best" ? "worst" : "best";
                    return (
                      <button
                        type="button"
                        key={id}
                        aria-pressed={c[role] === id}
                        onClick={() =>
                          select(j, {
                            [role]: c[role] === id ? undefined : id,
                            [other]: c[other] === id ? undefined : c[other],
                          })
                        }
                      >
                        {letter(i)} {role === "worst" ? "최하" : three ? "최고" : "승"}
                      </button>
                    );
                  })}
                </div>
              ),
            )}
            <div class="buttons">
              {three && (
                <button
                  type="button"
                  disabled={!!c.best === !!c.worst}
                  aria-pressed={!!c.tie && !!(c.best || c.worst)}
                  onClick={() => select(j, { ...c, tie: !c.tie })}
                >
                  나머지 동률
                </button>
              )}
              <button
                type="button"
                aria-pressed={!!c.tie && !c.best && !c.worst}
                onClick={() => select(j, { tie: true })}
              >
                {three ? "전체 동률" : "무승부"}
              </button>
              <button type="button" aria-pressed={!!c.skip} onClick={() => select(j, { skip: true })}>
                건너뛰기
              </button>
            </div>
          </section>
        );
      })}
      <button
        type="button"
        class="primary submit"
        disabled={answers.includes(undefined)}
        onClick={() => {
          if (answers.includes(undefined)) return;
          change({ type: "vote", ids, answers: answers as (number[][] | null)[] }, () => {
            setPrevious(state);
            setChoices([]);
            window.scrollTo(0, 0);
          });
        }}
      >
        투표 저장 · {answers.filter((a) => a !== undefined).length} / {b.criteria.length}
      </button>
    </div>
  );
}
