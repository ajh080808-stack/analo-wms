/* 톡톡 AI — 화면(app.js)과 테스트가 같이 쓰는 순수 함수 + 서버 호출

   서버는 analo-sync(기본 https://sync.analo.kr)의 /wms/talktalk/*. 호출에는 Supabase 로그인 JWT를
   Bearer 로 붙인다(발송처리 /wms/dispatch 와 같은 방식).

   이 파일이 정하는 것
   - 초안을 화면에 어떻게 표시할지(수정본 우선, 배지·경고·근거)
   - [바로 보내기]를 열어도 되는 조건(챗봇 토큰 + 위험 차단 아님)
   - 새 문의 알림(확인 전까지 안 사라짐) 계산

   재고·금액은 이 경로에서 절대 바뀌지 않는다. 서버도 읽기만 한다. */

export const TALKTALK_INTENT_LABEL = {
  SHIP_ETA: '출고·배송',
  SHIP_CHANGE: '배송지 변경',
  SILENT_CAMERA: '무음카메라',
  STOCK: '재고',
  SPEC_PARTS: '부품·정품',
  SPEC_BATTERY: '배터리',
  RETURN: '반품',
  REFUND: '환불',
  AS_FREE: '무상 A/S',
  AS_PAID: '유상 A/S',
  APP_SETUP: '앱·설정',
  COMPLAINT: '불만',
  DISPUTE: '분쟁(사람)',
  OTHER: '기타'
};

export const TALKTALK_RISK_LABEL = {
  REFUND_PROMISE: '환불·무상 약속',
  BATTERY_CLAIM: '배터리 표현',
  SHIP_PROMISE: '배송 단정',
  LEGAL: '법적 대응',
  SECRET: '민감정보',
  ACCOUNT_NUMBER: '계좌번호',
  PHONE_NUMBER: '전화번호',
  DISPUTE: '분실·도난·법적',
  WARRANTY_UNKNOWN: '수령일 미확인',
  STOCK_UNKNOWN: '재고 미확인',
  AI_FAILED: 'AI 실패'
};

export const TALKTALK_TONE_LABEL = {
  ok: '아날로 말투 통과',
  warn: '말투 확인 필요',
  failed: 'AI 실패'
};

export function intentLabel(intent) {
  return TALKTALK_INTENT_LABEL[intent] || TALKTALK_INTENT_LABEL.OTHER;
}

export function riskLabel(flag) {
  return TALKTALK_RISK_LABEL[flag] || flag;
}

/* 초안에 실제로 보여 줄/보낼 문장: 사람이 고친 문장이 있으면 그것. */
export function draftText(draft) {
  if (!draft) return '';
  const edited = String(draft.edited_text || '').trim();
  if (edited) return edited;
  return String(draft.draft_text || '');
}

/* 신호등: 차단(위험) > 실패 > 주의(말투) > 통과 */
export function draftBadge(draft) {
  if (!draft || (!draft.draft_id && !draft.draft_text && !(draft.risk_flags || []).length)) {
    return { level: 'none', label: '초안 없음', detail: '' };
  }
  const flags = draft.risk_flags || [];
  if (flags.length && (draft.blocked || draft.requires_human === true && (draft.human_reason || '').length > 0 && flags.length)) {
    return { level: 'blocked', label: '전송 잠김', detail: draft.human_reason || '' };
  }
  if (flags.includes('AI_FAILED') || !String(draft.draft_text || '').trim()) {
    return { level: 'failed', label: 'AI 실패', detail: draft.human_reason || '' };
  }
  if (draft.tone_passed === false || (draft.tone_warning || '').length) {
    return { level: 'warn', label: '말투 확인', detail: draft.tone_warning || '' };
  }
  return { level: 'ok', label: '아날로 말투 통과', detail: '' };
}

