const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// 실제 공통 스크립트를 불러오고 선택 상태와 단축키 계약을 검사합니다.
function loadBattle(mode = '3way') {
  const listeners = {};
  const submit = { innerHTML: '투표 저장', disabled: false };
  const state = { dataset: { item1Id: '1', item2Id: '2', item3Id: '3',
    roundToken: 'round', criteriaKeys: '["quality","taste"]', battleMode: mode } };
  const context = {
    clearTimeout,
    document: {
      getElementById: (id) => id === 'submit-btn' ? submit : id === 'battle-state' ? state : null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (name, fn) => { listeners[name] = fn; },
    },
    CSS: { escape: (value) => value },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('ranker/static/battle.js', 'utf8'), context);
  context.updateCardUI = () => {};
  context.updateProgress = () => {};
  return { context, listeners, submit };
}

for (const selected of ['1', '2', '3']) {
  test(`전체 최고 ${selected} 선택은 최하를 추측하지 않는다`, () => {
    const { context: ctx } = loadBattle();
    ctx.quickBest(selected);
    for (const key of ctx.criteriaKeys) {
      assert.equal(ctx.votes[key].best, selected);
      assert.equal(ctx.votes[key].worst, undefined);
      assert.equal(ctx.isComplete(ctx.votes[key]), false);
    }
    const worst = selected === '1' ? '2' : '1';
    ctx.selectItem('quality', worst);
    assert.equal(ctx.votes.quality.worst, worst);
    assert.equal(ctx.isComplete(ctx.votes.quality), true);
  });
}

test('명시적으로 나머지 동률을 고르면 동률 역할로 직렬화한다', () => {
  const { context: ctx } = loadBattle();
  ctx.quickBest('1');
  ctx.toggleTied('quality');
  const output = ctx.serializeVotes().quality;
  assert.equal(output['1'], 'best');
  assert.equal(output['2'], 'tied');
  assert.equal(output['3'], 'tied');
  assert.equal(ctx.isComplete(ctx.votes.quality), true);
});

test('3개 비교에서 건너뛰기는 동률과 구별하고 재선택할 수 있다', () => {
  const { context: ctx } = loadBattle();
  ctx.skipCriterion('quality');
  assert.equal(ctx.isComplete(ctx.votes.quality), true);
  assert.equal(ctx.serializeVotes().quality, 'skip');
  ctx.selectItem('quality', '2');
  assert.equal(ctx.votes.quality.skip, undefined);
  assert.equal(ctx.votes.quality.best, '2');
  assert.equal(ctx.isComplete(ctx.votes.quality), false);
});

test('1대1에서 건너뛰기를 별도 값으로 직렬화하고 다시 누르면 해제한다', () => {
  const { context: ctx } = loadBattle('2way');
  ctx.skipCriterion('quality');
  assert.equal(ctx.serializeVotes().quality, 'skip');
  assert.equal(ctx.isComplete(ctx.votes.quality), true);
  ctx.skipCriterion('quality');
  assert.equal(ctx.votes.quality, undefined);
  assert.equal(ctx.isComplete(ctx.votes.quality), false);
});

test('3개 비교에서 최하만 남은 상태에서도 이것만 최하로 완료할 수 있다', () => {
  const { context: ctx } = loadBattle('3way');
  ctx.selectItem('quality', '1');
  ctx.selectItem('quality', '2');
  ctx.selectItem('quality', '1'); // best 해제 -> { worst: 2 }
  assert.equal(ctx.votes.quality.best, undefined);
  assert.equal(ctx.votes.quality.worst, '2');
  ctx.toggleWorstOnly('quality');
  assert.equal(ctx.isComplete(ctx.votes.quality), true);
  assert.deepEqual(
    { ...ctx.serializeVotes().quality },
    { '2': 'worst', '1': 'tied', '3': 'tied' }
  );
});

test('OOB 응답으로 대결 모드가 바뀌어도 새로고침 없이 이어서 진행한다', () => {
  const { context: ctx } = loadBattle('2way');
  const originalGet = ctx.document.getElementById;
  const arena = { inert: false, setAttribute: () => {}, querySelectorAll: () => [] };
  const container = { innerHTML: '' };
  const nextState = {
    dataset: {
      item1Id: '1', item2Id: '2', item3Id: '3',
      roundToken: 'next-round', criteriaKeys: '["quality","taste"]', battleMode: '3way',
    },
  };
  let currentState = originalGet('battle-state');
  ctx.window = { location: { href: '' } };
  ctx.htmx = {
    swap: (_target, html) => {
      container.innerHTML = html;
      currentState = nextState;
    },
  };
  ctx.document.getElementById = (id) => {
    if (id === 'battle-arena') return arena;
    if (id === 'result-modal-container') return container;
    if (id === 'result-modal') return {};
    if (id === 'battle-state') return currentState;
    return originalGet(id);
  };
  ctx.initResultModal = () => {};
  ctx.applyVoteResponse('<div>결과 + 3way OOB</div>');
  ctx.dismissModal();
  assert.equal(ctx.window.location.href, '');
  assert.equal(ctx.battleMode, '3way');
  assert.equal(ctx.roundToken, 'next-round');
});

