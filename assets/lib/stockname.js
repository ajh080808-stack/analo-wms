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
