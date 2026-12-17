/* 자동 발주확인 · 자동 취소승인 봇 패널과 PC 데스크톱 알림 규칙

   화면(app.js)과 테스트가 같이 쓰는 순수 함수만 둔다(DOM/localStorage 접근 없음).
   서버(analo-sync) 20초 봇이 bot_action_logs 에 남긴 결과를 읽어 보여 주고,
   새로 들어온 주문(shipments)·새 처리 내역(bot_action_logs)을 알림 문구로 바꾼다. */

export const BOT_DEFAULTS = {
  auto_confirm_enabled: false,
  auto_cancel_enabled: false,
  ntfy_enabled: true
};

const ACTION_LABEL = {
  AUTO_CONFIRM: '발주확인',
  AUTO_CANCEL: '취소승인',
  AUTO_CANCEL_SKIPPED: '취소보류',
  ERROR: '오류'
};

const RESULT_LABEL = {
  SUCCESS: '성공',
  SKIPPED: '보류',
  FAILED: '재시도 대기',
  FAILED_PERMANENT: '실패',
  IN_PROGRESS: '처리중'
};

const RESULT_KIND = {
  SUCCESS: 'ok',
  SKIPPED: 'warn',
  FAILED: 'warn',
  FAILED_PERMANENT: 'bad',
  IN_PROGRESS: 'wait'
};

export function botSettingsWithDefaults(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  return {
    id: 1,
    auto_confirm_enabled: s.auto_confirm_enabled === true,
    auto_cancel_enabled: s.auto_cancel_enabled === true,
    // ntfy_enabled 의 기본값은 true(명시적으로 false 일 때만 끔)
    ntfy_enabled: s.ntfy_enabled === false ? false : true,
    updated_at: s.updated_at || null
  };
}

export function botActionLabel(type) {
  return ACTION_LABEL[type] || String(type || '처리');
}

export function botResultLabel(status) {
  return RESULT_LABEL[status] || String(status || '');
}

export function botResultKind(status) {
  return RESULT_KIND[status] || 'wait';
}

/* productOrderId 끝 5자리(주문번호 끝자리 표기용) */
export function botOrderTail(pid) {
  const s = String(pid == null ? '' : pid).trim();
  return s ? s.slice(-5) : '';
}

/* 접힌 헤더에 보여 줄 한 줄 요약: "발주 ON · 취소 OFF · 알림 ON" */
export function botSummary(settings) {
  const s = botSettingsWithDefaults(settings);
  return '발주 ' + (s.auto_confirm_enabled ? 'ON' : 'OFF')
    + ' · 취소 ' + (s.auto_cancel_enabled ? 'ON' : 'OFF')
    + ' · 알림 ' + (s.ntfy_enabled ? 'ON' : 'OFF');
}

/* 오늘(KST) 자동 발주 / 자동 취소 성공 건수 */
export function countTodayBotActions(logs, today, dayOf) {
  let confirm = 0;
  let cancel = 0;
  (logs || []).forEach((l) => {
    if (!l) return;
    const day = dayOf ? dayOf(l.created_at) : '';
    if (today && day !== today) return;
    if (l.action_type === 'AUTO_CONFIRM' && l.status === 'SUCCESS') confirm += 1;
    if (l.action_type === 'AUTO_CANCEL' && l.status === 'SUCCESS') cancel += 1;
  });
  return { confirm: confirm, cancel: cancel };
}

export function sortBotLogsDesc(logs) {
  return (logs || []).slice().sort((a, b) => {
    const ai = Number(a && a.id) || 0;
    const bi = Number(b && b.id) || 0;
    if (ai !== bi) return bi - ai;
    const at = a && a.created_at ? Date.parse(a.created_at) : 0;
    const bt = b && b.created_at ? Date.parse(b.created_at) : 0;
    return bt - at;
  });
}

export function maxBotLogId(logs) {
  let max = 0;
  (logs || []).forEach((l) => {
    const id = Number(l && l.id) || 0;
    if (id > max) max = id;
  });
  return max;
}

export function maxShipmentId(shipments) {
  let max = 0;
  (shipments || []).forEach((s) => {
    const id = Number(s && s.shipment_id) || 0;
    if (id > max) max = id;
  });
  return max;
}

/* 기준선(lastSeenId) 보다 새로 들어온 로그만. 첫 로드에는 쓰지 않는다(알림 폭탄 방지). */
export function pickFreshBotLogs(logs, lastSeenId) {
  const seen = Number(lastSeenId) || 0;
  return sortBotLogsDesc(logs).filter((l) => (Number(l && l.id) || 0) > seen);
}

