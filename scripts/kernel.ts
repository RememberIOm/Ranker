import { readFileSync, writeFileSync } from "node:fs";
import { main } from "assemblyscript/asc";
import binaryen from "assemblyscript/binaryen";

// Worker에 함께 묶어 오프라인에서도 추가 요청 없이 같은 커널을 사용한다.
const target = ".generated/factor";
const { error } = await main(
  [
    "assembly/index.ts",
    "-Ospeed",
    "--runtime",
    "minimal",
    "--enable",
    "simd",
    "--bindings",
    "raw",
    "--outFile",
    `${target}.wasm`,
  ],
  { stderr: process.stderr },
);
if (error) throw error;
const wasm = binaryen.readBinary(readFileSync(`${target}.wasm`));
const { SIMD128, BulkMemoryOpt, MutableGlobals, NontrappingFPToInt, SignExt } = binaryen.Features;
wasm.setFeatures(SIMD128 | BulkMemoryOpt | MutableGlobals | NontrappingFPToInt | SignExt);
// 배열 경계 검사를 유지하면서 짧은 접근 함수를 반복문 안으로 인라인한다.
binaryen.setAlwaysInlineMaxSize(64);
binaryen.setOptimizeLevel(3);
wasm.runPasses(["inlining-optimizing"]);
wasm.optimize();
if (!wasm.validate()) throw Error("WebAssembly 검증 실패");
const output = wasm.emitBinary();
writeFileSync(`${target}.wasm`, output);
const encoded = Buffer.from(output).toString("base64");
wasm.dispose();
writeFileSync(".generated/wasm.ts", `export const binary = "${encoded}";\n`);
