/* 로젠택배 일괄등록 엑셀 (파일변환예제문서 첫 시트 '엑셀파일 첫행-제목없음'과 같은 제목행 없는 11열)

   규칙(2026-12-17 확정)
   - 대상은 아직 송장번호가 등록되지 않은 '송장 대기' 주문만이다.
     이미 송장번호가 있는 주문(숫자 8~14자리), 출고 완료된 주문,
     '포장 대기로 넘기기'로 송장 출력 완료(awaiting_tracking=false)한 주문은 단 1건도 넣지 않는다.
   - 같은 주문(같은 shipment_id 안의 같은 order_id)의 품목 여러 개는 한 행(송장 1건)으로 묶고,
     서로 다른 주문(order_id 가 다름)은 반드시 별도 행으로 뽑는다.
   - 품목명은 analo-wms 재고 이름(products.name) 그대로 쓴다.
     한 주문에 품목이 여러 개면 ' # ' 로 잇고, 수량이 2 이상이면 '품목명 × 2' 로 표기한다.
   - 11열 구조
     A 수하인명 · B 빈칸 · C 수하인주소 · D 빈칸 · E 수하인핸드폰번호 ·
     F 택배수량(1) · G 택배운임(2800) · H 운임구분('010' 문자열) · I 품목명 · J 빈칸 · K 배송메세지

   이 파일은 DB 를 건드리지 않는다. 화면의 shipments/items/products 로 엑셀만 만든다. */

import { normalizedTracking } from './active.js';
import { itemBelongsToShipment, shipmentKey } from './store.js';

export const LOGEN_SHEET_NAME = '엑셀파일 첫행-제목없음';
export const LOGEN_FARE = 2800;
export const LOGEN_FARE_CODE = '010';
export const LOGEN_QTY_PER_ROW = 1;
export const LOGEN_ITEM_SEPARATOR = ' # ';
export const LOGEN_COLUMN_COUNT = 11;

const TRACKING_RE = /^[0-9]{8,14}$/;

/* 로젠 일괄등록 엑셀에 넣을 송장 대기 주문인가.
   - status 가 completed 면 제외(이미 출고 끝)
   - awaiting_tracking = false 면 제외 — '송장 출력 완료(포장 대기)'로 넘긴 주문이다.
     에이블리 수동 주문은 이때 tracking_no 가 NULL 이어도 로젠에 이미 등록된 것이므로 절대 다시 넣지 않는다.
   - tracking_no 가 숫자 8~14자리면 '송장번호 있음' → 제외 (awaiting_tracking 값과 상관없이 절대 넣지 않는다)
   - 그 밖(송장번호가 비었거나 형식 밖 + awaiting_tracking 이 false 가 아님)은 송장 대기로 본다.
     active.js 의 needsTracking 과 같은 뼈대(isTrackingMissing − 포장 대기로 넘긴 에이블리). */
export function isLogenTarget(ship) {
  if (!ship) return false;
  if (String(ship.status || '') === 'completed') return false;
  if (ship.awaiting_tracking === false) return false;
  const tracking = normalizedTracking(ship.tracking_no);
  if (TRACKING_RE.test(tracking)) return false;
  return true;
}

/* E열 수하인핸드폰번호 표기.
   로젠 예제파일은 '010-0000-0000' 처럼 하이픈이 들어간 문자열이고, 셀 타입도 문자열이다.
   쇼핑몰 응답은 숫자만(01012345678)을 주기도 하고 이미 하이픈이 있기도 하다.
   - 공백·하이픈 없는 숫자는 예제와 같은 모양으로 맞춘다(휴대폰 3-4-4, 050x 안심번호 4-4-4, 서울 02 2-4-4)
   - 하이픈이 이미 있으면 사용자가 쓴 모양을 그대로 둔다
   - 그 밖의 형식은 숫자만 그대로 둔다(임의로 자르지 않는다) */
