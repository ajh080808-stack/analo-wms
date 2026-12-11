/* 로젠택배 엑셀 명세 읽기
   1행 제목, 2행 헤더(32열), 마지막 합계 행을 자동으로 건너뛴다.
   헤더 이름으로 열을 찾으므로 열 순서가 달라도 동작한다. */

import { splitTag, extractQty } from './parse.js';

var HEADER_ALIASES = {
  tracking: ['운송장번호', '운송장', '송장번호', '송장'],
  recipient: ['수하인', '받는분', '받는사람', '수령인'],
  qty: ['수량', '박스수량', '개수'],
  item: ['물품명', '품명', '상품명', '물품'],
  deleted: ['삭제여부', '삭제'],
  order: ['주문번호'],
  center: ['배송지점', '지점'],
  phone: ['수하인휴대폰', '수하인전화', '연락처']
};

function normHeader(v) {
  return String(v == null ? '' : v).replace(/\s+/g, '').replace(/[()]/g, '').trim();
}

function findHeaderRow(rows) {
  for (var i = 0; i < Math.min(rows.length, 12); i++) {
    var row = rows[i] || [];
    for (var j = 0; j < row.length; j++) {
      if (normHeader(row[j]) === '운송장번호') return i;
    }
  }
  return -1;
}

function mapColumns(headerRow) {
  var map = {};
  for (var j = 0; j < headerRow.length; j++) {
    var h = normHeader(headerRow[j]);
    if (!h) continue;
    for (var key in HEADER_ALIASES) {
      if (map[key] != null) continue;
      if (HEADER_ALIASES[key].indexOf(h) !== -1) map[key] = j;
    }
  }
  return map;
}

function cell(row, idx) {
  if (idx == null || idx < 0) return '';
  var v = row[idx];
  if (v == null) return '';
  return String(v).replace(/\u00a0/g, ' ').trim();
}

function trackingOf(v) {
  return String(v == null ? '' : v).replace(/[\s\-]/g, '').replace(/^'/, '').trim();
}

/* 물품명 하나를 품목 후보 배열로 확장한다.
   - 앞 괄호 태그는 분리
   - "x2", "2개", "(2개)" 수량 표기 확장
   - 앞뒤 공백이 있는 " + " 는 묶음 상품으로 보고 분리 */
export function expandItemName(raw) {
  var text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!text) return [];
  var parts = text.split(/\s+[+＋]\s+/).map(function (p) { return p.trim(); }).filter(Boolean);
  if (parts.length <= 1) parts = [text];
  var out = [];
  parts.forEach(function (part) {
    var t = splitTag(part);
    var q = extractQty(t.name);
    out.push({
      raw: part,
      tag: t.tag,
      name: q.name,
      qty: q.qty
    });
  });
  return out;
}

export function parseWorkbook(wb, fileName) {
  var shipments = new Map();
  var stats = { rowsRead: 0, excludedDeleted: 0, excludedBlank: 0, sheets: [], mergedRows: 0 };
  var warnings = [];

  wb.SheetNames.forEach(function (sheetName) {
    var ws = wb.Sheets[sheetName];
    if (!ws) return;
    var rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
    var headerIdx = findHeaderRow(rows);
    if (headerIdx < 0) return;
    var cols = mapColumns(rows[headerIdx]);
    if (cols.tracking == null || cols.item == null) return;
    stats.sheets.push(sheetName);

    for (var i = headerIdx + 1; i < rows.length; i++) {
      var row = rows[i] || [];
      var first = cell(row, 0);
      var second = cell(row, 1);
      if (first === '합계' || second === '합계') continue;
      if (first.indexOf('합계') === 0) continue;

      var trackingNo = trackingOf(cell(row, cols.tracking));
      var deleted = cell(row, cols.deleted).toUpperCase();
      if (!trackingNo || !/^[0-9]{8,14}$/.test(trackingNo)) {
        if (deleted === 'Y' || deleted === 'N' || cell(row, cols.item)) stats.excludedBlank++;
        continue;
      }
      if (deleted === 'Y' || deleted === '삭제' || deleted === '예') { stats.excludedDeleted++; continue; }

      var rawItem = cell(row, cols.item);
      if (!rawItem) { stats.excludedBlank++; continue; }
      stats.rowsRead++;

      var recipient = cell(row, cols.recipient);
      var qtyCell = parseInt(cell(row, cols.qty), 10);
      var rowQty = qtyCell > 0 ? qtyCell : 1;

      var ship = shipments.get(trackingNo);
      if (!ship) {
        ship = {
          tracking_no: trackingNo,
          recipient: recipient,
          center: cell(row, cols.center),
          order_no: cell(row, cols.order),
          tags: [],
          items: [],
          total_qty: 0
        };
        shipments.set(trackingNo, ship);
      }
      if (!ship.recipient && recipient) ship.recipient = recipient;

      var expanded = expandItemName(rawItem);
      expanded.forEach(function (it) {
        var qty = it.qty * rowQty;
        var existing = ship.items.find(function (x) {
          return x.tag === it.tag && x.clean_item_name === it.name;
        });
        if (existing) {
          existing.required_qty += qty;
          if (existing.raw_item_name !== it.raw) existing.variants.push(it.raw);
          stats.mergedRows++;
        } else {
          ship.items.push({
            raw_item_name: it.raw,
            clean_item_name: it.name,
            tag: it.tag,
            required_qty: qty,
            variants: [it.raw]
          });
        }
        if (it.tag && ship.tags.indexOf(it.tag) === -1) ship.tags.push(it.tag);
      });
    }
  });

  var list = Array.from(shipments.values()).map(function (s) {
    s.total_qty = s.items.reduce(function (a, b) { return a + b.required_qty; }, 0);
    return s;
  });

  if (!list.length) warnings.push('운송장번호와 물품명을 읽을 수 있는 행이 없습니다. 시트 구성과 헤더를 확인해 주세요.');

  return { fileName: fileName, shipments: list, stats: stats, warnings: warnings };
}

export async function readFile(file) {
  var buf = await file.arrayBuffer();
  var wb = XLSX.read(buf, { type: 'array', cellDates: true });
  return parseWorkbook(wb, file.name);
}
