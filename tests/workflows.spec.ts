import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const submit = (page: Page) => button(page, "투표 저장");
const card = (page: Page, index: number) => page.locator(".criteria-card").nth(index);
async function confirmAction(page: Page, name: string) {
  await button(page, name).click();
  await page.getByRole("dialog", { name: "확인" }).getByRole("button", { name: "확인" }).click();
}
async function saveCriteria(page: Page) {
  await button(page, "저장").click();
  await expect(page.getByText("평가 기준을 저장했습니다.")).toBeVisible();
}
async function saveSettings(page: Page) {
  await button(page, "저장").click();
  await expect(page.getByText("설정을 저장했습니다.")).toBeVisible();
}
async function setup(page: Page, names = "제주\n강릉\n부산") {
  await page.goto("/");
  await button(page, "내 랭킹").click();
  await page.getByLabel("새 랭킹 이름").fill("여행지");
  await button(page, "만들기").click();
  await page.getByLabel("줄바꿈으로 구분한 항목 이름").fill(names);
  await button(page, "모두 추가").click();
  await expect(page.getByLabel("줄바꿈으로 구분한 항목 이름")).toHaveValue("");
}
async function backup(page: Page) {
  await button(page, "관리").click();
  await button(page, "데이터").click();
  const download = page.waitForEvent("download");
  await button(page, "파일 받기").click();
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
  await button(page, "모두 A").click();
  await submit(page).click();
  await expect(page.getByRole("dialog", { name: "대결 결과" })).toBeVisible();
  await button(page, "다음 대결").click();
  await button(page, "랭킹").click();
  await expect(page.locator("tbody tr").first()).toContainText(winner!);
  await button(page, "90% 순위 범위 계산").click();
  await expect(page.locator("tbody tr").first()).toContainText("위");
  await page.reload();
  await button(page, "내역").click();
  await expect(page.locator("article")).toHaveCount(1);
  await confirmAction(page, "마지막 투표 취소");
  await expect(page.locator("article")).toHaveCount(0);
  await button(page, "랭킹").click();
  await expect(page.locator("tbody tr td:first-child")).toHaveText(["1", "1", "1"]);
});

