/* 답변 보조(즉시 체험) 화면 규칙 검증 (DB·서버 없이)
   초안 표시 · 출고 상태 칩 · simulate 요청 모양 · 연동 UI 가 사라졌는지 확인.
   실제 서버로는 아무 것도 보내지 않는다(fetch 를 가짜로 바꾼다). */

const lib = await import('../assets/lib/talktalk.js');
const {
  intentLabel, riskLabel, draftText, draftBadge, shippingChip,
  simulateBody, errorText, simulate
} = lib;
const { readFileSync } = await import('node:fs');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 초안 표시 ---------- */
const okDraft = {
  draft_id: '', draft_text: '네네 지금 주문해주시면 오늘 출고됩니다!', edited_text: '',
  tone_passed: true, tone_warning: '', risk_flags: [], requires_human: false, human_reason: ''
};
check(draftText(okDraft) === okDraft.draft_text, '고친 문장이 없으면 AI 초안을 쓴다');
check(draftText({ ...okDraft, edited_text: '넵 오늘 출고됩니다!' }) === '넵 오늘 출고됩니다!', '고친 문장이 있으면 그것을 쓴다');
check(draftText(null) === '', 'null 안전');
check(draftBadge(okDraft).level === 'ok', '말투 통과 → 초록');
check(draftBadge({ ...okDraft, tone_passed: false, tone_warning: '말투 확인' }).level === 'warn', '말투 경고 → 노랑');
check(draftBadge({ ...okDraft, risk_flags: ['REFUND_PROMISE'], blocked: true }).level === 'blocked', '위험 → 전송 잠김');
check(draftBadge({ ...okDraft, risk_flags: ['AI_FAILED'], draft_text: '' }).level === 'failed', 'AI 실패');
check(draftBadge(null).level === 'none', '초안 없음');
check(draftBadge(okDraft).label === '아날로 말투 통과', '통과 배지 문구');
check(intentLabel('SILENT_CAMERA') === '무음카메라' && intentLabel('NOPE') === '기타', '유형 이름');
check(riskLabel('STOCK_UNKNOWN') === '재고 미확인', '위험 이름');

/* ---------- 2. 출고 상태 칩 ---------- */
check(shippingChip({ state: 'weekday_window' }).text.includes('18시 40분'), '17~18시 40분 창 안내');
check(shippingChip({ state: 'weekday_after' }).tone === 'warn', '마감 후는 주의색');
check(shippingChip({ state: 'sat_before' }).text.includes('14시 30분'), '토요일 14시 30분');
check(shippingChip(null).tone === 'dim', '상태 없으면 확인 중');

/* ---------- 3. 요청 모양 ---------- */
check(simulateBody('  재고 있나요? ', '2026').question === '재고 있나요?', '질문 공백 제거');
check(simulateBody('재고', '').order_no === '', '주문번호 비면 빈 값');
check(errorText(403).includes('권한'), '403 안내');
check(errorText(503).includes('꺼져'), '503 안내');

const calls = [];
const fakeFetch = async (url, init) => {
  calls.push({ url, init });
  return { ok: true, status: 200, json: async () => ({ ok: true, simulated: true, draft: {}, swap: (init && init.body) || '' }) };
};
const opts = { syncUrl: 'https://sync.analo.kr/', token: 'jwt-token', fetchImpl: fakeFetch };
const simRes = await simulate(opts, '지금 주문하면 오늘 출발하나요?', '2026121797122701');
check(simRes.ok === true, 'simulate 성공 응답');
check(calls.length === 1, 'simulate 한 번만 호출');
check(calls[0].url === 'https://sync.analo.kr/wms/talktalk/simulate', '시뮬레이터 URL', calls[0].url);
check(calls[0].init.headers.Authorization === 'Bearer jwt-token', 'JWT 헤더');
const sentBody = JSON.parse(calls[0].init.body);
check(sentBody.question.includes('출발') && sentBody.order_no === '2026121797122701', '시뮬레이터 본문');

