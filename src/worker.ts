import type { Request } from "./protocol.ts";

// WebAssembly를 컴파일하는 동안에도 첫 요청을 놓치지 않도록 즉시 수신한다.
const session = import("./session.ts");
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    try {
      const { run } = await session;
      self.postMessage({ id: data.id, value: await run(data) });
    } catch (error) {
      self.postMessage({
        id: data.id,
        error: error instanceof Error ? error.message : "브라우저 저장소를 확인해 주세요.",
      });
    }
  });
};
