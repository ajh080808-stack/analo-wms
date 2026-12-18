/* 재고 상품 이름과 정렬 규칙
   - 재고 이름 표시 형식: '아이폰 {기종} {색상} {용량}'  (예: 아이폰 6S 스페이스 그레이 64GB)
   - 정렬: 기종(5S → 6 → 6S → SE → 7 → 8 → XS → 기타)
           → 색상(기본: 스페이스 그레이 → 실버 → 로즈 골드 → 골드 → 기타)
                  (아이폰 7만: 제트블랙 → 매트블랙 → 실버 → 로즈 골드 → 골드 → 레드 → 기타)
           → 용량(숫자 오름차순: 16 → 32 → 64 → 128 → 256 → 512)
   이름의 단어 순서만 바꾸므로 SKU·재고 수량·바코드·매칭 키에는 영향이 없다.
   (parseItemName, detectModel/detectStorage/detectColor 는 단어 순서와 상관없이 읽는다.) */

import { detectModel, detectStorage } from './parse.js';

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

/* 이름에 적힌 기종 표기 그대로(대문자) — '12 미니'처럼 띄어쓴 기종도 살린다. */
function displayModelToken(text, model) {
  const chars = String(model || '').split('');
  if (!chars.length) return '';
  const pattern = chars.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
  const m = String(text).match(new RegExp(pattern, 'i'));
  return m ? m[0].replace(/\s+/g, ' ').trim().toUpperCase() : String(model).toUpperCase();
}

/* 이름에서 기종·용량·색상 말고 다른 말이 남는지 본다.
   ('아이폰 12 미니 128GB 블루'처럼 detectModel 이 '12'만 읽는 이름을 잘못 줄이지 않기 위함) */
function onlyKnownTokens(text, model, capacity, colorCode) {
  let rest = String(text).toLowerCase().replace(/\s+/g, '');
  rest = rest.replace(/^(아이폰|iphone|애플|apple)/, '');
  rest = rest.replace(String(model || '').toLowerCase().replace(/\s+/g, ''), '');
  rest = rest.replace(String(capacity || '').toLowerCase().replace(/\s+/g, ''), '');
  const label = String(COLOR_LABELS[colorCode] || '').toLowerCase().replace(/\s+/g, '');
  if (label) rest = rest.replace(label, '');
  return rest === '';
}

/* ---------------- 표시 이름: 기종 → 색상 → 용량 ----------------
   '아이폰 6S 64GB 스페이스 그레이' → '아이폰 6S 스페이스 그레이 64GB'
   이미 새 형식이어도 같은 결과가 나온다(여러 번 적용해도 안전).
   기종·용량·색상을 모두 읽지 못하거나 다른 말이 섞인 이름은 그대로 둔다. */
export function formatProductName(input) {
  const isObj = input != null && typeof input === 'object';
  const raw = isObj ? (input.name || '') : (input == null ? '' : input);
  const text = String(raw).replace(/\s+/g, ' ').trim();
  if (!text) return text;
  const nameModel = detectModel(text);
  if (!nameModel) return text;
  const fromSku = isObj ? parseSkuParts(input.sku) : null;
  const capacity = detectStorage(text) || (fromSku && fromSku.capacity) || '';
  const colorCode = detectColorCode(text) || (fromSku && fromSku.color) || '';
  const colorLabel = COLOR_LABELS[colorCode] || '';
  if (!nameModel || !capacity || !colorLabel) return text;
  if (!onlyKnownTokens(text, nameModel, capacity, colorCode)) return text;
  const model = displayModelToken(text, nameModel);
  return '아이폰 ' + model + ' ' + colorLabel + ' ' + capacity;
}

/* ---------------- 정렬: 기종 → 색상 → 용량 ---------------- */

export const MODEL_ORDER = ['5S', '6', '6S', 'SE', '7', '8', 'XS'];
export const COLOR_ORDER = ['SG', 'SV', 'RG', 'GD'];

