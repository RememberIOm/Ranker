const { test, expect } = require('@playwright/test');

// 인라인 스크립트를 쓰지 않는 CSP에서 막힌 요소가 없는지 확인합니다.
function watchErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

// 다른 적합에서 출발한 재계산은 비트 단위가 아니라 반올림 오차 안에서 같습니다.
function approxItems(items) {
  const close = scores => Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, expect.closeTo(v, 9)]));
  return items.map(item => ({ ...item, mu: close(item.mu), sigma_sq: close(item.sigma_sq) }));
}

async function postForm(page, path, { form = {} } = {}) {
  const html = await (await page.request.get('/manage?tab=settings')).text();
  const snapshot = html.match(/name="snapshot" value="([^"]+)"/)[1];
  const response = await page.request.post(path, { form: { snapshot, ...form } });
  expect(response.ok()).toBeTruthy();
}

async function setup(page, threeWay = false) {
  await page.request.post('/start');
  await postForm(page, '/manage/add-bulk', { form: { names: 'Alpha\nBeta\nGamma' } });
  if (threeWay) await postForm(page, '/manage/settings', { form: { battle_mode: '3way', blind_mode: 'on' } });
  await page.goto('/battle');
}

test('투표와 partial 교체, 건너뛰기, 실행 취소', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page);
  const token = await page.locator('#battle-state').getAttribute('data-round-token');
  await page.getByRole('button', { name: '모두 A', exact: true }).click();
  await page.locator('#btn-story-skip').click();
  await page.locator('#submit-btn').click();
  await expect(page.locator('#result-modal')).toBeVisible();
  await expect(page.locator('#result-modal')).toContainText('건너뜀');
  await page.locator('#next-battle-btn').click();
  await expect(page.locator('#submit-btn')).toBeDisabled();
  await expect(page.locator('#battle-state')).not.toHaveAttribute('data-round-token', token);
  await page.goto('/history');
  await page.getByRole('button', { name: '마지막 투표 취소' }).click();
  await page.locator('[data-confirm-ok]').click();
  await expect(page.getByRole('button', { name: '마지막 투표 취소' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('3way 최고만 선택은 꼴찌를 만들지 않고 명시적 동률로 제출', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page, true);
  await page.getByRole('button', { name: '모두 A 최고' }).click();
  await expect(page.locator('#submit-btn')).toBeDisabled();
  await expect(page.locator('.sel-worst')).toHaveCount(0);
  for (const key of ['story','visual','ost','voice','char','fun']) await page.locator(`#tied-btn-${key}`).click();
  await expect(page.locator('#submit-btn')).toBeEnabled();
  await page.locator('#submit-btn').click();
  await expect(page.locator('#result-modal')).toBeVisible();
  expect(errors).toEqual([]);
});

test('빈 상태, 새 항목 추가·삭제와 검색', async ({ page }) => {
  const errors = watchErrors(page);
  await page.request.post('/start');
  await page.goto('/ranking');
  await expect(page.locator('main')).toContainText('항목');
  await page.goto('/manage');
  await page.getByRole('textbox', { name: '추가할 항목 이름' }).fill('테스트 항목');
  await page.locator('form[action="/manage/add"] button[type="submit"]').click();
  await expect(page.locator('#item-list')).toContainText('테스트 항목');
  await expect(page.locator('#manage-counts')).toContainText('항목 1개');
  await page.goto('/ranking?q=없는이름');
  await expect(page.locator('table')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('테스트 항목');
  await page.goto('/manage');
  await page.locator('#item-list').getByRole('button', { name: '삭제', exact: true }).click();
  await page.locator('[data-confirm-ok]').click();
  await expect(page.locator('#item-list')).toContainText('항목이 없습니다');
  await expect(page.locator('#manage-counts')).toContainText('항목 0개');
  expect(errors).toEqual([]);
});

test('새 기준 key가 저장 응답에서 갱신되고 기존 기준 삭제 시 확인 창이 뜸', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page);
  await page.goto('/manage?tab=criteria');
  await page.getByRole('button', { name: '기준 추가' }).click();
  const row = page.locator('#criteria-rows > div').last();
  await row.locator('input[name="label"]').fill('새 기준');
  await page.locator('#criteria-form button[type="submit"]').click();
  await expect(page.locator('#criteria-rows input[name="key"]').last()).not.toHaveValue('');
  await expect(page.locator('#manage-counts')).toContainText('기준 7개');
  // 기존 기준을 지우고 저장할 때는 확인 창을 거쳐야 합니다.
  await page.locator('#criteria-rows > div').last().getByRole('button', { name: '기준 삭제' }).click();
  await page.locator('#criteria-form button[type="submit"]').click();
  await expect(page.locator('[data-confirm-ok]')).toBeVisible();
  await page.locator('[data-confirm-ok]').click();
  await expect(page.locator('#manage-counts')).toContainText('기준 6개');
  expect(errors).toEqual([]);
});

