/* 송장 등록 및 발송처리 규칙 검증 (DB·서버 없이)
   대상 판정(canDispatch) · 송장번호 정리 · 서버 응답 → 화면 문구 · fetch 요청 모양.
   실제 네이버/카페24로는 아무 것도 보내지 않는다(fetch 를 가짜로 바꾼다). */

const {
  dispatchPlatform, dispatchChannelLabel, normalizeTrackingInput, isValidTracking,
  canDispatch, dispatchErrorMessage, postDispatch
} = await import('../assets/lib/dispatch.js');
const { readFileSync } = await import('node:fs');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 채널 판정 ---------- */
const naver = { shipment_id: 1, store_id: 'NAVER_MAIN', status: 'pending', awaiting_tracking: true, tracking_no: null };
const cafe = { shipment_id: 2, store_id: 'CAFE24_MAIN', status: 'pending', awaiting_tracking: true, tracking_no: null };
const ably = { shipment_id: 3, store_id: 'ABLY_MANUAL', status: 'pending', awaiting_tracking: true, tracking_no: null };

check(dispatchPlatform(naver) === 'NAVER', 'NAVER_MAIN → NAVER');
check(dispatchPlatform(cafe) === 'CAFE24', 'CAFE24_MAIN → CAFE24');
check(dispatchPlatform(ably) === '', '에이블리 수동 주문은 대상 아님');
check(dispatchPlatform({ store_id: ' naver_lower ' }) === 'NAVER', '대소문자·공백 무시');
check(dispatchPlatform(null) === '', 'null 안전');
check(dispatchChannelLabel(naver) === '네이버' && dispatchChannelLabel(cafe) === '카페24', '표시 이름');

/* ---------- 2. 송장번호 정리 ---------- */
check(normalizeTrackingInput('4582-7096-442') === '45827096442', '하이픈 제거');
check(normalizeTrackingInput('  45827096442\r\n') === '45827096442', '공백·개행(스캐너 Enter) 제거');
check(normalizeTrackingInput(null) === '', 'null → 빈 문자열');
check(isValidTracking('45827096442') === true, '11자리 통과');
check(isValidTracking('4582-7096-442') === true, '하이픈 있어도 통과');
check(isValidTracking('1234567') === false, '7자리 거절');
check(isValidTracking('123456789012345') === false, '15자리(IMEI) 거절');
check(isValidTracking('4582709644a') === false, '영문 섞임 거절');
check(isValidTracking('') === false, '빈 값 거절');

/* ---------- 3. 대상 판정 ---------- */
check(canDispatch(naver, true) === true, '송장 대기 네이버 + 권한 → 대상');
check(canDispatch(cafe, true) === true, '송장 대기 카페24 + 권한 → 대상');
check(canDispatch(naver, false) === false, '권한 없으면 대상 아님');
check(canDispatch(ably, true) === false, '에이블리는 이 기능 대상 아님');
check(canDispatch({ ...naver, awaiting_tracking: false }, true) === false, '포장 대기(awaiting false)는 대상 아님');
check(canDispatch({ ...naver, status: 'completed' }, true) === false, '출고 완료는 대상 아님');
check(canDispatch({ ...naver, tracking_no: '45827096442' }, true) === false, '이미 송장번호가 있으면 대상 아님');
check(canDispatch({ ...naver, store_id: 'COUPANG_MAIN' }, true) === false, '쿠팡은 대상 아님');
check(canDispatch(null, true) === false, 'null 안전');

/* ---------- 4. 서버 응답 → 문구 ---------- */
check(dispatchErrorMessage(502, { message: '구매자가 취소한 주문입니다' }) === '구매자가 취소한 주문입니다', '서버 사유 우선');
check(dispatchErrorMessage(401, null).indexOf('로그인') >= 0, '401 → 로그인 만료 안내');
check(dispatchErrorMessage(403, null).indexOf('권한') >= 0, '403 → 권한 안내');
check(dispatchErrorMessage(409, null).indexOf('새로고침') >= 0, '409 → 새로고침 안내');
check(dispatchErrorMessage(503, null).indexOf('꺼져') >= 0, '503 → 기능 꺼짐 안내');
check(dispatchErrorMessage(0, null).indexOf('연결') >= 0, '연결 실패 안내');

