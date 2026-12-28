import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { transformWithOxc } from "vite";

// 빌드 결과의 모든 진입점과 Worker를 같은 버전으로 교체한다.
const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name !== "sw.js")
  .map((entry) => `${entry.parentPath.replace(/^dist/, "")}/${entry.name}`)
  .sort();
const hash = createHash("sha256");
for (const file of files) hash.update(file).update(readFileSync(`dist${file}`));
const entry = "scripts/sw.ts";
const { code: script } = await transformWithOxc(readFileSync(entry, "utf8"), entry);
hash.update(script);
writeFileSync(
  "dist/sw.js",
  `const version="ranker-${hash.digest("hex")}";\nconst files=${JSON.stringify(files)};\n${script}`,
);