test("3자 부분 동률과 건너뛰기, 내역 비우기, 보존된 백업을 독립 랭킹으로 복원", async ({ page }) => {
  await setup(page);
  await button(page, "설정").click();
  await page.getByText("3개 비교", { exact: true }).click();
  await expect(page.getByLabel("3개 비교")).toBeChecked();
  await saveSettings(page);
  await button(page, "평가 기준").click();
  await button(page, "기준 추가").click();
  await page.getByLabel("기준 이름").last().fill("맛집");
  await saveCriteria(page);
  await button(page, "대결").click();
  await button(page, "모두 A 최고").click();
  await expect(submit(page)).toBeDisabled();
  await button(page, "나머지 동률").first().click();
  await button(page, "건너뛰기").last().click();
  await submit(page).click();
  await expect(page.getByText("맛집 · 건너뜀")).toBeVisible();
  await button(page, "다음 대결").click();
  await button(page, "랭킹").click();
  const before = await page.locator("tbody").innerText();
  await button(page, "내역").click();
  await page.locator("summary").filter({ hasText: "내역 비우기" }).click();
  await confirmAction(page, "내역 비우기");
  await expect(page.getByText("아직 투표 내역이 없습니다.")).toBeVisible();
  const buffer = await backup(page);
  const data = JSON.parse(buffer.toString());
  expect(data.history).toHaveLength(0);
  expect(data.baseline[0].rows[0].groups[1]).toHaveLength(2);
  expect(data.baseline[1].skipped).toBe(1);
  await button(page, "내 랭킹").click();
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false");
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "data.json", mimeType: "application/json", buffer });
  await button(page, "파일 불러오기").click();
  await button(page, "새 랭킹으로 불러오기").click();
  await expect(page.getByRole("table", { name: "순위표" })).toBeVisible();
  expect(await page.locator("tbody").innerText()).toBe(before);
  await button(page, "내 랭킹").click();
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("main li")).toHaveCount(2);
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
  await expect(other.locator(".card strong")).toHaveText(
    await page.locator(".card strong").allTextContents(),
  );
  await button(page, "모두 A").click();
  await button(other, "모두 B").click();
  await Promise.all([submit(page).click(), submit(other).click()]);
  await Promise.all([page, other].map((p) => expect(p.locator("[role=alert],dialog")).toBeVisible()));
  expect((await page.locator("dialog").count()) + (await other.locator("dialog").count())).toBe(1);
  await page.reload();
  await button(page, "내역").click();
  await expect(page.locator("article")).toHaveCount(1);
  await other.reload();
  await button(other, "관리").click();
  await confirmAction(page, "마지막 투표 취소");
  await expect(page.locator("article")).toHaveCount(0);
  await button(other, "데이터").click();
  await button(other, "파일 받기").click();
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
  await button(page, "추가").click();
  await expect(page.getByRole("alert")).toContainText("중복");
  await names.fill("후보 <b>52</b>");
  await button(page, "추가").click();
  await expect(names).toHaveValue("");
  await button(page, "랭킹").click();
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await button(page, "다음").click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.getByLabel("항목 검색").fill("<b>");
  await expect(page.locator("tbody tr")).toHaveText(/후보 <b>52/);
  await button(page, "내 랭킹").click();
  await confirmAction(page, "삭제");
  await expect(page.getByText("아직 랭킹이 없습니다.")).toBeVisible();
  await expect(button(page, "열기")).toHaveCount(0);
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
  await button(page, "설정").click();
  await page.getByLabel("블라인드 평가").uncheck();
  await saveSettings(page);
  await button(page, "평가 기준").click();
  await button(page, "기준 추가").click();
  await page.getByLabel("기준 이름").last().fill("거리");
  await page.getByLabel("가중치").last().fill("4");
  await saveCriteria(page);
  await page.reload();
  await expect(page.getByRole("img", { name: /예상 승·무·패/ })).toHaveCount(2);
  const names = await page.locator(".card strong").allTextContents();
  await card(page, 0).locator(".vote-btn").first().click();
  await card(page, 1).locator(".vote-btn").last().click();
  await submit(page).click();
  await expect(page.getByRole("dialog", { name: "대결 결과" })).toBeVisible();
  await button(page, "다음 대결").click();
  await button(page, "랭킹").click();
  await expect(page.locator("tbody tr").first()).toContainText(names[1]);
  await page.getByRole("navigation", { name: "랭킹 정렬" }).getByText("선호도").click();
  await expect(page.locator("tbody tr").first()).toContainText(names[0]);
  const data = JSON.parse((await backup(page)).toString());
  data.history[0].answers[0].groups = [[1], [1]];
  await button(page, "내 랭킹").click();
  await expect(page.locator("main li")).toHaveCount(1);
  await page.locator("input[type=file]").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await button(page, "파일 불러오기").click();
  await expect(page.getByRole("alert")).toContainText("백업");
  await expect(page.locator("main li")).toHaveCount(1);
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
  await button(page, "선호도: 무승부 선택").click();
  await submit(page).click();
  await expect(page.getByRole("dialog", { name: "대결 결과" })).toBeVisible();
  await button(page, "다음 대결").click();
  await button(page, "관리").click();

  await page.locator("#item-list li").filter({ hasText: names[0] }).getByText("수정").click();
  await page.getByLabel("새 이름").fill("새 이름");
  await button(page, "저장").click();
  await expect(page.locator("#item-list")).toContainText("새 이름");
  await button(page, "평가 기준").click();
  await button(page, "기준 추가").click();
  await page.getByLabel("기준 이름").last().fill("경치");
  await button(page, "기준 삭제").first().click();
  await confirmAction(page, "저장");
  await expect(page.getByText("평가 기준을 저장했습니다.")).toBeVisible();
  await page.reload();
  await expect(page.locator(".criteria-card")).toContainText("경치");
  await button(page, "내역").click();
  await expect(page.locator("article")).toContainText("선호도");
  await expect(page.locator("article")).toContainText(names[0]);
  await button(page, "랭킹").click();
  await expect(page.locator("tbody td:nth-last-child(2)")).toHaveText(["0", "0", "0"]);
});

