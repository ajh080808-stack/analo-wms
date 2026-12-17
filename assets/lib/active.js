/* 출고 활성 목록 규칙 (일일 자동 마감)

   1) 송장번호가 등록된 건
      - 등록한 날짜(KST)가 오늘이면 활성 목록에 보인다.
      - 날짜가 바뀌면(자정 이후) 검수 완료 여부와 상관없이 활성 목록에서 빠지고
        '지난 송장'과 '내역'에 남는다. DB 행은 지우지 않는다.
      - 당일 목록 마감(archived_at)을 하면 그날 안이라도 활성 목록에서 빠진다.

   2) 송장번호가 없는 미발송 주문
      - 예: 전날 19시 수거 이후에 들어온 주문. 아직 송장번호가 없으므로
        날짜가 지나도 활성 목록에 계속 남는다. 송장번호가 붙으면 1) 규칙으로 넘어간다.

   송장번호 판정: 운송장번호는 숫자 8~14자리다(로젠/CJ/우체국 등).
   비어 있거나 그 형식이 아니면(임시·미등록) 미발송 주문으로 본다.
   DB 쪽(supabase/migrations/003_day_close.sql)도 같은 규칙을 쓴다. */

const KST_ZONE = 'Asia/Seoul';
const TRACKING_RE = /^[0-9]{8,14}$/;
let kstFormat = null;