/* 기종별 색상 순서 예외. 여기 없는 기종은 COLOR_ORDER 를 쓴다.
   아이폰 7 은 제트블랙·매트블랙이 먼저 오고 스페이스 그레이가 뒤(기타)로 빠진다. */
export const COLOR_ORDER_BY_MODEL = {
  '7': ['JB', 'MB', 'SV', 'RG', 'GD', 'RD']
};

function modelOf(part) {
  return String((part && part.model) || '').toUpperCase().replace(/\s+/g, '');
}

/* 이 기종에 적용할 색상 순서 목록 (기종별 예외 → 기본) */
export function colorOrderFor(model) {
  return COLOR_ORDER_BY_MODEL[modelOf({ model: model })] || COLOR_ORDER;
}

/* 정렬에 쓰는 조각들. SKU가 있으면 SKU를 먼저 믿고, 없으면 상품명에서 읽는다. */
export function stockSortParts(product) {
  const p = product || {};
  const fromSku = parseSkuParts(p.sku);
  const name = p.name || '';
  const model = modelOf(fromSku) || modelOf({ model: detectModel(name) });
  const capacity = (fromSku && fromSku.capacity) || detectStorage(name) || '';
  const capMatch = String(capacity).match(/\d+/);
  const colorCode = (fromSku && fromSku.color) || detectColorCode(name) || '';
  return {
    model: model,
    capacity: capacity,
    capacityNum: capMatch ? Number(capMatch[0]) : null,
    colorCode: colorCode,
    colorLabel: COLOR_LABELS[colorCode] || ''
  };
}

function rankOf(list, value) {
  const i = list.indexOf(value);
  return i === -1 ? list.length : i;
}

function cmpText(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'ko', { numeric: true });
}

/* 재고 정렬 비교 함수: 기종 → 색상 → 용량 → SKU */
export function compareStockOrder(a, b) {
  const pa = stockSortParts(a);
  const pb = stockSortParts(b);

  const mrA = rankOf(MODEL_ORDER, pa.model);
  const mrB = rankOf(MODEL_ORDER, pb.model);
  if (mrA !== mrB) return mrA - mrB;
  if (mrA === MODEL_ORDER.length) {
    const c = cmpText(pa.model, pb.model);
    if (c) return c;
  }

  const colorOrder = colorOrderFor(pa.model);
  const crA = rankOf(colorOrder, pa.colorCode);
  const crB = rankOf(colorOrder, pb.colorCode);
  if (crA !== crB) return crA - crB;
  if (crA === colorOrder.length) {
    const c = cmpText(pa.colorLabel || pa.colorCode, pb.colorLabel || pb.colorCode);
    if (c) return c;
  }

  if (pa.capacityNum != null && pb.capacityNum != null && pa.capacityNum !== pb.capacityNum) {
    return pa.capacityNum - pb.capacityNum;
  }
  if (pa.capacityNum == null && pb.capacityNum != null) return 1;
  if (pa.capacityNum != null && pb.capacityNum == null) return -1;

  return cmpText((a && a.sku) || '', (b && b.sku) || '') || cmpText((a && a.name) || '', (b && b.name) || '');
}

/* 원본을 바꾸지 않고 새 배열로 정렬해서 돌려준다. */
export function sortStockItems(products) {
  return (products || []).slice().sort(compareStockOrder);
}

/* ---------------- 재고 필터: 기종 / 색상 / 용량 ----------------
   재고 화면 위쪽에서 기종·색상·용량을 골라 좁혀 본다.
   상품마다 SKU 를 먼저 읽고(IP-6S-64-SV → 6S / 64GB / SV), 규칙 밖 SKU 이거나
   값이 비면 상품명에서 읽는다. 어느 쪽으로도 읽지 못한 상품은 버리지 않고
   '_ETC'(기타) 칸으로 모아 필터에서 빠지지 않게 한다. */