test('이름 있는 목록과 복구 코드로 다시 열기', async ({ page, context }) => {
  const errors = watchErrors(page);
  await page.goto('/collections');
  await page.getByRole('textbox', { name: '새 랭킹 이름', exact: true }).fill('영화 목록');
  await page.getByRole('button', { name: '만들기', exact: true }).click();
  await page.goto('/collections');
  const code = await page.locator('#recovery-code').inputValue();
  await expect(page.getByRole('heading', { name: '영화 목록', exact: true })).toBeVisible();
  await context.clearCookies();
  await page.goto('/collections');
  await page.locator('form[action="/collections/recover"] input[name="code"]').fill(code);
  await page.locator('form[action="/collections/recover"] button').click();
  await expect(page.getByRole('heading', { name: '영화 목록', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '열기', exact: true }).click();
  await expect(page).toHaveURL(/\/ranking$/);
  expect(errors).toEqual([]);
});

test('복구 코드 복사 버튼이 동작함', async ({ page }) => {
  const errors = watchErrors(page);
  await page.request.post('/start');
  await page.goto('/collections');
  await page.getByText('복구 코드 보기', { exact: true }).click();
  await page.getByRole('button', { name: '복사', exact: true }).click();
  await expect(page.locator('#toast-container')).toContainText('복사');
  expect(errors).toEqual([]);
});

test('목록 수정 뒤 포커스는 목록에 남고, 실패한 요청은 다음 추가에 영향을 주지 않음', async ({ page }) => {
  // 일부러 실패시킨 요청의 콘솔 로그는 빼고, CSP 위반 같은 스크립트 오류만 모읍니다.
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.request.post('/start');
  await postForm(page, '/manage/add', { form: { name: 'Alpha' } });
  await page.goto('/manage');
  const list = page.locator('#item-list');
  // 저장한 행이 바뀌어 사라지므로 포커스를 목록 안에 다시 둡니다.
  await list.getByRole('button', { name: '수정', exact: true }).click();
  await list.locator('input[name="new_name"]').fill('Alpha 2');
  await list.getByRole('button', { name: '저장', exact: true }).click();
  await expect(list).toContainText('Alpha 2');
  await expect(list.locator(':focus')).toHaveCount(1);
  // 실패한 수정은 목록을 바꾸지 않으므로 다음 추가의 포커스를 가져가지 않습니다.
  await list.getByRole('button', { name: '수정', exact: true }).click();
  const editInput = list.locator('input[name="new_name"]');
  await editInput.evaluate(el => el.removeAttribute('maxlength'));
  await editInput.fill('x'.repeat(501));
  await list.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.locator('#toast-container')).toContainText('다시 확인');
  await list.getByRole('button', { name: '취소', exact: true }).click();
  const input = page.getByRole('textbox', { name: '추가할 항목 이름' });
  await input.fill('Beta');
  await input.press('Enter');
  await expect(list).toContainText('Beta');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');
  expect(errors).toEqual([]);
});

test('백업 미리보기 후 교체', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page);
  const backup = await (await page.request.get('/manage/export')).text();
  await postForm(page, '/manage/add', { form: { name: '나중에 추가한 항목' } });
  await page.goto('/manage?tab=data');
  await page.locator('input[type="file"]').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
  await page.locator('#import-form button[type="submit"]').click();
  await expect(page.getByRole('heading', { name: '백업 불러오기 확인' })).toBeVisible();
  await page.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(page).toHaveURL(/\/manage\?tab=data$/);
  const after = await (await page.request.get('/manage/export')).text();
  expect(after).not.toContain('나중에 추가한 항목');
  expect(JSON.parse(after).items).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('새 모델의 동률 응답은 한 건이며 기록 정리 후에도 다시 계산 가능', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page, true);
  for (const key of ['story','visual','ost','voice','char','fun']) await page.locator(`#all-tied-btn-${key}`).click();
  await page.locator('#submit-btn').click();
  await expect(page.locator('#result-modal')).toBeVisible();
  const before = await (await page.request.get('/manage/export')).json();
  expect(before.schema_version).toBe(4);
  expect(before.criteria[0].battles).toBe(1);
  expect(before.observations.story[0].count).toBe(1);
  await postForm(page, '/history/clear');
  await page.goto('/history');
  await page.getByText('현재 설정으로 다시 계산', { exact: true }).click();
  await page.getByRole('button', { name: '다시 계산', exact: true }).click();
  await page.locator('[data-confirm-ok]').click();
  await expect(page).toHaveURL(/\/ranking$/);
  const after = await (await page.request.get('/manage/export')).json();
  expect(after.items).toEqual(approxItems(before.items));
  expect(after.history).toHaveLength(0);
  expect(after.observations).toEqual(before.observations);
  expect(errors).toEqual([]);
});

