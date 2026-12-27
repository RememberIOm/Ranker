import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const accept = (page: Page) => page.once("dialog", (dialog) => dialog.accept());
async function setup(page: Page, names = "제주\n강릉\n부산") {
  await page.goto("/");
  await page.getByLabel("새 랭킹 이름").fill("여행지");
  await button(page, "＋ 만들기").click();
  await page.getByLabel("추가할 항목 이름").fill(names);
  await button(page, "항목 추가").click();
  await expect(page.getByLabel("추가할 항목 이름")).toHaveValue("");
}
async function backup(page: Page) {
  await button(page, "관리").click();
  const download = page.waitForEvent("download");
  await button(page, "JSON 백업 받기").click();
  return readFile(await (await download).path());
}
const errors = new Map<Page, string[]>();
test.beforeEach(({ page }) => {
  const issues: string[] = [];
  errors.set(page, issues);
  page.on("pageerror", (e) => issues.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") issues.push(m.text());
  });
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([]);
  errors.delete(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("오프라인 새로고침, 투표, 점수와 순위 범위, 취소", async ({ page, context }) => {
  await setup(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".card")).toHaveCount(2);
  expect(await context.cookies()).toEqual([]);
  const winner = await page.locator(".card strong").first().textContent();
  await button(page, "A 승").click();
  await page.locator(".submit").click();
  await expect(page.getByText("대결 결과")).toBeVisible();
  await button(page, "순위").click();
  await expect(page.locator("tbody tr").first()).toContainText(winner!);
  await button(page, "90% 순위 범위 계산").click();
  await expect(page.locator("tbody tr").first()).toContainText("위");
  await page.reload();
  await button(page, "내역").click();
  await expect(page.locator("article")).toHaveCount(1);
  accept(page);
  await button(page, "마지막 투표 취소").click();
  await expect(page.locator("article")).toHaveCount(0);
  await button(page, "순위").click();
  await expect(page.locator("tbody tr td:first-child")).toHaveText(["1", "1", "1"]);
});

test("3자 부분 동률과 건너뛰기, 내역 비우기, 보존된 백업을 독립 랭킹으로 복원", async ({ page }) => {
  await setup(page);
  await page.getByLabel("비교 방식").selectOption("3");
  await button(page, "＋ 기준 추가").click();
  await page.getByLabel("기준 이름").last().fill("맛집");
  await button(page, "설정 저장").click();
  await expect(page.getByText("설정을 저장했습니다.")).toBeVisible();
  await button(page, "대결").click();
  await button(page, "모두 A 최고").click();
  await expect(page.locator(".submit")).toBeDisabled();
  await button(page, "나머지 동률").first().click();
  await button(page, "건너뛰기").last().click();
  await page.locator(".submit").click();
  await expect(page.getByText("맛집 · 건너뜀")).toBeVisible();
  await button(page, "다음 대결 →").click();
  await button(page, "순위").click();
  const before = await page.locator("tbody").innerText();
  await button(page, "내역").click();
  accept(page);
  await button(page, "상세 내역 비우기").click();
  await expect(page.getByText("저장된 상세 내역이 없습니다.")).toBeVisible();
  const buffer = await backup(page);
  const data = JSON.parse(buffer.toString());
  expect(data.history).toHaveLength(0);
  expect(data.baseline[0].rows[0].groups[1]).toHaveLength(2);
  expect(data.baseline[1].skipped).toBe(1);
  await button(page, "← 내 랭킹").click();
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false");
  accept(page);
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "data.json", mimeType: "application/json", buffer });
  await expect(page.locator("tbody")).toBeVisible();
  expect(await page.locator("tbody").innerText()).toBe(before);
  await button(page, "← 내 랭킹").click();
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".entry")).toHaveCount(2);
});

test("두 탭에서 동일 대진 투표 시 한 번만 저장하고 다른 브라우저에는 노출하지 않음", async ({
  page,
  context,
  browser,
}) => {
  await setup(page);
  await button(page, "대결").click();
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.locator(".cards")).toHaveText(await page.locator(".cards").innerText(), {
    useInnerText: true,
  });
  await button(page, "A 승").click();
  await button(other, "B 승").click();
  await Promise.all([page.locator(".submit").click(), other.locator(".submit").click()]);
  await Promise.all([page, other].map((p) => expect(p.locator("[role=alert],.result")).toBeVisible()));
  expect((await page.locator(".result").count()) + (await other.locator(".result").count())).toBe(1);
  await page.reload();
  await button(page, "내역").click();
  await expect(page.locator("article")).toHaveCount(1);
  await other.reload();
  await button(other, "관리").click();
  accept(page);
  await button(page, "마지막 투표 취소").click();
  await expect(page.locator("article")).toHaveCount(0);
  await button(other, "JSON 백업 받기").click();
  await expect(other.getByRole("alert")).toContainText("새로고침");
  const separate = await browser.newPage();
  await separate.goto(page.url());
  await expect(separate.getByRole("alert")).toContainText("랭킹이 없거나");
  await separate.close();
});

test("중복 입력을 거부하고 재시도, 페이지 이동과 검색, 삭제", async ({ page }) => {
  await setup(page, Array.from({ length: 51 }, (_, i) => `후보 ${i}`).join("\n"));
  const names = page.getByLabel("추가할 항목 이름");
  await names.fill("후보 1");
  await button(page, "항목 추가").click();
  await expect(page.getByRole("alert")).toContainText("중복");
  await names.fill("후보 <b>52</b>");
  await button(page, "항목 추가").click();
  await expect(names).toHaveValue("");
  await button(page, "순위").click();
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await button(page, "다음").click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.getByLabel("항목 검색").fill("<b>");
  await expect(page.locator("tbody tr")).toHaveText(/후보 <b>52/);
  await button(page, "관리").click();
  accept(page);
  await button(page, "랭킹 삭제").click();
  await expect(page.getByText("새 랭킹 이름")).toBeVisible();
  await expect(page.locator(".entry")).toHaveCount(0);
});

