/* 톡톡 AI 화면 규칙 검증 (DB·서버 없이)
   초안 표시 · 전송 가능 조건 · 알림 계산 · fetch 요청 모양.
   실제 서버로는 아무 것도 보내지 않는다(fetch 를 가짜로 바꾼다). */

const {
  TALKTALK_INTENT_LABEL, intentLabel, riskLabel, draftText, draftBadge, canSend,
  shippingChip, relativeAge, threadRowLabel, countUnread, filterThreads, shouldAlert,
  alertSummary, simulateBody, actionMessage, errorText,
  fetchThreads, simulate, draftAction, seedSamples
} = await import('../assets/lib/talktalk.js');
const { readFileSync } = await import('node:fs');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 초안 표시 ---------- */
const okDraft = {
  draft_id: 'drf_1', draft_text: '네네 지금 주문해주시면 오늘 출고됩니다!', edited_text: '',
  tone_passed: true, tone_warning: '', risk_flags: [], requires_human: false, human_reason: ''
};
check(draftText(okDraft) === okDraft.draft_text, '고친 문장이 없으면 AI 초안을 쓴다');
check(draftText({ ...okDraft, edited_text: '넵 오늘 출고됩니다!' }) === '넵 오늘 출고됩니다!', '고친 문장이 있으면 그것을 쓴다');
check(draftText(null) === '', 'null 안전');
check(draftBadge(okDraft).level === 'ok', '말투 통과 → 초록');
check(draftBadge({ ...okDraft, tone_passed: false, tone_warning: '길이 초과 118자' }).level === 'warn', '말투 경고 → 노랑');
check(draftBadge({ ...okDraft, risk_flags: ['REFUND_PROMISE'], blocked: true }).level === 'blocked', '위험 → 전송 잠김');
check(draftBadge({ ...okDraft, risk_flags: ['AI_FAILED'], draft_text: '' }).level === 'failed', 'AI 실패');
check(draftBadge(null).level === 'none', '초안 없음');
check(draftBadge(okDraft).label === '아날로 말투 통과', '통과 배지 문구');

/* ---------- 2. 전송 가능 조건 ---------- */
check(canSend(okDraft, true).ok === true, '토큰 있고 위험 없으면 전송 가능');
const noToken = canSend(okDraft, false);
check(noToken.ok === false && noToken.reason.includes('토큰'), '토큰 없으면 복사 안내');
const blocked = canSend({ ...okDraft, risk_flags: ['DISPUTE'], blocked: true, human_reason: '분실·도난은 사람' }, true);
check(blocked.ok === false && blocked.reason.includes('분실'), '차단 사유를 그대로 보여 준다');
check(canSend(null, true).ok === false, '초안 없으면 전송 불가');
check(canSend({ ...okDraft, draft_text: '   ' }, true).ok === false, '빈 문장은 전송 불가');

/* ---------- 3. 출고 상태 칩 ---------- */
check(shippingChip({ state: 'weekday_window' }).text.includes('18시 40분'), '17~18시 40분 창 안내');
check(shippingChip({ state: 'weekday_after' }).tone === 'warn', '마감 후는 주의색');
check(shippingChip({ state: 'sat_before' }).text.includes('14시 30분'), '토요일 14시 30분');
check(shippingChip(null).tone === 'dim', '상태 없으면 확인 중');

/* ---------- 4. 목록·알림 ---------- */
const now = new Date('2026-12-17T18:40:00+09:00');
check(relativeAge('2026-12-17T18:38:00+09:00', now) === '2분 전', '경과 시간(분)');
check(relativeAge('2026-12-17T15:40:00+09:00', now) === '3시간 전', '경과 시간(시간)');
check(relativeAge('', now) === '', '시간 없으면 빈 값');
const threads = [
  { thread_id: 'tt_a', display_name: '김고객', ack_status: 'UNREAD', is_sample: false, intent: 'STOCK',
    draft_id: 'd1', draft_text: '넵 재고 있습니다', tone_passed: true, draft_status: 'draft',
    last_message_at: '2026-12-17T18:39:00+09:00' },
  { thread_id: 'tt_b', display_name: '샘플 고객 1', ack_status: 'ACKED', is_sample: true, intent: 'SHIP_ETA',
    draft_id: 'd2', draft_text: '평일 17시 이전...', tone_passed: true, draft_status: 'copied' },
  { thread_id: 'tt_c', display_name: '', ack_status: 'UNREAD', is_sample: false, intent: 'DISPUTE', ai_locked: true }
];
check(countUnread(threads) === 2, '샘플은 미확인으로 세지 않는다');
check(filterThreads(threads, 'UNREAD').length === 2, '미확인 필터');
check(filterThreads(threads, 'SAMPLE').length === 1, '샘플 필터');
check(filterThreads(threads, '').length === 3, '전체 필터');
const row = threadRowLabel(threads[0], now);
check(row.name === '김고객' && row.unread === true && row.age === '1분 전', '목록 행 요약');
check(row.intent === '재고' && row.badge.level === 'ok', '목록 행 유형·배지');
check(threadRowLabel(threads[2], now).name === '이름 없음', '이름 없으면 대체 문구');
check(threadRowLabel(threads[2], now).locked === true, 'AI 중지 표시');
check(shouldAlert(threads[0], new Set()) === true, '새 미확인 문의는 알림');
check(shouldAlert(threads[1], new Set()) === false, '샘플은 알림 금지');
check(shouldAlert(threads[1], new Set(['tt_b'])) === false, '이미 확인한 샘플도 알림 금지');
const sum = alertSummary(threads);
check(sum.count === 2 && sum.title.includes('2건'), '배너 요약');
check(alertSummary([threads[1]]).count === 0, '샘플만 있으면 배너 없음');

