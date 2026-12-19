/* 송장 등록 및 발송처리 (네이버 스마트스토어 · 카페24)

   현장 흐름: 로젠 송장 출력 → WMS '송장 대기' 티켓에서 송장번호 입력/스캔 → 이 모듈이
   서버(analo-sync) POST /wms/dispatch 로 보내면 서버가 쇼핑몰에 발송처리(송장 등록)하고
   WMS 행을 '검수 가능'으로 바꾼다.

   여기서 정하는 것
   - 어떤 주문이 대상인가: store_id 가 NAVER / CAFE24 로 시작, status pending,
     awaiting_tracking=true, 송장번호 없음
   - 송장번호 정리: 공백·하이픈 제거(스캐너가 Enter 로 보내는 값 그대로 받는다)
   - 서버 응답 → 화면에 보여 줄 문구

   재고·금액은 이 경로에서 절대 바뀌지 않는다(서버가 tracking_no/awaiting_tracking 만 갱신). */

export const DISPATCH_CHANNEL_LABEL = { NAVER: '네이버', CAFE24: '카페24' };

export function dispatchPlatform(shipment) {
  const store = String((shipment && shipment.store_id) || '').trim().toUpperCase();
  if (store.startsWith('NAVER')) return 'NAVER';
  if (store.startsWith('CAFE24')) return 'CAFE24';
  return '';
}

export function dispatchChannelLabel(shipment) {
  return DISPATCH_CHANNEL_LABEL[dispatchPlatform(shipment)] || '';
}

/* 입력값 정리: 하이픈·공백(스캐너가 붙이는 개행 포함) 제거 */
export function normalizeTrackingInput(value) {
  return String(value == null ? '' : value).replace(/[\s-]/g, '');
}

/* 운송장번호 형식(active.js · 서버 tracking.py 와 같은 규칙: 숫자 8~14자리) */
export function isValidTracking(value) {
  return /^[0-9]{8,14}$/.test(normalizeTrackingInput(value));
}

/* 이 티켓에 '송장 등록 및 발송처리' 입력칸을 보여 줄까 */
export function canDispatch(shipment, hasOutboundPermission) {
  if (!shipment || !hasOutboundPermission) return false;
  if (!dispatchPlatform(shipment)) return false;
  if (String(shipment.status) === 'completed') return false;
  if (shipment.awaiting_tracking !== true) return false;
  if (normalizeTrackingInput(shipment.tracking_no)) return false;
  return true;
}

/* 발송처리 실패 상태 → 화면 문구(서버가 준 문구가 있으면 그것을 쓴다) */
export function dispatchErrorMessage(status, body) {
  const fromServer = body && typeof body.message === 'string' ? body.message.trim() : '';
  if (fromServer) return fromServer;
  if (status === 401) return '로그인이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요';
  if (status === 403) return '출고 검수 권한이 없습니다. 관리자에게 요청하세요';
  if (status === 409) return '주문 상태가 이미 바뀌었습니다. 목록을 새로고침해 주세요';
  if (status === 503) return '서버에서 발송처리 기능이 지금 꺼져 있습니다';
  if (status === 502) return '쇼핑몰이 발송처리를 거절했습니다. 잠시 후 다시 시도해 주세요';
  return status ? '발송처리에 실패했습니다 (HTTP ' + status + ')' : '서버에 연결하지 못했습니다';
}

/* 서버 호출 1회. 반환 { ok, status, code, message, body } */
export async function postDispatch(opts) {
  const o = opts || {};
  const base = String(o.syncUrl || '').replace(/\/+$/, '');
  if (!base) {
    return { ok: false, status: 0, code: 'no_sync_url', message: '서버 주소가 설정되지 않았습니다(assets/config.js)' };
  }
  const doFetch = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { ok: false, status: 0, code: 'no_fetch', message: '이 브라우저에서는 실행할 수 없습니다' };
  const headers = { 'Content-Type': 'application/json' };
  if (o.token) headers.Authorization = 'Bearer ' + o.token;
  let res = null;
  try {
    res = await doFetch(base + '/wms/dispatch', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        shipment_id: Number(o.shipmentId),
        tracking_no: normalizeTrackingInput(o.trackingNo)
      })
    });
  } catch (e) {
    return { ok: false, status: 0, code: 'network', message: '서버에 연결하지 못했습니다. 네트워크를 확인해 주세요' };
  }
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  const ok = !!res.ok && !!body && body.ok === true;
  if (ok) {
    return {
      ok: true,
      status: res.status,
      code: (body && body.code) || 'ok',
      message: (body && body.message) || '발송처리 완료',
      body: body
    };
  }
  return {
    ok: false,
    status: res.status,
    code: (body && body.code) || 'http_' + res.status,
    message: dispatchErrorMessage(res.status, body),
    /* 서버가 구조화해 내려준 거절 종류(canceled/returned/partial_canceled/payment_waiting/
       not_confirmed/exchange/claim/error). 화면은 이 코드로만 경고 등급을 고른다. */
    refusal_code: (body && body.refusal_code) || '',
    body: body
  };
}
