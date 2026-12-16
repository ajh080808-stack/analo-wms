/* 재고 엑셀 (내보내기 / 일괄 수정 업로드)
   - 내보내기: SKU · 기종 · 용량 · 색상 · 상품명 · 현재고 (재혁 님이 보기 편한 열)
   - 업로드: 위 파일을 그대로 올려도, 예전에 쓰던 '기종 용량 색상 + 수량' 파일을 올려도 읽는다.
   - 이 파일은 DB를 건드리지 않는다. 엑셀을 읽어 '무엇이 얼마나 바뀌는지'만 계산해서 돌려준다.
     실제 반영은 화면에서 미리보기를 확인하고 '적용'을 눌렀을 때 저장소(RPC)가 한다. */

import { detectModel, detectStorage, norm } from './parse.js';

/* 색상 코드 → 화면·엑셀에 쓰는 이름 */
export const COLOR_LABELS = {
  SV: '실버',
  SG: '스페이스 그레이',
  GD: '골드',
  RG: '로즈 골드',
  JB: '제트블랙',
  MB: '매트블랙',
  RD: '레드',
  BK: '블랙',
  WH: '화이트',
  BL: '블루',
  GR: '그린',
  PP: '퍼플',
  PK: '핑크',
  YL: '옐로',
  GY: '그레이',
  MN: '미드나잇',
  SL: '스타라이트'
};

/* 색상 이름 → 코드. '제트블랙/매트블랙'을 '블랙'보다 먼저 본다. */
const COLOR_PATTERNS = [
  { code: 'SG', pats: ['스페이스그레이', '스페이스 그레이', 'spacegray', 'space grey', 'space gray'] },
  { code: 'RG', pats: ['로즈골드', '로즈 골드', 'rosegold', 'rose gold'] },
  { code: 'JB', pats: ['제트블랙', '제트 블랙', 'jetblack', 'jet black'] },
  { code: 'MB', pats: ['매트블랙', '매트 블랙', 'matteblack', 'matte black'] },
  { code: 'SV', pats: ['실버', 'silver'] },
  { code: 'GD', pats: ['골드', 'gold'] },
  { code: 'RD', pats: ['레드', 'red'] },
  { code: 'BK', pats: ['블랙', 'black'] },
  { code: 'WH', pats: ['화이트', 'white'] },
  { code: 'BL', pats: ['블루', 'blue'] },
  { code: 'GR', pats: ['그린', 'green'] },
  { code: 'PP', pats: ['퍼플', 'purple'] },
  { code: 'PK', pats: ['핑크', 'pink'] },
  { code: 'YL', pats: ['옐로', 'yellow'] },
  { code: 'MN', pats: ['미드나잇', 'midnight'] },
  { code: 'SL', pats: ['스타라이트', 'starlight'] }
];

export function detectColorCode(text) {
  const s = String(text == null ? '' : text).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!s) return null;
  for (const group of COLOR_PATTERNS) {
    for (const pat of group.pats) {
      if (s.indexOf(pat) !== -1) return group.code;
    }
  }
  return null;
}

/* SKU(IP-6S-64-SV) → { model:'6S', capacity:'64GB', color:'SV' }. 규칙이 다르면 null. */
export function parseSkuParts(sku) {
  const parts = String(sku == null ? '' : sku).trim().toUpperCase().split('-');
  if (parts.length !== 4 || parts[0] !== 'IP') return null;
  const capacity = parts[2];
  if (!/^\d{2,3}$/.test(capacity)) return null;
  const color = parts[3];
  if (!COLOR_LABELS[color]) return null;
  return { model: parts[1], capacity: capacity + 'GB', color: color };
}

/* 상품 한 줄 → 엑셀에 쓸 기종/용량/색상 (SKU 규칙 우선, 안 되면 상품명에서) */
export function productParts(product) {
  const fromSku = parseSkuParts(product && product.sku);
  if (fromSku) return fromSku;
  const name = (product && product.name) || '';
  return {
    model: detectModel(name) || '',
    capacity: detectStorage(name) || '',
    color: detectColorCode(name) || ''
  };
}

export const STOCK_COLUMNS = ['SKU', '기종', '용량', '색상', '상품명', '현재고'];

/* 내보내기: 열 순서가 고정된 2차원 배열(헤더 포함) */
export function buildStockAoa(products) {
  const rows = [STOCK_COLUMNS.slice()];
  (products || [])
    .slice()
    .sort((a, b) => String(a.sku).localeCompare(String(b.sku)))
    .forEach((p) => {
      const parts = productParts(p);
      rows.push([
        p.sku,
        parts.model,
        parts.capacity,
        COLOR_LABELS[parts.color] || parts.color || '',
        p.name || '',
        Number(p.stock || 0)
      ]);
    });
  return rows;
}