/* 새 shipments 행(기준선보다 큰 shipment_id) */
export function pickFreshShipments(shipments, lastSeenId) {
  const seen = Number(lastSeenId) || 0;
  return (shipments || []).filter((s) => (Number(s && s.shipment_id) || 0) > seen);
}

function logDetail(l) {
  const item = String((l && l.item_summary) || '').trim();
  const tail = botOrderTail(l && l.product_order_id);
  if (item && tail) return item + ' · 주문 끝자리 ' + tail;
  return item || (tail ? '주문 끝자리 ' + tail : '');
}

/* 새 bot_action_logs → PC 데스크톱 알림 목록(모두 silent:true 로 띄운다).
   - AUTO_CANCEL_SKIPPED 보류는 가장 먼저·별도 알림(수동 확인 필요)
   - AUTO_CONFIRM / AUTO_CANCEL 성공은 한 번에 묶어 1건으로 요약
   - FAILED_PERMANENT 는 실패 알림
   IN_PROGRESS / FAILED(재시도 대기) 는 알리지 않는다. */
export function buildBotNotifications(freshLogs) {
  const logs = (freshLogs || []).filter(Boolean);
  if (!logs.length) return [];
  const out = [];
  const maxId = maxBotLogId(logs);

  const skipped = logs.filter((l) => l.action_type === 'AUTO_CANCEL_SKIPPED');
  if (skipped.length) {
    const first = skipped[0];
    const tail = botOrderTail(first.product_order_id);
    let body = String(first.message || '수동 확인 필요');
    if (tail) body = '주문번호 끝자리 ' + tail + ' · ' + body;
    if (skipped.length > 1) body += ' 외 ' + (skipped.length - 1) + '건';
    out.push({
      title: '⚠️ 자동 취소 보류 — 수동 확인 필요',
      body: body,
      tag: 'analo-skip-' + maxId,
      kind: 'skipped'
    });
  }

  const confirmed = logs.filter((l) => l.action_type === 'AUTO_CONFIRM' && l.status === 'SUCCESS');
  if (confirmed.length) {
    const first = confirmed[0];
    let body = '신규 ' + confirmed.length + '건 발주 완료';
    const detail = logDetail(first);
    if (detail) body += ' · ' + detail;
    if (confirmed.length > 1) body += ' 외 ' + (confirmed.length - 1) + '건';
    out.push({
      title: '📱 신규 발주확인 ' + confirmed.length + '건',
      body: body,
      tag: 'analo-confirm-' + maxId,
      kind: 'confirm'
    });
  }

  const cancelled = logs.filter((l) => l.action_type === 'AUTO_CANCEL' && l.status === 'SUCCESS');
  if (cancelled.length) {
    const first = cancelled[0];
    const tail = botOrderTail(first.product_order_id);
    let body = '주문번호 끝자리 ' + (tail || '-') + ' 자동 취소/환불 완료';
    if (cancelled.length > 1) body += ' 외 ' + (cancelled.length - 1) + '건';
    out.push({
      title: '🗑️ 자동 취소 승인 ' + cancelled.length + '건',
      body: body,
      tag: 'analo-cancel-' + maxId,
      kind: 'cancel'
    });
  }

  const failed = logs.filter((l) => l.status === 'FAILED_PERMANENT');
  if (failed.length) {
    const first = failed[0];
    const tail = botOrderTail(first.product_order_id);
    const what = botActionLabel(first.action_type);
    let body = what + ' 실패' + (tail ? ' · 주문 끝자리 ' + tail : '');
    const why = String(first.message || first.error_code || '').trim();
    if (why) body += ' · ' + why;
    if (failed.length > 1) body += ' 외 ' + (failed.length - 1) + '건';
    out.push({
      title: '⚠️ 자동 처리 실패 — 수동 확인 필요',
      body: body,
      tag: 'analo-fail-' + maxId,
      kind: 'failed'
    });
  }

  return out;
}

/* 새로 들어온 shipments 행 → 알림 1건. 없으면 null. */
export function buildShipmentNotification(freshShips) {
  const ships = (freshShips || []).filter(Boolean);
  if (!ships.length) return null;
  const first = ships[0];
  const who = String(first.recipient || '').trim();
  const tail = botOrderTail(first.order_no);
  let body = ships.length === 1
    ? (who || '새 주문') + (tail ? ' · 주문 끝자리 ' + tail : '')
    : (who || '새 주문') + ' 외 ' + (ships.length - 1) + '건';
  const qty = Number(first.total_qty) || 0;
  if (ships.length === 1 && qty > 0) body += ' · ' + qty + '개';
  const maxId = maxShipmentId(ships);
  return {
    title: '📦 새 주문 ' + ships.length + '건',
    body: body,
    tag: 'analo-new-order-' + maxId,
    kind: 'shipment'
  };
}