test('일반 Enter는 제출하지 않고 Ctrl+Enter만 제출한다', () => {
  const { context: ctx, listeners } = loadBattle();
  let submits = 0;
  let prevented = 0;
  ctx.submitAllVotes = () => { submits += 1; };
  const event = { key: 'Enter', preventDefault: () => { prevented += 1; } };
  listeners.keydown(event);
  assert.equal(submits, 0);
  assert.equal(prevented, 0);
  listeners.keydown({ ...event, ctrlKey: true });
  assert.equal(submits, 1);
  assert.equal(prevented, 1);
});

test('요청 중에는 3개 비교 선택 상태를 바꾸지 않는다', () => {
  const { context: ctx } = loadBattle();
  ctx.quickBest('1');
  ctx.isSubmitting = true;
  ctx.quickBest('2');
  ctx.selectItem('quality', '3');
  ctx.skipCriterion('quality');
  assert.equal(ctx.votes.quality.best, '1');
  assert.equal(ctx.votes.quality.worst, undefined);
  assert.equal(ctx.votes.quality.skip, undefined);
});

test('기준 키가 JS 내장 속성 이름이어도 독립적으로 저장한다', () => {
  const { context: ctx } = loadBattle();
  ctx.criteriaKeys = ['__proto__', 'constructor', 'name', 'total'];
  ctx.quickBest('1');
  for (const key of ctx.criteriaKeys) ctx.toggleTied(key);
  const output = JSON.parse(JSON.stringify(ctx.serializeVotes()));
  for (const key of ctx.criteriaKeys) {
    assert.equal(Object.hasOwn(output, key), true);
    assert.equal(output[key]['1'], 'best');
    assert.equal(output[key]['2'], 'tied');
  }
  ctx.clearAll();
  ctx.skipCriterion('__proto__');
  assert.equal(JSON.parse(JSON.stringify(ctx.serializeVotes())).__proto__, 'skip');
});

test('다음 카드가 없는 응답은 결과를 닫을 때 새 대결로 이동한다', () => {
  const { context: ctx } = loadBattle();
  const originalGet = ctx.document.getElementById;
  const arena = { inert: false };
  const container = { innerHTML: '' };
  ctx.window = { location: { href: '' } };
  // 응답에 다음 대결이 없으면 battle-state의 라운드 토큰이 그대로 남습니다.
  ctx.htmx = { swap: (target, html) => { container.innerHTML = html; } };
  ctx.document.getElementById = (id) => {
    if (id === 'battle-arena') return arena;
    if (id === 'result-modal-container') return container;
    if (id === 'result-modal') return {};
    return originalGet(id);
  };
  ctx.initResultModal = () => {};
  ctx.applyVoteResponse('<div>결과만 포함된 응답</div>');
  ctx.redirectTo = '/battle/focus/1';
  ctx.dismissModal();
  assert.equal(ctx.window.location.href, '/battle/focus/1');
  assert.equal(arena.inert, false);
});

// 409·401은 이 라운드를 다시 보낼 수 없다는 뜻이고, 그 밖의 실패는 선택을 남겨 다시 시도하게 합니다.
for (const [status, reloads] of [[409, true], [401, true], [422, false]]) {
  test(`저장 응답 ${status}에서 ${reloads ? '대결을 다시 불러온다' : '선택을 남긴다'}`, async () => {
    const { context: ctx } = loadBattle('2way');
    const timers = [];
    ctx.window = { location: { href: '' } };
    ctx.setTimeout = (fn) => { timers.push(fn); };
    ctx.showToast = () => {};
    ctx.setBattleBusy = () => {};
    ctx.fetchWithTimeout = async () => ({ ok: false, status, json: async () => ({ detail: '오류' }) });
    ctx.selectAllAs('1');
    await ctx.submitAllVotes();
    timers.forEach((fn) => fn());
    assert.equal(ctx.window.location.href, reloads ? '/battle' : '');
    assert.equal(ctx.isSubmitting, reloads);
  });
}

test('3개 비교에서 큰 항목 ID도 반올림 없이 전송한다', async () => {
  const { context: ctx } = loadBattle();
  const ids = ['9007199254740992', '9007199254740993', '9007199254740994'];
  const state = ctx.document.getElementById('battle-state').dataset;
  [state.item1Id, state.item2Id, state.item3Id] = ids;
  ctx.readBattleState();
  ctx.BATTLE_ACTIONS['quick-best']({dataset: {id: ids[1]}});
  ctx.criteriaKeys.forEach(key => ctx.toggleTied(key));
  ctx.setBattleBusy = () => {};
  ctx.applyVoteResponse = () => {};
  let payload;
  ctx.fetchWithTimeout = async (_, options) => {
    payload = JSON.parse(options.body);
    return {ok: true, text: async () => ''};
  };
  await ctx.submitAllVotes();
  assert.deepEqual([payload.item1_id, payload.item2_id, payload.item3_id], ids);
  assert.deepEqual(payload.votes.quality, {[ids[0]]: 'tied', [ids[1]]: 'best', [ids[2]]: 'tied'});
});