export function canSend(draft, sendReady) {
  if (!draft || !(draft.draft_id || draft.thread_id)) return { ok: false, reason: '보낼 초안이 없습니다' };
  const badge = draftBadge(draft);
  if (badge.level === 'blocked') return { ok: false, reason: badge.detail || '위험 표현이 있어 전송이 잠겼습니다' };
  if (badge.level === 'failed') return { ok: false, reason: 'AI 초안이 없습니다. 직접 작성해 주세요' };
  if (!draftText(draft).trim()) return { ok: false, reason: '보낼 문장이 비어 있습니다' };
  if (!sendReady) return { ok: false, reason: '챗봇 보내기 토큰이 아직 없습니다. 복사해서 붙여넣어 주세요' };
  return { ok: true, reason: '' };
}

/* 출고 상태 칩: 서버가 계산한 값만 표시한다. */
export function shippingChip(shipping) {
  if (!shipping || !shipping.state) return { text: '출고 상태 확인 중', tone: 'dim' };
  const map = {
    weekday_before: { text: '오늘 출고 가능 (17시 전)', tone: 'ok' },
    weekday_window: { text: '지금 주문해도 오늘 출고 (18시 40분 마감)', tone: 'ok' },
    weekday_after: { text: '오늘 출고 마감 (내일 출고)', tone: 'warn' },
    sat_before: { text: '토요일 14시 30분 마감', tone: 'ok' },
    sat_after: { text: '토요일 마감 (월요일 출고)', tone: 'warn' },
    closed_sunday: { text: '일요일 (월요일 출고)', tone: 'warn' }
  };
  const hit = map[shipping.state] || { text: shipping.label || '', tone: 'dim' };
  return { text: hit.text, tone: hit.tone, detail: shipping.detail || '' };
}

export function relativeAge(iso, now) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Math.max(0, Math.round((((now || new Date()).getTime()) - t) / 60000));
  if (diff < 1) return '방금';
  if (diff < 60) return diff + '분 전';
  const h = Math.floor(diff / 60);
  if (h < 24) return h + '시간 전';
  return Math.floor(h / 24) + '일 전';
}

export function threadRowLabel(thread, now) {
  const name = String((thread && thread.display_name) || '').trim();
  const unread = thread && thread.ack_status === 'UNREAD' && !thread.is_sample;
  const draft = thread && thread.draft_id
    ? { draft_id: thread.draft_id, draft_text: thread.draft_text, edited_text: thread.edited_text,
        tone_warning: thread.tone_warning, risk_flags: thread.risk_flags, tone_passed: thread.draft_status === 'draft' && !thread.tone_warning }
    : null;
  return {
    name: name || '이름 없음',
    sample: Boolean(thread && thread.is_sample),
    unread,
    locked: Boolean(thread && thread.ai_locked),
    age: relativeAge(thread && (thread.last_message_at || thread.draft_at), now),
    intent: intentLabel(thread && thread.intent),
    draftStatus: (thread && thread.draft_status) || '',
    badge: draft ? draftBadge(draft) : { level: 'none', label: '초안 없음' },
    preview: String((thread && (thread.edited_text || thread.draft_text)) || '').slice(0, 60)
  };
}

export function countUnread(threads) {
  return (threads || []).filter((t) => t && t.ack_status === 'UNREAD' && !t.is_sample).length;
}

export function filterThreads(threads, status) {
  const rows = (threads || []).slice();
  const s = String(status || '').toUpperCase();
  if (s === 'UNREAD') return rows.filter((t) => t.ack_status === 'UNREAD' && !t.is_sample);
  if (s === 'SAMPLE') return rows.filter((t) => t.is_sample);
  if (s === 'REAL') return rows.filter((t) => !t.is_sample);
  return rows;
}

/* 새 문의가 들어왔을 때 알림을 울릴지: 샘플·과거 대화는 절대 울리지 않는다. */
export function shouldAlert(thread, seen) {
  if (!thread || thread.is_sample) return false;
  if (thread.ack_status !== 'UNREAD') return false;
  return !(seen && seen.has(String(thread.thread_id)));
}

export function alertSummary(threads) {
  const rows = (threads || []).filter((t) => t && t.ack_status === 'UNREAD' && !t.is_sample);
  if (!rows.length) return { count: 0, title: '', sub: '', rows: [] };
  return {
    count: rows.length,
    title: '💬 새 톡톡 문의 ' + rows.length + '건',
    sub: '확인하거나 답변을 보내기 전까지 이 알림은 사라지지 않습니다',
    rows
  };
}