export function formatLogenPhone(value) {
  const raw = String(value == null ? '' : value).replace(/\s+/g, '');
  if (!raw) return '';
  if (raw.indexOf('-') !== -1) return raw;
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 11 && digits.slice(0, 2) === '01') {
    return digits.slice(0, 3) + '-' + digits.slice(3, 7) + '-' + digits.slice(7);
  }
  if (digits.length === 12 && digits.slice(0, 4) === '0505') {
    return digits.slice(0, 4) + '-' + digits.slice(4, 8) + '-' + digits.slice(8);
  }
  if (digits.length === 11 && digits.slice(0, 3) === '050') {
    return digits.slice(0, 3) + '-' + digits.slice(3, 7) + '-' + digits.slice(7);
  }
  if (digits.length === 10 && digits.slice(0, 2) === '02') {
    return digits.slice(0, 2) + '-' + digits.slice(2, 6) + '-' + digits.slice(6);
  }
  return digits;
}

/* 송장 대기 주문만 골라 오래된 순으로 돌려준다. */
export function logenTargets(shipments) {
  const list = (shipments || []).filter(isLogenTarget);
  return list.sort((a, b) => {
    const ta = new Date(a.created_at || 0).getTime() || 0;
    const tb = new Date(b.created_at || 0).getTime() || 0;
    if (ta !== tb) return ta - tb;
    const ia = Number(a.shipment_id || 0);
    const ib = Number(b.shipment_id || 0);
    if (ia !== ib) return ia - ib;
    return shipmentKey(a).localeCompare(shipmentKey(b));
  });
}

/* 체크해 둔 송장 키(Set 또는 배열) 중 지금도 로젠 엑셀 대상(송장 대기)인 키만 남긴다.
   목록 재렌더·새로고침 사이에 송장이 붙었거나 사라진 건은 자동으로 정리된다.
   키는 shipmentKey() 형식('id:201' / 'tr:...')이다. */
export function pruneLogenSelection(shipments, selectedKeys) {
  const want = new Set();
  const add = (k) => { if (k != null && String(k) !== '') want.add(String(k)); };
  if (selectedKeys instanceof Set) selectedKeys.forEach(add);
  else if (Array.isArray(selectedKeys)) selectedKeys.forEach(add);
  const out = new Set();
  logenTargets(shipments).forEach((ship) => {
    const key = shipmentKey(ship);
    if (key && want.has(key)) out.add(key);
  });
  return out;
}

/* 품목 1줄의 표시 이름: 재고 이름(products.name)이 최우선, 없으면 명세 이름 */
export function logenItemName(item, prodMap) {
  const sku = item && item.sku ? String(item.sku) : '';
  const p = sku && prodMap ? prodMap.get(sku) : null;
  if (p && p.name) return String(p.name).trim();
  return String((item && (item.clean_item_name || item.raw_item_name)) || sku || '').trim();
}

/* 한 주문의 품목들 → '품목A # 품목B × 2' (같은 품목은 수량을 합친다) */
export function logenItemText(items, prodMap) {
  const totals = new Map();
  (items || []).forEach((it) => {
    if (!it || it.is_canceled) return;
    const qty = Math.max(0, Number(it.required_qty || 0));
    if (qty <= 0) return;
    const name = logenItemName(it, prodMap);
    if (!name) return;
    totals.set(name, (totals.get(name) || 0) + qty);
  });
  const parts = [];
  totals.forEach((qty, name) => {
    parts.push(qty > 1 ? name + ' × ' + qty : name);
  });
  return parts.join(LOGEN_ITEM_SEPARATOR);
}

/* 화면의 shipments/items/products → 로젠 엑셀 행 목록.
   한 행 = 한 주문(같은 shipment_id + 같은 order_id) = 송장 1건.
   서로 다른 주문은 order_id 로 갈라 반드시 별도 행이 된다.

   onlyKeys 를 주면 그 송장 키(shipmentKey, Set 또는 배열)에 든 송장만 뽑는다.
   '선택 건 로젠 엑셀'용이다. 빈 Set/배열이면 0행(전체로 되돌아가지 않는다).
   onlyKeys 에 송장 대기가 아닌 키가 섞여 있어도 대상 판정(logenTargets)을 먼저 하므로 절대 들어가지 않는다. */