export const FILTER_ETC = '_ETC';

/* 색상 정렬에 쓰는 전체 순서. 기종별 예외(colorOrderFor) 뒤에 이어 붙인다. */
const ALL_COLOR_ORDER = ['SG', 'SV', 'RG', 'GD', 'JB', 'MB', 'RD', 'BK', 'WH', 'BL', 'GR', 'PP', 'PK', 'YL', 'GY', 'MN', 'SL'];

function normalizeModelCode(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/\s+/g, '');
}

/* 기종 코드 → 드롭다운에 보여 줄 이름 (5S → 아이폰 5S, 12MINI → 아이폰 12 MINI) */
export function modelLabelOf(model) {
  const m = normalizeModelCode(model);
  if (!m) return '';
  if (m === FILTER_ETC) return '기타';
  /* 5S·6S 같은 한 글자 접미사는 붙여 쓰고, 12MINI·8PLUS 처럼 두 글자 이상만 띄어 쓴다. */
  return '아이폰 ' + m.replace(/^(\d+)([A-Z]{2,}.*)$/, '$1 $2');
}

/* 상품 한 줄 → 필터에 쓸 기종/색상/용량. SKU 우선, 빈 값은 상품명에서 읽는다. */
export function stockFilterParts(product) {
  const p = product || {};
  const sku = parseSkuParts(p.sku);
  const name = p.name || '';
  const modelRaw = (sku && sku.model) || detectModel(name) || '';
  const capacity = (sku && sku.capacity) || detectStorage(name) || '';
  const colorCode = (sku && sku.color) || detectColorCode(name) || '';
  const capMatch = String(capacity).match(/\d+/);
  return {
    model: normalizeModelCode(modelRaw),
    modelLabel: modelLabelOf(modelRaw),
    colorCode: colorCode,
    colorLabel: COLOR_LABELS[colorCode] || '',
    capacity: capacity,
    capacityNum: capMatch ? Number(capMatch[0]) : null
  };
}

function isEtc(v) { return v === FILTER_ETC; }

function compareModelKeys(a, b) {
  if (isEtc(a) || isEtc(b)) return isEtc(a) && isEtc(b) ? 0 : (isEtc(a) ? 1 : -1);
  const ia = MODEL_ORDER.indexOf(a);
  const ib = MODEL_ORDER.indexOf(b);
  const ra = ia === -1 ? MODEL_ORDER.length : ia;
  const rb = ib === -1 ? MODEL_ORDER.length : ib;
  if (ra !== rb) return ra - rb;
  return String(a).localeCompare(String(b), 'ko', { numeric: true });
}

function colorRank(code, model) {
  const order = model && !isEtc(model) ? colorOrderFor(model) : COLOR_ORDER;
  const i = order.indexOf(code);
  if (i !== -1) return i;
  const j = ALL_COLOR_ORDER.indexOf(code);
  return order.length + (j === -1 ? ALL_COLOR_ORDER.length + 1 : j);
}

function compareColorKeys(a, b, model) {
  if (isEtc(a) || isEtc(b)) return isEtc(a) && isEtc(b) ? 0 : (isEtc(a) ? 1 : -1);
  const ra = colorRank(a, model);
  const rb = colorRank(b, model);
  if (ra !== rb) return ra - rb;
  return String(COLOR_LABELS[a] || a).localeCompare(String(COLOR_LABELS[b] || b), 'ko');
}

function compareCapacityKeys(a, b) {
  if (isEtc(a) || isEtc(b)) return isEtc(a) && isEtc(b) ? 0 : (isEtc(a) ? 1 : -1);
  const na = parseInt(a, 10);
  const nb = parseInt(b, 10);
  const aNum = !isNaN(na);
  const bNum = !isNaN(nb);
  if (aNum && bNum && na !== nb) return na - nb;
  if (aNum !== bNum) return aNum ? -1 : 1;
  return String(a).localeCompare(String(b), 'ko', { numeric: true });
}