export function simulateBody(question, orderNo) {
  return { question: String(question || '').trim(), order_no: String(orderNo || '').trim(), is_first: true };
}

export function actionBody(action, text) {
  return { action: action, text: String(text || '') };
}

export function actionMessage(body) {
  if (!body) return '처리하지 못했습니다';
  if (body.message) return body.message;
  const map = {
    copied: '복사했습니다. 파트너센터에 붙여넣어 보내세요',
    sent: '톡톡으로 보냈습니다',
    discarded: '초안을 버렸습니다',
    regenerated: '초안을 다시 만들었습니다'
  };
  return map[body.status] || '처리했습니다';
}

function base(syncUrl) {
  return String(syncUrl || '').replace(/\/+$/, '');
}

async function call(opts, path, init) {
  const o = opts || {};
  const url = base(o.syncUrl);
  if (!url) return { ok: false, status: 0, code: 'no_sync_url', message: '서버 주소가 설정되지 않았습니다(assets/config.js)' };
  const doFetch = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { ok: false, status: 0, code: 'no_fetch', message: '이 브라우저에서는 실행할 수 없습니다' };
  const headers = { 'Content-Type': 'application/json' };
  if (o.token) headers.Authorization = 'Bearer ' + o.token;
  let res = null;
  try {
    res = await doFetch(url + path, Object.assign({ headers }, init || {}));
  } catch (e) {
    return { ok: false, status: 0, code: 'network', message: '서버에 연결하지 못했습니다' };
  }
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  const ok = Boolean(res.ok && body && body.ok !== false);
  return {
    ok,
    status: res.status,
    code: (body && body.code) || '',
    message: (body && body.message) || (ok ? '' : errorText(res.status)),
    body: body || {}
  };
}

export function errorText(status) {
  if (status === 401) return '로그인이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요';
  if (status === 403) return '톡톡 응대 권한이 없습니다. 관리자에게 요청하세요';
  if (status === 409) return '지금 상태로는 할 수 없습니다. 새로고침 후 다시 시도해 주세요';
  if (status === 503) return '서버에서 톡톡 AI 기능이 지금 꺼져 있습니다';
  if (status === 502) return 'AI 응답을 받지 못했습니다. 잠시 후 다시 시도해 주세요';
  if (status === 504 || status === 0) return '서버 응답이 없습니다. 잠시 후 다시 시도해 주세요';
  return status ? '실패했습니다 (HTTP ' + status + ')' : '실패했습니다';
}

export function fetchThreads(opts, status) {
  const q = status ? '?status=' + encodeURIComponent(status) + '&limit=100' : '?limit=100';
  return call(opts, '/wms/talktalk/threads' + q, { method: 'GET' });
}

export function fetchThread(opts, threadId) {
  return call(opts, '/wms/talktalk/threads/' + encodeURIComponent(threadId), { method: 'GET' });
}

export function ackThread(opts, threadId) {
  return call(opts, '/wms/talktalk/threads/' + encodeURIComponent(threadId) + '/ack', { method: 'POST', body: '{}' });
}

export function makeThreadDraft(opts, threadId) {
  return call(opts, '/wms/talktalk/threads/' + encodeURIComponent(threadId) + '/draft', { method: 'POST', body: '{}' });
}

export function simulate(opts, question, orderNo) {
  return call(opts, '/wms/talktalk/simulate', { method: 'POST', body: JSON.stringify(simulateBody(question, orderNo)) });
}

export function draftAction(opts, draftId, action, text) {
  return call(opts, '/wms/talktalk/drafts/' + encodeURIComponent(draftId) + '/action',
    { method: 'POST', body: JSON.stringify(actionBody(action, text)) });
}

export function seedSamples(opts, count) {
  return call(opts, '/wms/talktalk/seed-samples', { method: 'POST', body: JSON.stringify({ count: count || 6 }) });
}

export function fetchStatus(opts) {
  return call(opts, '/wms/talktalk/status', { method: 'GET' });
}