export function buildLogenRows(shipments, items, products, onlyKeys) {
  let only = null;
  if (onlyKeys != null) {
    only = new Set();
    const add = (k) => { if (k != null && String(k) !== '') only.add(String(k)); };
    if (onlyKeys instanceof Set) onlyKeys.forEach(add);
    else if (Array.isArray(onlyKeys)) onlyKeys.forEach(add);
    else add(onlyKeys);
  }
  const prodMap = new Map();
  (products || []).forEach((p) => {
    if (p && p.sku) prodMap.set(String(p.sku), p);
  });
  const allItems = items || [];
  const rows = [];
  logenTargets(shipments).forEach((ship) => {
    if (only && !only.has(shipmentKey(ship))) return;
    const shipItems = allItems.filter(
      (it) => it && itemBelongsToShipment(it, ship) && !it.is_canceled && Number(it.required_qty || 0) > 0
    );
    /* 같은 행 안에서도 주문(order_id)이 다르면 절대 합치지 않는다 → order_id 별로 묶는다. */
    const groups = new Map();
    shipItems.forEach((it) => {
      const orderId = String(it.order_id || ship.order_no || '').trim() || ('shipment:' + shipmentKey(ship));
      if (!groups.has(orderId)) groups.set(orderId, []);
      groups.get(orderId).push(it);
    });
    if (groups.size === 0) {
      groups.set(String(ship.order_no || '').trim() || ('shipment:' + shipmentKey(ship)), []);
    }
    groups.forEach((list, orderId) => {
      const address = String(ship.recipient_address || '').trim();
      const phone = formatLogenPhone(ship.recipient_phone);
      const memo = String(ship.shipping_memo || '').trim();
      const itemText = logenItemText(list, prodMap);
      rows.push({
        shipment_id: ship.shipment_id != null ? ship.shipment_id : '',
        shipment_key: shipmentKey(ship),
        order_id: orderId,
        recipient: String(ship.recipient || '').trim(),
        recipient_address: address,
        recipient_phone: phone,
        shipping_memo: memo,
        item_text: itemText,
        missing_address: !address,
        missing_phone: !phone,
        missing_item: !itemText
      });
    });
  });
  return rows;
}

/* 엑셀 AOA(값 배열). 예제 파일과 같은 11열, 제목행 없음.
   B·D·J 는 빈칸(null → 셀 값 없음), H 운임구분은 반드시 문자열 '010'(앞자리 0 보존). */
export function buildLogenAoa(rows) {
  return (rows || []).map((r) => [
    r.recipient || '',
    null,
    r.recipient_address || '',
    null,
    r.recipient_phone || '',
    LOGEN_QTY_PER_ROW,
    LOGEN_FARE,
    String(LOGEN_FARE_CODE),
    r.item_text || '',
    null,
    r.shipping_memo || ''
  ]);
}

/* 엑셀 파일 만들기. XLSX 는 브라우저에 이미 실려 있다(xlsx.full.min.js). */
export function buildLogenWorkbook(XLSXlib, rows) {
  const aoa = buildLogenAoa(rows);
  const ws = XLSXlib.utils.aoa_to_sheet(aoa);
  /* 마지막 칸이 비어 있어도 범위를 A~K(11열)로 고정한다. */
  ws['!ref'] = XLSXlib.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(0, aoa.length - 1), c: LOGEN_COLUMN_COUNT - 1 }
  });
  ws['!cols'] = [
    { wch: 12 }, { wch: 4 }, { wch: 44 }, { wch: 14 }, { wch: 16 },
    { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 40 }, { wch: 4 }, { wch: 30 }
  ];
  const wb = XLSXlib.utils.book_new();
  XLSXlib.utils.book_append_sheet(wb, ws, LOGEN_SHEET_NAME);
  return wb;
}

/* 파일 이름: 로젠_일괄등록_YYYY-MM-DD.xlsx (날짜는 이 기기의 현지 날짜) */
export function logenFileName(now) {
  const d = now ? new Date(now) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  const key = isNaN(d.getTime())
    ? ''
    : d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  return '로젠_일괄등록_' + (key || 'today') + '.xlsx';
}