function kstFallback(d) {
  /* Intl 시간대를 못 쓰는 환경: UTC+9 로 계산 */
  const t = new Date(d.getTime() + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return t.getUTCFullYear() + '-' + p(t.getUTCMonth() + 1) + '-' + p(t.getUTCDate());
}

/* 값(없으면 지금)의 한국 시간 날짜 YYYY-MM-DD */
export function kstDateKey(value) {
  const d = value ? new Date(value) : new Date();
  if (isNaN(d.getTime())) return '';
  try {
    if (!kstFormat) {
      kstFormat = new Intl.DateTimeFormat('en-US', {
        timeZone: KST_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
      });
    }
    const parts = kstFormat.formatToParts(d);
    const pick = (type) => {
      for (let i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
      return '';
    };
    const y = pick('year');
    const m = pick('month');
    const day = pick('day');
    if (y && m && day) return y + '-' + m + '-' + day;
  } catch (e) { /* 아래 계산으로 */ }
  return kstFallback(d);
}

export function normalizedTracking(value) {
  return String(value == null ? '' : value).replace(/[\s-]/g, '');
}

/* 운송장번호가 아직 없는(미발송) 주문인가
   ※ 화면 분류(송장 대기 / 검수 가능)는 needsTracking 을 쓴다.
     이 함수는 '번호가 비어 있는가'만 본다(일일 마감·스캔 가드 등에서 그대로 쓴다). */
export function isTrackingMissing(shipment) {
  if (!shipment) return false;
  if (shipment.awaiting_tracking === true) return true;
  return !TRACKING_RE.test(normalizedTracking(shipment.tracking_no));
}

/* 송장번호가 아직 없는 에이블리 수동 주문(store_id 가 ABLY% 로 시작).
   · 목록 행·상세 티켓의 송장번호 자리에 '송장 미발급' 대신 '에이블리' 로 표시한다.
   · 송장번호 없이 '수동 출고 완료 (바코드 없이)'로 마감할 수 있다(네이버·카페24 등 다른 송장 대기 주문은 기존 규칙 유지).
   · DB 의 tracking_no 는 NULL · awaiting_tracking = true 로 두고, 출고 완료 때 wms_complete_shipment(마이그레이션 010)가
     shipment_id 로 찾아 awaiting_tracking = false 로 정리한다. */
export function isAblyManualOrder(shipment) {
  if (!shipment) return false;
  const storeId = String(shipment.store_id == null ? '' : shipment.store_id).trim().toLowerCase();
  if (!storeId.startsWith('ably')) return false;
  return isTrackingMissing(shipment);
}

/* 로젠 송장을 뽑아 '포장 대기'로 넘긴 에이블리 수동 주문.
   · 대상: store_id ABLY% + 송장번호 없음 + awaiting_tracking = false + 아직 출고 전.
   · 목록에서는 '송장 대기'가 아니라 '검수 가능'으로 보이고, 로젠 엑셀 대상에서는 빠진다
     (로젠에 두 번 등록되지 않게). 송장번호 자리는 계속 '에이블리'.
   · 포장이 끝나면 '수동 출고 완료 (바코드 없이)'로 마감한다(DB 010). */
export function isAblyPackingReady(shipment) {
  if (!shipment) return false;
  if (isDone(shipment)) return false;
  if (!isAblyManualOrder(shipment)) return false;
  return shipment.awaiting_tracking === false;
}

/* 에이블리 수동 주문이 '송장 출력 완료(포장 대기)'로 넘어간 상태인가 — 송장번호를 적었든 안 적었든.
   화면 배지를 '송장 대기'가 아니라 '검수 가능'으로 보여 줄 때 쓴다. */
export function isAblyTrackingIssued(shipment) {
  if (!shipment) return false;
  if (isDone(shipment)) return false;
  const storeId = String(shipment.store_id == null ? '' : shipment.store_id).trim().toLowerCase();
  if (!storeId.startsWith('ably')) return false;
  return shipment.awaiting_tracking === false;
}

/* 아직 '포장 대기로 넘기기'를 누르지 않은 에이블리 수동 주문.
   티켓의 송장번호 입력칸 + '포장 대기로 넘기기' 버튼 노출 조건이다. */
export function isAblyPackingWaiting(shipment) {
  if (!shipment) return false;
  if (isDone(shipment)) return false;
  if (!isAblyManualOrder(shipment)) return false;
  return shipment.awaiting_tracking === true;
}

/* 목록에서 '송장 대기'로 남는 주문인가.
   포장 대기로 넘긴 에이블리 주문은 송장번호가 비어 있어도 송장 대기가 아니다. */
export function needsTracking(shipment) {
  if (!shipment) return false;
  return isTrackingMissing(shipment) && !isAblyPackingReady(shipment);
}

/* 'today' 오늘 등록 · 'past' 지난 날짜 · 'closed' 목록 마감 · 'untracked' 송장 미등록 */
export function dayState(shipment, today) {
  const day = today || kstDateKey();
  if (!shipment) return 'closed';
  if (isTrackingMissing(shipment)) return 'untracked';
  if (shipment.archived_at) return 'closed';
  if (kstDateKey(shipment.created_at) === day) return 'today';
  return 'past';
}

export function isActiveToday(shipment, today) {
  const state = dayState(shipment, today);
  return state === 'today' || state === 'untracked';
}

function isDone(shipment) {
  return String(shipment.status) === 'completed';
}

/* 화면에 쓰는 네 갈래 목록.
   todayOpen  오늘 대기 · todayDone 오늘 완료
   todayClosed 오늘 목록에서 내려간 대기 건(마감 취소용)
   pastOpen   지난 날짜에 남은 미완료 · pastDone 지난 날짜 완료(내역에서 봄) */
export function splitShipments(list, today) {
  const day = today || kstDateKey();
  const out = { day: day, todayOpen: [], todayDone: [], todayClosed: [], pastOpen: [], pastDone: [] };
  (list || []).forEach((s) => {
    if (!s) return;
    const state = dayState(s, day);
    const done = isDone(s);

    if (state === 'untracked') {
      /* 미발송 주문은 날짜와 상관없이 남는다. 끝난 건 오늘 끝난 것만 오늘 목록에 */
      if (!done) { out.todayOpen.push(s); return; }
      if (kstDateKey(s.completed_at || s.created_at) === day) out.todayDone.push(s);
      else out.pastDone.push(s);
      return;
    }

    if (state === 'today') {
      if (done) out.todayDone.push(s);
      else out.todayOpen.push(s);
      return;
    }

    /* past / closed */
    if (!done) {
      if (state === 'closed' && kstDateKey(s.created_at) === day) out.todayClosed.push(s);
      out.pastOpen.push(s);
    } else {
      out.pastDone.push(s);
    }
  });
  return out;
}