/* ---------- 5. postDispatch 요청 모양 ---------- */
let captured = null;
const fakeFetch = async (url, init) => {
  captured = { url, init };
  return { ok: true, status: 200, json: async () => ({ ok: true, code: 'ok', message: '네이버 발송처리 완료! 검수 가능으로 이동했습니다' }) };
};

const okRes = await postDispatch({
  syncUrl: 'https://sync.analo.kr/',
  token: 'tok-1',
  shipmentId: 77,
  trackingNo: '4582-7096-442',
  fetchImpl: fakeFetch
});
check(okRes.ok === true, '200 + ok:true → 성공');
check(captured.url === 'https://sync.analo.kr/wms/dispatch', '주소 조립(끝 슬래시 제거)', captured.url);
check(captured.init.method === 'POST', 'POST');
check(captured.init.headers.Authorization === 'Bearer tok-1', 'Authorization 헤더');
check(JSON.parse(captured.init.body).shipment_id === 77, 'shipment_id 숫자');
check(JSON.parse(captured.init.body).tracking_no === '45827096442', '송장번호 정리해서 전송');

const failFetch = async () => ({
  ok: false, status: 502,
  json: async () => ({ ok: false, code: 'naver_rejected', refusal_code: 'canceled', message: '네이버가 발송처리를 거절했습니다 - 취소된 주문' })
});
const failRes = await postDispatch({ syncUrl: 'https://sync.analo.kr', token: 't', shipmentId: 1, trackingNo: '45827096442', fetchImpl: failFetch });
check(failRes.ok === false && failRes.status === 502 && failRes.code === 'naver_rejected', '실패 응답 그대로 전달', failRes);
check(failRes.refusal_code === 'canceled', '서버 refusal_code 전달', failRes.refusal_code);

const netFail = await postDispatch({
  syncUrl: 'https://sync.analo.kr', token: 't', shipmentId: 1, trackingNo: '45827096442',
  fetchImpl: async () => { throw new Error('offline'); }
});
check(netFail.ok === false && netFail.code === 'network', '네트워크 오류 → network', netFail);

const noUrl = await postDispatch({ syncUrl: '', shipmentId: 1, trackingNo: '45827096442', fetchImpl: fakeFetch });
check(noUrl.ok === false && noUrl.code === 'no_sync_url', '서버 주소 없으면 실행하지 않음');

/* ---------- 6. refusal_code → 경고 등급 (2026-12-19: 문자열 매칭 폐지) ---------- */
{
  const sa = await import('../assets/lib/salealert.js');
  check(failRes.refusal_code === 'canceled' && sa.dispatchRefusalGrade(failRes.refusal_code) === 'discard',
    'canceled → 빨간 폐기 경고');
  check(sa.dispatchRefusalGrade('returned') === 'discard', 'returned → 빨간 폐기 경고');
  check(sa.dispatchRefusalGrade('partial_canceled') === 'partial', 'partial_canceled → 부분취소 안내');
  check(sa.dispatchRefusalGrade('payment_waiting') === 'hold', 'payment_waiting → 일반 보류(폐기 금지)');
  check(sa.dispatchRefusalGrade('not_confirmed') === 'hold', 'not_confirmed → 일반 보류');
  check(sa.dispatchRefusalGrade('exchange') === 'hold' && sa.dispatchRefusalGrade('claim') === 'hold' && sa.dispatchRefusalGrade('error') === 'hold',
    'exchange·claim·error → 일반 보류');
  check(sa.dispatchRefusalGrade(netFail.code) === '' && sa.dispatchRefusalGrade('') === '', '네트워크 오류·빈 값에는 경고 없음');
  check(sa.refusalWarning('canceled').title === '🚫 이미 취소된 주문입니다!', '빨간 경고 제목');
  check(sa.refusalWarning('canceled').sub === '포장하지 말고 송장을 폐기하세요', '빨간 경고 안내');
  check(sa.refusalWarning('payment_waiting').sub.includes('폐기하지 말고'), '입금 대기 안내(폐기 금지)');
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  check(appSrc.includes('dispatchRefusalGrade(refusalCode)')
    && appSrc.includes('showDispatchRefusal(ship, message, refusal)')
    && !appSrc.includes('dispatchRefusalKind('),
    'app.js: refusal_code 로만 경고 모달');
}

console.log(failed ? '\nFAILED ' + failed : '\nALL PASS');
process.exit(failed ? 1 : 0);
