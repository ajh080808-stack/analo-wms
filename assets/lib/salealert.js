/* 팔렸습니다! 알림 — 확인 버튼을 누르기 전까지 사라지지 않는 큰 배너

   화면(app.js)과 테스트가 같이 쓰는 순수 함수만 둔다(DOM·localStorage 접근 없음).
   - 새로 들어온 주문(shipments) → '팔렸습니다' 알림
   - 자동 발주확인(AUTO_CONFIRM 성공) → 같은 주문 알림이 있으면 '발주확인 완료' 표시만,
     없으면 '팔렸습니다' 알림 1건
   - 자동 취소승인(AUTO_CANCEL 성공) · 취소보류(AUTO_CANCEL_SKIPPED) · 실패(FAILED_PERMANENT)
     → 확인 전까지 남는 알림(색 구분)
   - 발송처리 거절 사유(refusal_code) 등급 판정 → 빨간 폐기 경고 / 부분취소 / 일반 보류 문구

   알림은 '확인'을 누르기 전에는 지우지 않는다. 자동으로 사라지는 타이머는 두지 않는다. */

import { channelBadge } from './channel.js';
import { itemBelongsToShipment } from './store.js';
import { formatProductName } from './stockname.js';

export const SALE_ALERT_MAX = 30;          // 화면에 쌓아 두는 최대 건수(넘치면 오래된 것부터)
export const SALE_SOUND_NONE = '';         // 알림 종류별 색 구분용 키

/* 알림 종류 → 화면 문구/색 */
const KIND_META = {
  sale: { label: '팔렸습니다', color: 'sale' },
  cancel: { label: '취소승인', color: 'cancel' },
  skip: { label: '취소보류', color: 'skip' },
  failed: { label: '처리실패', color: 'failed' },
  refused: { label: '취소된 주문', color: 'failed' },
  partial: { label: '부분 취소 확인', color: 'skip' },
  held: { label: '발송처리 보류', color: 'skip' }
};

export function alertKindLabel(kind) {
  return (KIND_META[kind] || KIND_META.sale).label;
}
export function alertKindColor(kind) {
  return (KIND_META[kind] || KIND_META.sale).color;
}
/* 새 주문(팔렸습니다) 계열인가 — 탭 제목 '새 주문 N건' 의 N */
export function isSaleKind(kind) {
  return kind === 'sale';
}

function text(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

/* 주문번호 끝자리(기본 5자리).
   숫자 주문번호는 끝 5자리만 보여 주고, 숫자가 5자리보다 적은 짧은 번호(카페24 'ORD-901' 등)는
   가운데를 잘라 'RD-901' 처럼 보이지 않도록 있는 그대로 보여 준다. */
export function orderTailOf(value) {
  const s = text(value);
  if (!s) return '';
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length >= 5) return digits.slice(-5);
  return s;
}

function productsBySku(products) {
  const map = new Map();
  (products || []).forEach((p) => { if (p && p.sku) map.set(String(p.sku), p); });
  return map;
}

function itemsOfShipment(ship, items) {
  return (items || [])
    .filter((it) => itemBelongsToShipment(it, ship))
    .sort((a, b) => (Number(a && a.id) || 0) - (Number(b && b.id) || 0));
}

/* 한 주문의 품목 이름: '아이폰 6S 스페이스 그레이 64GB' / 여러 건이면 '… 외 2건' */
export function shipmentItemLabel(ship, items, products) {
  const rows = itemsOfShipment(ship, items);
  if (!rows.length) return '';
  const map = productsBySku(products);
  const names = rows.map((it) => {
    if (!it.sku) return text(it.clean_item_name || it.raw_item_name);
    const hit = map.get(String(it.sku));
    return formatProductName((hit && hit.name) || it.clean_item_name || it.raw_item_name || '');
  }).filter(Boolean);
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  const first = names[0];
  const rest = names.length - 1;
  return first + ' 외 ' + rest + '건';
}

export function shipmentQty(ship, items) {
  const rows = itemsOfShipment(ship, items || []);
  const sum = rows.reduce((a, b) => a + (Number(b.required_qty) || 0), 0);
  if (sum > 0) return sum;
  return Number(ship && ship.total_qty) || 0;
}