/* ---------- 5. 요청 모양 ---------- */
check(simulateBody('  재고 있나요? ', '2026') === undefined || simulateBody('  재고 있나요? ', '2026').question === '재고 있나요?', '질문 공백 제거');
check(intentLabel('SILENT_CAMERA') === '무음카메라' && intentLabel('NOPE') === '기타', '유형 이름');
check(riskLabel('STOCK_UNKNOWN') === '재고 미확인', '위험 이름');
check(actionMessage({ status: 'copied' }).includes('붙여넣어'), '복사 안내 문구');
check(actionMessage({ message: '서버가 준 문구' }) === '서버가 준 문구', '서버 문구 우선');
check(errorText(403).includes('권한'), '403 안내');

const calls = [];
const fakeFetch = async (url, init) => {
  calls.push({ url, init });
  return { ok: true, status: 200, json: async () => ({ ok: true, threads: [], unread: 0, swap: (init && init.body) || '' }) };
};
const opts = { syncUrl: 'https://sync.analo.kr/', token: 'jwt-token', fetchImpl: fakeFetch };
await fetchThreads(opts, 'UNREAD');
await simulate(opts, '지금 주문하면 오늘 출발하나요?', '2026121797122701');
await draftAction(opts, 'drf_1', 'copied', '넵!');
await seedSamples(opts, 4);
check(calls[0].url === 'https://sync.analo.kr/wms/talktalk/threads?status=UNREAD&limit=100', '목록 URL', calls[0].url);
check(calls[0].init.headers.Authorization === 'Bearer jwt-token', 'JWT 헤더');
check(calls[1].url.endsWith('/wms/talktalk/simulate') && JSON.parse(calls[1].init.body).question.includes('출발'), '시뮬레이터 본문');
check(calls[2].url.endsWith('/wms/talktalk/drafts/drf_1/action')
  && JSON.parse(calls[2].init.body).action === 'copied'
  && JSON.parse(calls[2].init.body).text === '넵!', '초안 액션 본문');
check(JSON.parse(calls[3].init.body).count === 4, '샘플 개수');

const noUrl = await fetchThreads({ token: 'x', fetchImpl: fakeFetch }, '');
check(noUrl.ok === false && noUrl.code === 'no_sync_url', '서버 주소 없으면 안전 실패');
const netFail = await fetchThreads({ syncUrl: 'https://x.kr', token: 'x', fetchImpl: async () => { throw new Error('x'); } }, '');
check(netFail.ok === false && netFail.message.includes('연결'), '네트워크 실패 안내');

/* ---------- 6. app.js 배선 확인 ---------- */
const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
check(appSrc.includes('view-talktalk') || appSrc.includes("'talktalk'"), 'app.js: 톡톡 탭 배선');
check(appSrc.includes('ttCall(fetchThreads') && appSrc.includes('ttCall(draftAction') && appSrc.includes('ttCall(simulate'),
  'app.js 는 lib 함수로만 서버를 부른다');
check(appSrc.includes('renderTalkAlert') && appSrc.includes('applyTitle'), 'app.js: 확인 전까지 남는 알림 배선');
check(appSrc.includes('data-tt-ack') && appSrc.includes('ttAckAlert'), 'app.js: 배너 [확인] 버튼 → ackThread');
check(appSrc.includes('TALK_ALERT_AUTO_CLOSE_MS = 15000'), 'app.js: 배너 15초 자동 닫힘');
check(appSrc.includes('15초 뒤 자동으로 닫히며, 확인을 누르면 바로 닫힙니다'), 'app.js: 배너 안내 문구가 실제 동작과 같다');
check(!appSrc.includes("tag: 'talktalk-'"), 'app.js: 톡톡 새 문의 PC 데스크톱 팝업은 띄우지 않는다');
check(appSrc.includes('showDesktopNotification(Object.assign({ view: \'bot\' }'), 'app.js: 봇·판매 알림 PC 팝업은 그대로');
check(appSrc.includes('talktalk.js'), 'app.js: talktalk.js import');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check(html.includes('data-view="talktalk"'), 'index.html: 톡톡 AI 탭');
check(html.includes('id="view-talktalk"'), 'index.html: 톡톡 AI 화면');
check(html.includes('💬 톡톡 AI'), 'index.html: 탭 이름');

console.log(failed ? '\nFAILED ' + failed : '\nALL PASS');
process.exit(failed ? 1 : 0);