test("서버에 쓰지 않고 가중치와 예측을 저장하고, 잘못된 백업은 거부", async ({ page, context }) => {
  const requests: string[] = [];
  context.on("request", (r) => {
    const url = new URL(r.url());
    if (url.protocol === "blob:") return;
    if (
      r.method() !== "GET" ||
      url.search ||
      !/^\/(?:index\.html|assets\/[\w.-]+|fonts\/[\w.-]+|mark\.svg|sw\.js)?$/.test(url.pathname)
    )
      requests.push(r.url());
  });
  await setup(page, "Alpha\nBeta");
  await page.getByLabel("블라인드 평가").uncheck();
  await button(page, "＋ 기준 추가").click();
  await page.getByLabel("기준 이름").last().fill("거리");
  await page.getByLabel("가중치").last().fill("4");
  await button(page, "설정 저장").click();
  await expect(page.getByText("설정을 저장했습니다.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/예상 승·무·패/)).toHaveCount(2);
  const names = await page.locator(".card strong").allTextContents();
  await button(page, "A 승").first().click();
  await button(page, "B 승").last().click();
  await page.locator(".submit").click();
  await expect(page.getByText("대결 결과")).toBeVisible();
  await button(page, "순위").click();
  await expect(page.locator("tbody tr").first()).toContainText(names[1]);
  await page.getByLabel("정렬 기준").selectOption({ label: "선호도" });
  await expect(page.locator("tbody tr").first()).toContainText(names[0]);
  const data = JSON.parse((await backup(page)).toString());
  data.history[0].answers[0].groups = [[1], [1]];
  await button(page, "← 내 랭킹").click();
  await expect(page.locator(".entry")).toHaveCount(1);
  await page.locator("input[type=file]").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await expect(page.getByRole("alert")).toContainText("백업");
  await expect(page.locator(".entry")).toHaveCount(1);
  expect(requests).toEqual([]);
});

test("대진 재추첨, 이름 변경 뒤 내역과 동률 유지, 기준 삭제 후 재개", async ({ page }) => {
  await setup(page);
  await button(page, "대결").click();
  const original = await page.locator(".card strong").allTextContents();
  await button(page, "다시 뽑기").click();
  await expect
    .poll(async () => (await page.locator(".card strong").allTextContents()).sort())
    .not.toEqual(original.sort());
  const names = await page.locator(".card strong").allTextContents();
  await button(page, "무승부").click();
  await page.locator(".submit").click();
  await expect(page.getByText("대결 결과")).toBeVisible();
  await button(page, "관리").click();
  page.once("dialog", (d) => d.accept("새 이름"));
  await page.locator(".rows .line").filter({ hasText: names[0] }).getByText("수정").click();
  await expect(page.locator(".rows")).toContainText("새 이름");
  await button(page, "＋ 기준 추가").click();
  await page.getByLabel("기준 이름").last().fill("경치");
  await button(page, "기준 삭제").first().click();
  accept(page);
  await button(page, "설정 저장").click();
  await expect(page.getByText("설정을 저장했습니다.")).toBeVisible();
  await page.reload();
  await expect(page.locator(".choice")).toContainText("경치");
  await button(page, "내역").click();
  await expect(page.locator("article")).toContainText("선호도");
  await expect(page.locator("article")).toContainText(names[0]);
  await button(page, "순위").click();
  await expect(page.locator("tbody td:last-child")).toHaveText(["0", "0", "0"]);
});

test("상세 내역 페이지 경계에서 취소와 재투표 후에도 백업이 일치한다", async ({ page }) => {
  await setup(page, "사과\n포도");
  await button(page, "대결").click();
  await button(page, "무승부").click();
  await page.locator(".submit").click();
  await expect(page.getByText("대결 결과")).toBeVisible();
  const data = JSON.parse((await backup(page)).toString());
  const [vote] = data.history;
  data.history = Array.from({ length: 51 }, (_, i) => ({ ...vote, time: i }));
  await button(page, "← 내 랭킹").click();
  await expect(page.locator(".entry")).toHaveCount(1);
  accept(page);
  await page.locator("input[type=file]").setInputFiles({
    name: "sample.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await expect(page.locator("tbody")).toBeVisible();
  await button(page, "내역").click();
  await expect(page.locator("article")).toHaveCount(50);
  await button(page, "다음").click();
  await expect(page.locator("article")).toHaveCount(1);
  for (const count of [50, 49]) {
    accept(page);
    await button(page, "마지막 투표 취소").click();
    await expect(page.getByRole("heading", { name: `투표 내역 ${count}` })).toBeVisible();
  }
  await page.reload();
  await button(page, "A 승").click();
  await page.locator(".submit").click();
  await expect(page.getByText("대결 결과")).toBeVisible();
  await page.reload();
  await expect(page.locator(".card")).toHaveCount(2);
  const restored = JSON.parse((await backup(page)).toString());
  expect(restored.history).toHaveLength(50);
  expect(restored.history.slice(0, 49)).toEqual(data.history.slice(0, 49));
  expect(restored.history[49].answers[0].groups).toHaveLength(2);
});