function pushUnique(list, value) {
  if (list.indexOf(value) === -1) list.push(value);
}

/* 지금 고른 조건에서 고를 수 있는 기종·색상·용량 목록.
   기종을 고르면 그 기종에 있는 색상·용량만, 색상까지 고르면 그 색상에 있는 용량만 남는다.
   목록에 없는 선택값은 '전체'로 본다(연동 중 잠깐 어긋나도 빈 목록이 되지 않게). */
export function stockFilterOptions(products, filter) {
  const f = filter || {};
  const parts = (products || []).map((p) => stockFilterParts(p));

  const modelKeys = [];
  parts.forEach((x) => pushUnique(modelKeys, x.model || FILTER_ETC));
  modelKeys.sort(compareModelKeys);
  const model = modelKeys.indexOf(f.model) !== -1 ? f.model : '';
  const modelPool = model ? parts.filter((x) => (x.model || FILTER_ETC) === model) : parts;

  const colorKeys = [];
  modelPool.forEach((x) => pushUnique(colorKeys, x.colorCode || FILTER_ETC));
  colorKeys.sort((a, b) => compareColorKeys(a, b, model));
  const color = colorKeys.indexOf(f.color) !== -1 ? f.color : '';
  const colorPool = color ? modelPool.filter((x) => (x.colorCode || FILTER_ETC) === color) : modelPool;

  const capKeys = [];
  colorPool.forEach((x) => pushUnique(capKeys, x.capacity || FILTER_ETC));
  capKeys.sort(compareCapacityKeys);

  return {
    models: modelKeys.map((v) => ({ value: v, label: modelLabelOf(v) })),
    colors: colorKeys.map((v) => ({ value: v, label: isEtc(v) ? '기타' : (COLOR_LABELS[v] || v) })),
    capacities: capKeys.map((v) => ({ value: v, label: isEtc(v) ? '기타' : v }))
  };
}

/* 상품이 바뀌었을 때 지금 고른 값 중 그 목록에 없는 것을 '전체'('')로 되돌린다. */
export function pruneStockFilter(products, filter) {
  const f = filter || {};
  const next = {
    model: f.model || '',
    color: f.color || '',
    capacity: f.capacity || '',
    inStock: !!f.inStock
  };
  if (next.model) {
    const models = stockFilterOptions(products, { model: next.model }).models;
    if (!models.some((o) => o.value === next.model)) next.model = '';
  }
  if (next.color) {
    const colors = stockFilterOptions(products, { model: next.model }).colors;
    if (!colors.some((o) => o.value === next.color)) next.color = '';
  }
  if (next.capacity) {
    const caps = stockFilterOptions(products, { model: next.model, color: next.color }).capacities;
    if (!caps.some((o) => o.value === next.capacity)) next.capacity = '';
  }
  return next;
}

export function isStockFilterActive(filter) {
  const f = filter || {};
  return !!(f.model || f.color || f.capacity || f.inStock);
}

/* 기종·색상·용량·재고 있음 조건을 모두 만족(AND)하는 상품만 돌려준다.
   원본 배열은 바꾸지 않는다. 검색어는 화면(app.js)에서 별칭까지 보고 거른다. */
export function filterStockProducts(products, filter) {
  const f = filter || {};
  const model = f.model || '';
  const color = f.color || '';
  const capacity = f.capacity || '';
  const inStock = !!f.inStock;
  return (products || []).filter((p) => {
    if (inStock && !((p && p.stock) > 0)) return false;
    if (!model && !color && !capacity) return true;
    const parts = stockFilterParts(p);
    if (model && (parts.model || FILTER_ETC) !== model) return false;
    if (color && (parts.colorCode || FILTER_ETC) !== color) return false;
    if (capacity && (parts.capacity || FILTER_ETC) !== capacity) return false;
    return true;
  });
}