function alertTime(ship, fallback) {
  const raw = (ship && (ship.created_at || ship.updated_at)) || fallback || '';
  const d = raw ? new Date(raw) : null;
  if (!d || isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return hh + ':' + mm;
}

/* 새 shipments → 알림 목록. key 는 'ship:<shipment_id>' 로 중복을 막는다. */
export function shipmentsToAlerts(ships, items, products, nowIso) {
  return (ships || []).filter(Boolean).map((ship) => {
    const badge = channelBadge(ship);
    const tail = orderTailOf(ship.order_no);
    return {
      key: 'ship:' + String(ship.shipment_id == null ? (ship.order_no || '') : ship.shipment_id),
      kind: 'sale',
      color: 'sale',
      at: alertTime(ship, nowIso),
      channelKey: badge ? badge.key : '',
      channelLabel: badge ? badge.label : '',
      recipient: text(ship.recipient),
      orderTail: tail,
      itemLabel: shipmentItemLabel(ship, items, products),
      qty: shipmentQty(ship, items),
      note: '',
      confirmed: false,
      source: 'shipment'
    };
  });
}

/* 새 bot_action_logs → 알림 목록.
   - AUTO_CONFIRM 성공: orderTail 로 같은 주문 알림을 찾아 '발주확인 완료' 로 합친다(중복 알림 방지).
   - AUTO_CANCEL 성공: kind 'cancel'
   - AUTO_CANCEL_SKIPPED: kind 'skip'
   - FAILED_PERMANENT: kind 'failed'
   - IN_PROGRESS · FAILED(재시도 대기) 는 알리지 않는다. */
export function logsToAlerts(logs, nowIso) {
  const out = [];
  (logs || []).forEach((l) => {
    if (!l) return;
    const type = String(l.action_type || '');
    const status = String(l.status || '');
    const tail = orderTailOf(l.order_no || l.product_order_id);
    const base = {
      key: 'log:' + String(l.id == null ? '' : l.id),
      logId: Number(l.id) || 0,
      at: alertTime({ created_at: l.created_at }, nowIso),
      channelKey: '',
      channelLabel: '',
      recipient: '',
      orderTail: tail,
      itemLabel: text(l.item_summary),
      qty: 0,
      note: '',
      confirmed: false,
      source: 'log'
    };
    if (type === 'AUTO_CONFIRM' && status === 'SUCCESS') {
      out.push(Object.assign({}, base, { kind: 'sale', color: 'sale', note: '발주확인 완료', autoConfirm: true }));
      return;
    }
    if (type === 'AUTO_CANCEL' && status === 'SUCCESS') {
      out.push(Object.assign({}, base, { kind: 'cancel', color: 'cancel', note: '자동 취소승인 완료' }));
      return;
    }
    if (type === 'AUTO_CANCEL_SKIPPED') {
      out.push(Object.assign({}, base, {
        kind: 'skip', color: 'skip',
        note: text(l.message) || '수동 확인 필요'
      }));
      return;
    }
    if (status === 'FAILED_PERMANENT') {
      out.push(Object.assign({}, base, {
        kind: 'failed', color: 'failed',
        note: text(l.message) || text(l.error_code) || '수동 확인 필요'
      }));
    }
  });
  return out;
}

/* 알림 1건이 기존 목록과 같은 건인가(중복 방지 키):
   - key 가 같으면 같은 건
   - 'sale' 계열은 주문 끝자리가 같으면 같은 주문(새 주문 알림 + 발주확인 알림이 겹치지 않게) */
function sameAlert(a, b) {
  if (!a || !b) return false;
  if (a.key && b.key && a.key === b.key) return true;
  if (a.kind === 'sale' && b.kind === 'sale' && a.orderTail && a.orderTail === b.orderTail) return true;
  return false;
}

/* 기존 목록 + 새 알림 → 새 목록(확인한 건은 그대로 두고, 중복은 합친다).
   - 같은 주문이 이미 '팔렸습니다' 로 떠 있으면 발주확인 알림은 새 줄을 만들지 않고
     그 줄에 '발주확인 완료' 표시만 붙인다. */
export function mergeAlerts(existing, incoming, max) {
  const list = (existing || []).map((a) => Object.assign({}, a));
  const cap = Number(max) > 0 ? Number(max) : SALE_ALERT_MAX;
  (incoming || []).forEach((inc) => {
    if (!inc) return;
    const hit = list.find((a) => sameAlert(a, inc));
    if (hit) {
      if (inc.autoConfirm && hit.kind === 'sale' && !hit.autoConfirmed) {
        hit.autoConfirmed = true;
        if (!hit.note) hit.note = '발주확인 완료';
      }
      return;
    }
    list.push(Object.assign({}, inc, {
      color: inc.color || alertKindColor(inc.kind),
      confirmed: false
    }));
  });
  /* 오래된 것부터 자른다(최근 알림이 남게). */
  if (list.length > cap) return list.slice(list.length - cap);
  return list;
}

/* 확인(ack): key 1건 또는 전부 */
export function ackAlert(list, key) {
  return (list || []).filter((a) => String(a.key) !== String(key));
}
export function unconfirmed(list) {
  return (list || []).filter(Boolean);
}
export function saleCount(list) {
  return (list || []).filter((a) => a && isSaleKind(a.kind)).length;
}

/* 배너 머리글: '🎉 팔렸습니다!' · '🎉 3건 팔렸습니다!' */
export function alertHeadline(list) {
  const n = saleCount(list);
  const total = (list || []).length;
  if (n > 0) {
    return {
      title: n === 1 ? '🎉 팔렸습니다!' : '🎉 ' + n + '건 팔렸습니다!',
      sub: total > n
        ? '새 주문 ' + n + '건 · 확인할 알림 ' + (total - n) + '건 — 확인을 누를 때까지 사라지지 않습니다'
        : '확인을 누를 때까지 이 알림은 사라지지 않습니다'
    };
  }
  return {
    title: '🔔 확인이 필요합니다',
    sub: total + '건 — 확인을 누를 때까지 사라지지 않습니다'
  };
}

/* 브라우저 탭 제목: 미확인 알림이 있으면 [🔔 새 주문 N건!] base, 없으면 base 그대로 */
export function tabTitle(list, base) {
  const title = base || 'analo 입출고 검수';
  const total = (list || []).length;
  if (!total) return title;
  const n = saleCount(list);
  if (n > 0) return '[🔔 새 주문 ' + n + '건!] ' + title;
  return '[🔔 확인 필요 ' + total + '건] ' + title;
}

/* 알림 1건의 한 줄 요약(PC 데스크톱 알림 본문에도 쓴다) */
export function alertLine(a) {
  if (!a) return '';
  const bits = [];
  if (a.recipient) bits.push(a.recipient);
  if (a.itemLabel) bits.push(a.itemLabel);
  if (a.qty > 0) bits.push(a.qty + '개');
  if (a.orderTail) bits.push('주문 끝자리 ' + a.orderTail);
  return bits.join(' · ');
}

/* ---------------- 발송처리 거절(refusal_code) → 경고 등급 ----------------
   2026-12-19 사고: 서버 안내문에 들어 있던 '취소'라는 글자만 보고 WMS 가 '취소된 주문 → 송장 폐기'라는
   빨간 경고를 띄웠다. 이제는 문자열을 읽지 않고 서버(analo-sync /wms/dispatch)가 내려준
   구조화된 refusal_code 하나만 본다.
     canceled · returned                     → 'discard' : 빨간 '송장 폐기' 모달
     partial_canceled                        → 'partial' : 부분 취소 안내(전체 폐기 금지)
     payment_waiting · not_confirmed ·
     exchange · claim · error                → 'hold'    : 일반 보류 알림(폐기 금지, 상태 확인 후 재시도)
     그 밖(빈 값·모르는 값)                  → ''        : 경고 없음(일반 오류·일시 장애) */

export const DISPATCH_REFUSAL_CODES = [
  'canceled', 'returned', 'partial_canceled', 'payment_waiting',
  'not_confirmed', 'exchange', 'claim', 'error'
];

export function dispatchRefusalGrade(code) {
  const c = text(code);
  if (c === 'canceled' || c === 'returned') return 'discard';
  if (c === 'partial_canceled') return 'partial';
  if (c === 'payment_waiting' || c === 'not_confirmed' || c === 'exchange' || c === 'claim' || c === 'error') return 'hold';
  return '';
}

/* refusal_code → 모달 문구. 모르는 코드면 null */
export function refusalWarning(code) {
  const c = text(code);
  const grade = dispatchRefusalGrade(c);
  if (!grade) return null;
  if (c === 'returned') {
    return {
      grade, kind: 'refused', color: 'failed', alertText: '포장하지 말고 송장을 폐기하세요',
      title: '🚫 이미 반품된 주문입니다!',
      sub: '포장하지 말고 송장을 폐기하세요',
      detail: '이 주문은 반품이 끝난 건이라 쇼핑몰이 발송처리를 받지 않습니다. 상품을 싸지 말고 송장을 폐기한 뒤 반품 확인 대기에서 처리하세요.'
    };
  }
  if (c === 'canceled') {
    return {
      grade, kind: 'refused', color: 'failed', alertText: '포장하지 말고 송장을 폐기하세요',
      title: '🚫 이미 취소된 주문입니다!',
      sub: '포장하지 말고 송장을 폐기하세요',
      detail: '구매자가 취소한 주문이라 쇼핑몰이 발송처리를 받지 않습니다. 상품을 싸지 말고 송장을 폐기하세요. 재고는 재고 탭에서 한번 확인해 주세요.'
    };
  }
  if (c === 'partial_canceled') {
    return {
      grade, kind: 'partial', color: 'skip', alertText: '송장 전체를 폐기하지 마세요',
      title: '⚠️ 일부 품목만 취소된 주문입니다',
      sub: '송장 전체를 폐기하지 마세요',
      detail: '합포장된 주문 중 일부만 취소됐습니다. 취소된 품목만 빼고 남은 품목은 그대로 보내세요. 전체 송장을 폐기하면 나갈 상품을 놓칩니다. 스토어에서 취소된 품목을 확인해 주세요.'
    };
  }
  if (c === 'payment_waiting') {
    return {
      grade, kind: 'held', color: 'skip', alertText: '송장을 폐기하지 마세요',
      title: '⏳ 아직 입금 전인 주문입니다',
      sub: '송장을 폐기하지 말고 입금 확인 후 다시 시도하세요',
      detail: '아직 입금 전(무통장입금 대기)이라 쇼핑몰이 발송처리를 받지 않습니다. 송장은 그대로 두고, 입금이 확인된 뒤 같은 송장번호로 다시 발송처리하세요.'
    };
  }
  if (c === 'not_confirmed') {
    return {
      grade, kind: 'held', color: 'skip', alertText: '송장을 폐기하지 마세요',
      title: '⏳ 발주확인이 안 된 주문입니다',
      sub: '송장을 폐기하지 말고 스토어에서 발주확인 후 다시 시도하세요',
      detail: '네이버 발주확인이 되지 않아 발송처리가 거절됐습니다. 스마트스토어에서 발주확인을 한 뒤 같은 송장번호로 다시 시도하세요.'
    };
  }
  if (c === 'exchange') {
    return {
      grade, kind: 'held', color: 'skip', alertText: '송장을 폐기하지 마세요',
      title: '⏳ 교환 진행 중인 주문입니다',
      sub: '송장을 폐기하지 말고 스토어에서 교환 내용을 확인하세요',
      detail: '교환 신청이 진행 중이라 쇼핑몰이 발송처리를 받지 않습니다. 스마트스토어에서 교환 내용을 확인한 뒤 다시 시도하세요.'
    };
  }
  if (c === 'claim') {
    return {
      grade, kind: 'held', color: 'skip', alertText: '송장을 폐기하지 마세요',
      title: '⏳ 클레임이 진행 중인 주문입니다',
      sub: '송장을 폐기하지 말고 스토어 상태를 확인하세요',
      detail: '구매자가 취소·반품·교환을 요청한 주문이라 쇼핑몰이 발송처리를 받지 않습니다. 스토어에서 클레임 내용을 확인한 뒤 처리하세요.'
    };
  }
  return {
    grade, kind: 'held', color: 'skip', alertText: '송장을 폐기하지 마세요',
    title: '⏳ 발송처리가 거절됐습니다',
    sub: '송장을 폐기하지 말고 스토어 상태를 확인한 뒤 다시 시도하세요',
    detail: '쇼핑몰이 발송처리를 거절했습니다. 주문 상태를 확인한 뒤 같은 송장번호로 다시 시도하세요.'
  };
}

/* 발송처리 입력칸이 남아 있으면 실수로 다시 시도할 수 있으니 경고 뒤 입력을 비운다 */
export function clearDispatchAfterRefusal(state) {
  const s = state || {};
  return Object.assign({}, s, { dispatchValue: '', dispatchError: s.dispatchError || '' });
}
