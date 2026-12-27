import type { Commands } from "./protocol.ts";

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
const pending = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (reason: Error) => void }
>();
let sequence = 0;
let failure: Error | undefined;
worker.onerror = () => {
  failure = Error("계산을 시작할 수 없습니다. 페이지를 새로고침해 주세요.");
  for (const { reject } of pending.values()) reject(failure);
  pending.clear();
};
worker.onmessage = ({ data }) => {
  const request = pending.get(data.id);
  pending.delete(data.id);
  if (data.error) request?.reject(Error(data.error));
  else request?.resolve(data.value);
};
export function call<K extends keyof Commands>(type: K, value: Commands[K][0]): Promise<Commands[K][1]> {
  return new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    const id = ++sequence;
    pending.set(id, { resolve: (result) => resolve(result as Commands[K][1]), reject });
    worker.postMessage({ type, id, value });
  });
}