const noUrl = await simulate({ token: 'x', fetchImpl: fakeFetch }, '질문', '');
check(noUrl.ok === false && noUrl.code === 'no_sync_url', '서버 주소 없으면 안전 실패');
const netFail = await simulate({ syncUrl: 'https://x.kr', token: 'x', fetchImpl: async () => { throw new Error('x'); } }, '질문', '');
check(netFail.ok === false && netFail.message.includes('연결'), '네트워크 실패 안내');

/* ---------- 4. 연동 함수가 남아 있지 않다 ---------- */
for (const name of ['fetchThreads', 'fetchThread', 'ackThread', 'makeThreadDraft', 'draftAction', 'seedSamples', 'fetchStatus',
  'threadRowLabel', 'countUnread', 'filterThreads', 'shouldAlert', 'alertSummary', 'canSend', 'actionMessage']) {
  check(typeof lib[name] === 'undefined', 'talktalk.js 에서 제거됨: ' + name);
}

/* ---------- 5. app.js · index.html 배선 ---------- */
const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
check(appSrc.includes("'talktalk'") && appSrc.includes('focusTalktalkInput'), 'app.js: 답변 보조 탭 배선');
check(appSrc.includes('ttCall(simulate'), 'app.js: 즉시 체험은 simulate 만 부른다');
check(appSrc.includes('runSimulate') && appSrc.includes('btnTtSim'), 'app.js: 초안 뽑기 버튼 배선');
check(appSrc.includes('data-tt-simcopy') && appSrc.includes('copyToClipboard'), 'app.js: 복사 버튼 배선');
check(appSrc.includes('📋 복사'), 'app.js: 복사 버튼 문구');
check(!appSrc.includes('바로 보내기'), 'app.js: [바로 보내기] 제거');
check(!appSrc.includes('renderTalkAlert') && !appSrc.includes('talkAlert') && !appSrc.includes('ttAckAlert'), 'app.js: 새 문의 배너 제거');
check(!appSrc.includes('tabTalkDot') && !appSrc.includes('paintTtDots'), 'app.js: 안 읽음 배지 제거');
check(!appSrc.includes('loadTalktalk') && !appSrc.includes('startTalktalkWatch') && !appSrc.includes('quietTalktalkRefresh'),
  'app.js: 문의 목록 폴링 제거');
check(!appSrc.includes('fetchThreads') && !appSrc.includes('draftAction') && !appSrc.includes('seedSamples') && !appSrc.includes('fetchStatus'),
  'app.js: 연동 API 호출 제거');
check(!appSrc.includes('applyTitle'), 'app.js: 톡톡 건수 탭 제목 제거');
check(appSrc.includes('showDesktopNotification'), 'app.js: 판매 알림 PC 팝업은 그대로');

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check(html.includes('data-view="talktalk"'), 'index.html: 답변 보조 탭');
check(html.includes('id="view-talktalk"'), 'index.html: 답변 보조 화면');
check(html.includes('💬 답변 보조'), 'index.html: 탭 이름');
check(html.includes('id="ttSimInput"') && html.includes('id="btnTtSim"') && html.includes('id="ttSimResult"'), 'index.html: 즉시 체험 입력·결과');
check(!html.includes('id="talkAlert"'), 'index.html: 새 문의 배너 제거');
check(!html.includes('id="ttRows"') && !html.includes('id="ttGrid"'), 'index.html: 문의 목록·대화 그리드 제거');
check(!html.includes('ttWebhookChip') && !html.includes('ttSendChip'), 'index.html: 웹훅·보내기 상태 칩 제거');
check(!html.includes('btnTtSeed') && !html.includes('btnTtRefresh') && !html.includes('ttFilters'), 'index.html: 샘플·새로고침·필터 제거');
check(!html.includes('바로 보내기'), 'index.html: [바로 보내기] 제거');
check(!html.includes('tabTalkDot'), 'index.html: 탭 안 읽음 점 제거');

console.log(failed ? '\nFAILED ' + failed : '\nALL PASS');
process.exit(failed ? 1 : 0);