/* 엑셀 파일 만들기 (XLSX 는 브라우저에 이미 실려 있다) */
export function buildStockWorkbook(XLSXlib, products) {
  const aoa = buildStockAoa(products);
  const ws = XLSXlib.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 14 }, { wch: 7 }, { wch: 8 }, { wch: 16 }, { wch: 30 }, { wch: 8 }];
  ws['!freeze'] = { xSplit: '0', ySplit: '1' };
  const wb = XLSXlib.utils.book_new();
  XLSXlib.utils.book_append_sheet(wb, ws, '재고');
  return wb;
}

/* ---------------- 업로드 해석 ---------------- */

const SKU_HEADERS = ['sku', '상품코드', '품번', '코드', '자체코드', '관리코드', '바코드'];
const QTY_HEADERS = ['현재고', '재고', '수량', '재고수량', '수량개', 'stock', 'qty', '현재고수량'];
const LABEL_HEADERS = ['기종용량색상', '기종/용량/색상', '모델용량색상', '품목', '품목명', '제품명', '상품명', '품명', '이름', 'name'];
const MODEL_HEADERS = ['기종', '모델', '기기'];
const CAP_HEADERS = ['용량', '저장용량'];
const COLOR_HEADERS = ['색상', '컬러', '색'];

function headerKey(value) {
  return norm(value).replace(/[()]/g, '');
}

function findRole(cell, list) {
  const key = headerKey(cell);
  if (!key) return false;
  return list.some((h) => headerKey(h) === key);
}

/* 헤더 행 찾기: 첫 6행 안에서 '수량 열 + (SKU 열 또는 이름/기종 열)'이 같이 있는 행 */
export function findHeaderRow(rows, maxScan) {
  const limit = Math.min(rows.length, maxScan == null ? 6 : maxScan);
  for (let i = 0; i < limit; i++) {
    const row = rows[i] || [];
    const cells = row.map((c) => (c == null ? '' : String(c)));
    const qtyIdx = cells.findIndex((c) => findRole(c, QTY_HEADERS));
    if (qtyIdx === -1) continue;
    const skuIdx = cells.findIndex((c) => findRole(c, SKU_HEADERS));
    const labelIdx = cells.findIndex((c) => findRole(c, LABEL_HEADERS));
    const modelIdx = cells.findIndex((c) => findRole(c, MODEL_HEADERS));
    const capIdx = cells.findIndex((c) => findRole(c, CAP_HEADERS));
    const colorIdx = cells.findIndex((c) => findRole(c, COLOR_HEADERS));
    if (skuIdx === -1 && labelIdx === -1 && (modelIdx === -1 || capIdx === -1)) continue;
    return { index: i, qtyIdx: qtyIdx, skuIdx: skuIdx, labelIdx: labelIdx, modelIdx: modelIdx, capIdx: capIdx, colorIdx: colorIdx };
  }
  return null;
}

function qtyValue(raw) {
  if (raw == null || raw === '') return { blank: true };
  if (typeof raw === 'number') {
    if (!isFinite(raw) || Math.floor(raw) !== raw) return { error: 'bad_qty' };
    if (raw < 0) return { error: 'negative' };
    return { qty: raw };
  }
  const text = String(raw).replace(/,/g, '').replace(/\s/g, '');
  if (!text) return { blank: true };
  if (!/^-?\d+(\.\d+)?$/.test(text)) return { error: 'bad_qty' };
  const n = Number(text);
  if (Math.floor(n) !== n) return { error: 'bad_qty' };
  if (n < 0) return { error: 'negative' };
  return { qty: n };
}

/* 상품 목록에서 찾기용 색인 */
function buildIndex(products) {
  const bySku = new Map();
  const byKey = new Map();
  const byName = new Map();
  (products || []).forEach((p) => {
    const sku = String(p.sku || '').trim();
    if (!sku) return;
    bySku.set(sku.toUpperCase().replace(/[\s\-_]/g, ''), p);
    byName.set(norm(p.name), p);
    const parts = parseSkuParts(sku) || productParts(p);
    if (parts && parts.model && parts.capacity && parts.color) {
      const key = modelKey(parts.model) + '|' + capacityKey(parts.capacity) + '|' + parts.color;
      if (!byKey.has(key)) byKey.set(key, p);
    }
  });
  return { bySku: bySku, byKey: byKey, byName: byName };
}

function modelKey(model) {
  return String(model || '').toUpperCase().replace(/\s+/g, '');
}

function capacityKey(capacity) {
  const m = String(capacity || '').match(/(\d{2,3})/);
  return m ? m[1] + 'GB' : '';
}