test('비블라인드 확률과 설정에 삭제된 휴리스틱이 노출되지 않음', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page, true);
  await postForm(page, '/manage/settings', { form: { battle_mode: '3way' } });
  await page.goto('/battle');
  await expect(page.locator('[aria-label*="상대 강도"]')).toHaveCount(0);
  await postForm(page, '/manage/settings', { form: { battle_mode: '2way' } });
  await page.goto('/battle');
  await expect(page.locator('#battle-state')).toHaveAttribute('data-battle-mode', '2way');
  await expect(page.locator('main')).not.toContainText('NaN');
  await page.goto('/manage?tab=settings');
  await page.getByText('고급 설정: 점수 계산과 표시', { exact: true }).click();
  await expect(page.locator('input[name="hierarchical_strength"]')).toHaveCount(0);
  await expect(page.locator('input[name="draw_bandwidth"]')).toHaveCount(0);
  await page.locator('input[name="initial_sigma"]').fill('3');
  await page.locator('form[action="/manage/settings"] button[type="submit"]').click();
  await expect.poll(async () => (await (await page.request.get('/manage/export')).json()).settings.initial_sigma).toBe(3);
  expect(errors).toEqual([]);
});

test('3way 건너뛰기는 저장되고 점수를 바꾸지 않음', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page, true);
  await page.getByRole('button', { name: '모두 A 최고' }).click();
  for (const key of ['visual','ost','voice','char','fun']) await page.locator(`#tied-btn-${key}`).click();
  await page.locator('#btn-story-skip').click();
  await expect(page.locator('#submit-btn')).toBeEnabled();
  await page.locator('#submit-btn').click();
  await expect(page.locator('#result-modal')).toContainText('스토리 · 건너뜀');
  await page.locator('#next-battle-btn').click();
  await expect(page.locator('#result-modal')).toHaveCount(0);
  const backup = await (await page.request.get('/manage/export')).json();
  expect(backup.history[0].payload.votes.story).toBe('skip');
  expect(backup.criteria[0].battles).toBe(0);
  expect(errors).toEqual([]);
});

test('주요 화면에서 스크립트·CSP 오류가 없음', async ({ page }) => {
  const errors = watchErrors(page);
  await setup(page);
  for (const path of ['/', '/battle', '/ranking', '/manage?tab=criteria', '/history', '/collections']) {
    await page.goto(path);
  }
  await page.goto('/ranking');
  await expect(page.locator('#distributionChart')).toBeVisible();
  expect(errors).toEqual([]);
});

test('관리 폼을 연속으로 저장하면 새 버전으로 계속 작업할 수 있음', async ({ page }) => {
  const errors = watchErrors(page);
  await page.request.post('/start');
  await page.goto('/manage');
  const field = page.getByRole('textbox', { name: '추가할 항목 이름' });
  for (const name of ['첫째', '둘째', '셋째']) {
    await field.fill(name);
    await field.press('Enter');
    await expect(page.locator('#item-list')).toContainText(name);
    await expect(field).toHaveValue('');
  }
  await page.goto('/manage?tab=settings');
  const version = page.locator('#snapshot-settings');
  for (const mode of ['3way', '2way']) {
    const previous = await version.inputValue();
    await page.getByText(mode === '3way' ? '3개 비교' : '1대1', { exact: true }).click();
    await page.locator('form[action="/manage/settings"] button[type="submit"]').click();
    await expect(version).not.toHaveValue(previous);
    const backup = await (await page.request.get('/manage/export')).json();
    expect(backup.settings.battle_mode).toBe(mode);
  }
  expect(errors).toEqual([]);
});
