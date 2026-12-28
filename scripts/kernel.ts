import { readFileSync, writeFileSync } from "node:fs";
import { main } from "assemblyscript/asc";

// Worker에 함께 묶어 오프라인에서도 추가 요청 없이 같은 커널을 사용한다.
const target = ".generated/factor";
const { error } = await main([
  "assembly/factor.ts",
  "--optimize",
  "--runtime",
  "minimal",
  "--enable",
  "simd",
  "--bindings",
  "raw",
  "--outFile",
  `${target}.wasm`,
]);
if (error) throw error;
const encoded = readFileSync(`${target}.wasm`).toString("base64");
writeFileSync(".generated/wasm.ts", `export const binary = "${encoded}";\n`);