/* 한 행의 표기 → 상품 */
function resolveRow(label, parts, index) {
  const text = String(label == null ? '' : label).trim();
  if (!text && !(parts && parts.model)) return null;

  if (text) {
    const skuHit = index.bySku.get(text.toUpperCase().replace(/[\s\-_]/g, ''));
    if (skuHit) return { product: skuHit, via: 'sku' };
  }

  const model = (parts && parts.model) || detectModel(text);
  const capacity = (parts && parts.capacity) || detectStorage(text);
  const color = (parts && parts.color) || detectColorCode(text);
  if (model && capacity && color) {
    const hit = index.byKey.get(modelKey(model) + '|' + capacityKey(capacity) + '|' + color);
    if (hit) return { product: hit, via: 'parts' };
  }

  if (text) {
    const nameHit = index.byName.get(norm(text));
    if (nameHit) return { product: nameHit, via: 'name' };
  }
  return null;
}

/* 시트 한 장(2차원 배열) → 변경 계획 */
export function parseStockRows(rows, products, sheetName) {
  const out = {
    ok: false,
    sheet: sheetName || '',
    headerRow: null,
    matched: [],
    unchanged: [],
    unmatched: [],
    errors: [],
    blanks: 0,
    totals: { before: 0, after: 0, delta: 0, changed: 0, matched: 0 }
  };
  if (!Array.isArray(rows) || !rows.length) return out;

  const header = findHeaderRow(rows);
  if (!header) return out;
  out.headerRow = header.index + 1;

  const index = buildIndex(products);
  const seen = new Map();

  for (let i = header.index + 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const excelRow = i + 1;
    const qtyCell = row[header.qtyIdx];
    const skuCell = header.skuIdx >= 0 ? row[header.skuIdx] : '';
    let label = header.labelIdx >= 0 ? row[header.labelIdx] : '';
    if (!label) label = skuCell;

    let parts = null;
    if (header.modelIdx >= 0 && header.capIdx >= 0) {
      parts = {
        model: header.modelIdx >= 0 ? row[header.modelIdx] : '',
        capacity: header.capIdx >= 0 ? row[header.capIdx] : '',
        color: header.colorIdx >= 0 ? detectColorCode(row[header.colorIdx]) || row[header.colorIdx] : ''
      };
    }

    const labelText = String(label == null ? '' : label).trim();
    if (!labelText && (!parts || !String(parts.model || '').trim())) continue;
    if (labelText === '합계' || labelText === '총계' || labelText === 'total') continue;

    const q = qtyValue(qtyCell);
    if (q.blank) { out.blanks += 1; continue; }
    if (q.error) {
      out.errors.push({ row: excelRow, label: labelText, qty: String(qtyCell), reason: q.error });
      continue;
    }

    const hit = resolveRow(labelText, parts, index);
    if (!hit) {
      out.unmatched.push({ row: excelRow, label: labelText || String(skuCell || ''), qty: q.qty });
      continue;
    }

    const product = hit.product;
    if (seen.has(product.sku)) {
      const prev = seen.get(product.sku);
      if (prev.after !== q.qty) {
        out.errors.push({ row: excelRow, label: labelText, qty: String(q.qty), reason: 'duplicate', sku: product.sku });
      }
      continue;
    }

    const before = Number(product.stock || 0);
    const entry = { sku: product.sku, name: product.name, before: before, after: q.qty, delta: q.qty - before, via: hit.via, row: excelRow };
    seen.set(product.sku, entry);
    if (entry.delta === 0) out.unchanged.push(entry);
    else out.matched.push(entry);
  }

  out.matched.sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
  out.totals.matched = out.matched.length + out.unchanged.length;
  out.totals.changed = out.matched.length;
  out.matched.forEach((e) => { out.totals.before += e.before; out.totals.after += e.after; });
  out.unchanged.forEach((e) => { out.totals.before += e.before; out.totals.after += e.before; });
  out.totals.delta = out.totals.after - out.totals.before;
  out.ok = true;
  return out;
}

/* 워크북 → 가장 잘 맞는 시트의 결과 */
export function parseStockWorkbook(XLSXlib, wb, products) {
  let best = null;
  (wb.SheetNames || []).forEach((name) => {
    const sheet = wb.Sheets[name];
    if (!sheet) return;
    const rows = XLSXlib.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
    const res = parseStockRows(rows, products, name);
    if (!res.ok) return;
    const score = res.totals.matched + res.unchanged.length + res.unmatched.length;
    if (!best || score > best.score) best = { score: score, result: res };
  });
  return best ? best.result : null;
}

/* 적용 요청 본문 (기존 수량을 함께 보내 그 사이 바뀐 행이 있으면 DB가 거부한다) */
export function buildApplyItems(result) {
  return (result.matched || []).map((e) => ({ sku: e.sku, qty: e.after, expected: e.before }));
}
