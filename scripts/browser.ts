import { chromium } from "@playwright/test";
import { preview } from "vite";
import { type Backup, createBoard, editBoard, makeVote, type Vote } from "../src/domain.ts";
import { random } from "../src/match.ts";

const browser = await chromium.launch();
const server = await preview({ preview: { host: "127.0.0.1", port: 8097 } });
const url = server.resolvedUrls!.local[0];
try {
  for (const [n, count] of [
    [100, 600],
    [1000, 3000],
    [10, 99994],
  ]) {
    const board = editBoard(createBoard("합성 자료"), {
      type: "add",
      names: Array.from({ length: n }, (_, i) => `항목 ${i + 1}`),
    });
    board.size = 3;
    const rng = random(42);
    const history: Vote[] = Array.from({ length: count }, () => {
      const ids = new Set<number>();
      while (ids.size < 3) ids.add(1 + Math.floor(rng() * n));
      const order = [...ids];
      return makeVote(board, order, [order.map((id) => [id])]);
    });
    const data: Backup = { format: "ranker-local-1", board, baseline: [], history };
    const buffer = Buffer.from(JSON.stringify(data));
    const page = await browser.newPage();
    page.setDefaultTimeout(90000);
    page.on("pageerror", (e) => console.error(e));
    await page.goto(url);
    await page.waitForSelector("main[aria-busy=false]");
    const start = performance.now();
    await page
      .locator("input[type=file]")
      .setInputFiles({ name: "sample.json", mimeType: "application/json", buffer });
    await page.getByRole("button", { name: "불러오기", exact: true }).click();
    await page.getByRole("button", { name: "새 랭킹으로 불러오기" }).click();
    await page.getByRole("table", { name: "순위표" }).waitFor();
    const imported = performance.now();
    await page.reload();
    await page.waitForSelector(".criteria-card");
    const restored = performance.now();
    const times: number[] = [];
    for (let j = 0; j < 6; j++) {
      await page.locator(".vote-btn").first().click();
      await page.locator(".vote-btn").last().click();
      const ms = await page.evaluate(async () => {
        const start = performance.now();
        document.querySelector<HTMLButtonElement>(".btn-primary[aria-keyshortcuts]")!.click();
        await new Promise<void>((resolve, reject) => {
          const observer = new MutationObserver(() => {
            const error = document.querySelector('[role="alert"]');
            if (error || document.querySelector("dialog[open]")) {
              observer.disconnect();
              if (error) reject(Error(error.textContent ?? "오류"));
              else resolve();
            }
          });
          observer.observe(document.body, { subtree: true, childList: true });
        });
        return performance.now() - start;
      });
      if (j) times.push(ms);
      await page.getByText("다음 대결", { exact: true }).click();
    }
    console.log({
      chromium: browser.version(),
      n,
      count,
      bytes: buffer.length,
      importMs: Math.round(imported - start),
      reloadMs: Math.round(restored - imported),
      voteMs: times.sort((a, b) => a - b)[2],
    });
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