test("상세 내역 페이지 경계에서 취소와 재투표 후에도 백업이 일치한다", async ({ page }) => {
  await setup(page, "사과\n포도");
  await button(page, "대결").click();
  await button(page, "선호도: 무승부 선택").click();
  await submit(page).click();
  await expect(page.getByRole("dialog", { name: "대결 결과" })).toBeVisible();
  await button(page, "다음 대결").click();
  const data = JSON.parse((await backup(page)).toString());
  const [vote] = data.history;
  data.history = Array.from({ length: 51 }, (_, i) => ({ ...vote, time: i }));
  await button(page, "내 랭킹").click();
  await expect(page.locator("main li")).toHaveCount(1);
  await page.locator("input[type=file]").setInputFiles({
    name: "sample.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await button(page, "파일 불러오기").click();
  await button(page, "새 랭킹으로 불러오기").click();
  await expect(page.getByRole("table", { name: "순위표" })).toBeVisible();
  await button(page, "내역").click();
  await expect(page.locator("article")).toHaveCount(50);
  await button(page, "다음").click();
  await expect(page.locator("article")).toHaveCount(1);
  for (const count of [50, 49]) {
    await confirmAction(page, "마지막 투표 취소");
    await expect(page.getByText(`투표 ${count}건`)).toBeVisible();
  }
  await page.reload();
  await button(page, "모두 A").click();
  await submit(page).click();
  await expect(page.getByRole("dialog", { name: "대결 결과" })).toBeVisible();
  await button(page, "다음 대결").click();
  await page.reload();
  await expect(page.locator(".card")).toHaveCount(2);
  const restored = JSON.parse((await backup(page)).toString());
  expect(restored.history).toHaveLength(50);
  expect(restored.history.slice(0, 49)).toEqual(data.history.slice(0, 49));
  expect(restored.history[49].answers[0].groups).toHaveLength(2);
});

test("첫 화면에서 랭킹 만들기, 테마 유지, 목록 이름 수정과 재진입", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Battle");
  const dark = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
  await button(page, "테마 전환").click();
  await page.reload();
  await expect(page.locator("html")).toHaveClass(dark ? "" : "dark");
  await button(page, "새 랭킹 만들기").click();
  await button(page, "대결").click();
  await button(page, "항목 추가").click();
  await page.getByLabel("추가할 항목 이름").fill("사과");
  await button(page, "추가").click();
  await expect(page.locator("#item-list")).toContainText("사과");
  await button(page, "내 랭킹").click();
  await page.getByText("이름 수정").click();
  await page.getByLabel("새 랭킹의 새 이름").fill("과일");
  await button(page, "저장").click();
  await expect(page.getByRole("heading", { name: "과일" })).toBeVisible();
  await button(page, "Ranker").click();
  await button(page, "항목·기준 관리").click();
  await expect(page.locator("#item-list")).toContainText("사과");
});

test("랭킹 메뉴에서 집중 평가를 시작해 단축키 투표와 재계산까지", async ({ page }) => {
  await setup(page, "블루베리\n바나나\n사과\n참외");
  await button(page, "랭킹").click();
  await expect(page.getByRole("img", { name: /점수 분포/ })).toBeVisible();
  await button(page, "사과 메뉴").click();
  const focus = button(page, "집중 평가");
  await expect(focus).toBeInViewport();
  await focus.click();
  await expect(page.getByText("‘사과’ 집중 평가 중")).toBeVisible();
  await button(page, "선호도: 사과 선택").click();
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("dialog", { name: "대결 결과" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".card strong").filter({ hasText: "사과" })).toBeVisible();
  await button(page, "종료").click();
  await button(page, "내역").click();
  await page.getByText("현재 설정으로 다시 계산").click();
  await confirmAction(page, "다시 계산");
  await expect(page.getByRole("status")).toContainText("점수를 다시 계산했습니다.");
  await button(page, "랭킹").click();
  await expect(page.locator("tbody tr").first()).toContainText("사과");
});

test("3개 비교에서 이것만 최하, 자동 넘기기, 기준 색상 보존", async ({ page }) => {
  await setup(page);
  await button(page, "평가 기준").click();
  await button(page, "색상: teal").click();
  await saveCriteria(page);
  await button(page, "설정").click();
  await page.getByText("3개 비교", { exact: true }).click();
  await page.getByLabel("결과 자동 넘기기").check();
  await page.getByLabel("대기 시간").fill("1");
  await saveSettings(page);
  await page.reload();
  await card(page, 0).locator(".vote-btn").first().click();
  await button(page, "이것만 최하").click();
  await expect(card(page, 0).locator(".role-icon")).toHaveText(["최하", "동률", "동률"]);
  await submit(page).click();
  await expect(button(page, "멈추기")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(submit(page)).toBeDisabled();
  const data = JSON.parse((await backup(page)).toString());
  expect(data.board.criteria[0].color).toBe("teal");
  expect(data.history[0].answers[0].groups[0]).toHaveLength(2);
  expect(data.history[0].answers[0].groups[1]).toEqual([data.history[0].items[0].id]);
});

test("항목이 둘일 때도 투표하고 셋째 항목을 추가하면 3개 비교로 이어진다", async ({ page }) => {
  await setup(page, "사과\n포도");
  await button(page, "설정").click();
  await page.getByText("3개 비교", { exact: true }).click();
  await saveSettings(page);
  await button(page, "대결").click();
  await button(page, "모두 무승부").click();
  await submit(page).click();
  await button(page, "다음 대결").click();
  await button(page, "관리").click();
  await page.getByLabel("추가할 항목 이름").fill("복숭아");
  await button(page, "추가").click();
  await expect(page.locator("#item-list li")).toHaveCount(3);
  await button(page, "대결").click();
  const options = card(page, 0).locator(".vote-btn");
  await options.first().click();
  await options.last().click();
  await expect(card(page, 0).locator(".role-icon")).toHaveText(["최고", "중간", "최하"]);
  await submit(page).click();
  await button(page, "다음 대결").click();
  const data = JSON.parse((await backup(page)).toString());
  expect(data.history[0].answers[0].groups[0]).toHaveLength(2);
  expect(data.history[1].answers[0].groups).toHaveLength(3);
});

test("계산 엔진 초기화가 늦어도 첫 요청과 연달아 보낸 요청이 순서대로 처리된다", async ({ page }) => {
  const workerReady = page.waitForEvent("worker");
  await page.goto("/");
  const worker = await workerReady;
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false");
  const replies = await page.evaluate(async (url) => {
    const task = new Worker(url, { type: "module" });
    try {
      return await new Promise<number[]>((resolve, reject) => {
        const ids: number[] = [];
        task.onmessage = ({ data }) => {
          if (data.error) reject(Error(data.error));
          ids.push(data.id);
          if (ids.length === 3) resolve(ids);
        };
        task.onerror = (e) => reject(Error(e.message));
        for (const id of [1, 2, 3]) task.postMessage({ type: "list", value: null, id });
      });
    } finally {
      task.terminate();
    }
  }, worker.url());
  expect(replies).toEqual([1, 2, 3]);
});

test("모두 건너뛴 직후에는 다른 미평가 항목을 배정하고 새로고침해도 유지한다", async ({ page }) => {
  await setup(page, "봄\n여름\n가을\n겨울");
  await button(page, "대결").click();
  const names = () => page.locator(".card strong").allTextContents();
  await expect(page.locator(".card strong")).toHaveCount(2);
  const first = await names();
  await button(page, "모두 건너뛰기").click();
  await submit(page).click();
  await button(page, "다음 대결").click();
  const second = await names();
  expect(new Set([...first, ...second]).size).toBe(4);
  await page.reload();
  await expect(page.locator(".card strong")).toHaveText(second);
});

test("초기 로딩 중 선택한 메뉴를 Worker 준비 직후 연다", async ({ page }) => {
  const ready = Promise.withResolvers<void>();
  await page.route("**/assets/worker-*.js", async (route) => {
    await ready.promise;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("navigation").getByRole("button", { name: "내 랭킹" }).click();
    await expect(page.locator("main")).toHaveAttribute("aria-busy", "true");
  } finally {
    ready.resolve();
  }
  await expect(page.getByLabel("새 랭킹 이름")).toBeVisible();
});
