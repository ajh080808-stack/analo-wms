/* 에이블리 주문 붙여넣기 — 주문서 복사 텍스트 파서와 재고 상품 매칭

   에이블리는 공개 API·제휴 솔루션 없이는 자동 연동이 안 된다(2026-12-16 확인).
   그래서 에이블리 셀러스 주문 상세 화면을 통째로 복사(Ctrl+C)해 붙여넣으면
   아래 값을 읽어 analo-wms '송장 대기' 주문으로 등록한다.

   복사된 텍스트는 라벨과 값이 공백·줄바꿈 없이 붙어 나온다(HTML 표 복사 특성).
     수취인명강서율수취인 연락처010-7237-7754  →  수취인 강서율 / 연락처 010-7237-7754
     옵션정보실버/256G                        →  색상 실버 / 용량 256
     수량1결제 금액419,641원                  →  수량 1
   그래서 "라벨 뒤 ~ 다음 라벨 또는 줄바꿈 앞"을 잘라내는 규칙으로 읽는다.

   실제 예시(2026-12-17 사용자 제공):
     상품주문정보 조회 [685124133]
     주문상세정보
     상품명 [당일출고] 아이폰XS 최상급 공기계 세컨폰 배터리성능 100%
     주문상태상품 준비중주문접수일2026-12-17 14:07
     결제일2026-12-17 14:07
     주문자명 mayynight주문자 연락처010-7237-7754
     아이디mayynight@naver.com개인통관고유부호
     통관 일회용 인증번호-
     수량1결제 금액419,641원
     옵션정보실버/256G
     ...
     배송지정보
     수취인명강서율수취인 연락처010-7237-7754
     배송지 주소경기 부천시 원미구 신흥로 22 스카이파크 605호
     배송 메모현관 앞, 공동현관번호 없음

   이 파일은 DB 를 건드리지 않는다. 순수 함수만 둔다(단위 테스트: test/ably-parse-test.mjs). */

import { detectModel } from './parse.js';
import { formatLogenPhone } from './logenexcel.js';

/* shipments.store_id 값. channel.js 가 'ably' 접두사로 에이블리 핑크 배지를 붙인다. */
export const ABLY_STORE_ID = 'ABLY_MANUAL';
export const ABLY_SOURCE_MODE = 'MANUAL';

/* 에이블리 옵션·상품명에서 읽는 색상. 제품 SKU 의 색상 코드와 1:1 로 맞춘다.
   - 스그: 현장에서 쓰는 스페이스 그레이 준말
   - 매트블랙(MB)·제트블랙(JB): 아이폰 7 색상. '블랙'보다 먼저 잡아야 BK 로 새지 않는다
   - 로즈골드/골드, 스페이스 그레이/그레이 처럼 포함 관계가 있는 것도 긴 표기를 먼저 둔다 */
export const ABLY_COLORS = [
  { code: 'SG', label: '스페이스 그레이', pats: ['스페이스그레이', '스페이스 그레이', '스그', 'spacegray', 'space gray', 'space grey'] },
  { code: 'RG', label: '로즈 골드', pats: ['로즈골드', '로즈 골드', 'rosegold', 'rose gold'] },
  { code: 'MB', label: '매트블랙', pats: ['매트블랙', '매트 블랙', 'matteblack', 'matte black'] },
  { code: 'JB', label: '제트블랙', pats: ['제트블랙', '제트 블랙', 'jetblack', 'jet black'] },
  { code: 'SV', label: '실버', pats: ['실버', '은색', 'silver'] },
  { code: 'GD', label: '골드', pats: ['골드', 'gold'] },
  { code: 'RD', label: '레드', pats: ['레드', '빨강', '빨간색', 'red'] },
  { code: 'BK', label: '블랙', pats: ['블랙', '검정', '검은색', 'black'] },
  { code: 'WH', label: '화이트', pats: ['화이트', '흰색', 'white'] },
  { code: 'MN', label: '미드나잇', pats: ['미드나잇', 'midnight'] },
  { code: 'SL', label: '스타라이트', pats: ['스타라이트', 'starlight'] },
  { code: 'BL', label: '블루', pats: ['블루', '파랑', '파란색', 'blue'] },
  { code: 'GR', label: '그린', pats: ['그린', '초록', '초록색', 'green'] },
  { code: 'PP', label: '퍼플', pats: ['퍼플', '보라', '보라색', 'purple'] },
  { code: 'PK', label: '핑크', pats: ['핑크', '분홍', '분홍색', 'pink'] }
];

/* 주문서에 나오는 라벨들. 값 추출을 멈추는 자리(다음 라벨)로도 쓴다.
   길고 구체적인 라벨을 앞에 둔다(예: '상품 결제 금액' 이 '결제 금액' 보다 먼저). */
const LABEL_PATTERNS = [
  '상품주문정보\\s*조회', '주문\\s*상세\\s*정보', '결제\\s*상세\\s*정보',
  '배송지\\s*정보', '배송\\s*정보',
  '상품\\s*결제\\s*금액', '결제\\s*금액', '상품\\s*판매가', '회원\\s*할인', '쿠폰\\s*할인',
  '적립금\\s*할인', '결제수단\\s*할인금', '예상\\s*출고일', '상품준비시작일',
  '발송처리일', '배송완료일',
  '주문\\s*상태', '주문\\s*접수일', '결제\\s*일',
  '주문자\\s*명', '주문자\\s*연락처', '주문자\\s*아이디', '아이디',
  '개인통관고유부호', '통관\\s*일회용\\s*인증번호',
  '수취인\\s*명', '수취인\\s*연락처', '배송지\\s*주소', '배송\\s*메모', '배송\\s*메시지',
  '상품\\s*명', '옵션\\s*정보', '수량'
];

const STOP_LOOKAHEAD = '(?:' + LABEL_PATTERNS.join('|') + '|\\r?\\n|$)';

function cleanValue(value) {
  return String(value == null ? '' : value)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
}

/* 라벨 뒤 ~ 다음 라벨/줄바꿈 앞까지 잘라 낸다. */
function extractField(text, labelPattern) {
  const re = new RegExp('(?:' + labelPattern + ')[ \\t]*[:：]?[ \\t]*([\\s\\S]*?)(?=' + STOP_LOOKAHEAD + ')', 'i');
  const m = re.exec(text);
  return m ? cleanValue(m[1]) : '';
}

/* 기종 읽기. parse.js 의 detectModel 은 영문 'plus'/'max' 만 보므로
   에이블리 상품명에 흔한 '플러스'/'맥스'를 영문으로 바꿔 넘긴다.
   예: '아이폰 6 플러스' → 6PLUS, '아이폰 XS 맥스' → XSMAX */
export function detectAblyModel(text) {
  const s = String(text == null ? '' : text)
    .replace(/플러스/g, ' plus ')
    .replace(/맥스/g, ' max ');
  return detectModel(s);
}

/* 값의 색상 코드(SG, SV …)와 표기. 못 찾으면 null */
export function detectAblyColor(text) {
  const s = String(text == null ? '' : text).toLowerCase();
  if (!s.trim()) return null;
  for (let i = 0; i < ABLY_COLORS.length; i++) {
    const c = ABLY_COLORS[i];
    for (let j = 0; j < c.pats.length; j++) {
      if (s.indexOf(c.pats[j]) !== -1) return c;
    }
  }
  return null;
}

/* '256G' / '256GB' / '용량: 256' → 숫자 256. 없으면 null */
export function ablyStorageNumber(text) {
  const s = String(text == null ? '' : text);
  let m = s.match(/(\d{2,4})\s*(?:GB|G|기가바이트|기가)(?![a-z0-9])/i);
  if (m) {
    const n = parseInt(m[1], 10);
    return n > 0 ? n : null;
  }
  m = s.match(/(?:용량|저장\s*용량)\s*[:：]?\s*(\d{2,4})/);
  if (m) {
    const n = parseInt(m[1], 10);
    return n > 0 ? n : null;
  }
  return null;
}

/* 옵션정보 문자열 → { raw, color, colorLabel, storage }
   변형: '실버/256G', '256G/실버', '실버 / 256GB', '색상: 실버 / 용량: 256G', '스그/64G' */
export function parseAblyOption(raw) {
  const s = cleanValue(raw);
  const color = detectAblyColor(s);
  const storage = ablyStorageNumber(s);
  return {
    raw: s,
    color: color ? color.code : null,
    colorLabel: color ? color.label : null,
    storage: storage
  };
}

/* 배송 메모 정리: '-' 단독이면 빈칸, 그 밖의 문구는 그대로 둔다. */
export function normalizeAblyMemo(raw) {
  const s = cleanValue(raw);
  if (!s) return '';
  if (/^[-–—]+$/.test(s)) return '';
  if (/^[-–—]\s*$/.test(s)) return '';
  return s;
}

/* 붙여넣은 텍스트 → 주문 값(상품 매칭 전).
   반환: { ok, error, message, warnings[], orderNo, productName, optionRaw, qty,
           model, storage, color, colorLabel, recipient, recipientPhone, address, memo } */
export function parseAblyOrderText(rawText) {
  const text = String(rawText == null ? '' : rawText)
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ');
  const warnings = [];
  const fail = (error, message) => ({
    ok: false, error: error, message: message, warnings: warnings,
    orderNo: '', productName: '', optionRaw: '', qty: 1,
    model: null, storage: null, color: null, colorLabel: null,
    recipient: '', recipientPhone: '', address: '', memo: ''
  });

  if (!text.trim()) {
    return fail('empty', '붙여넣은 내용이 없습니다. 에이블리 주문서를 통째로 복사해 붙여넣어 주세요.');
  }

  /* 주문번호: '상품주문정보 조회 [685124133]' */
  let orderNo = '';
  const om = text.match(/상품주문정보\s*조회\s*\[?\s*([0-9][0-9\s-]{4,22})\s*\]?/);
  if (om) orderNo = om[1].replace(/\D/g, '');
  if (!orderNo) {
    const m2 = text.match(/\[(\d{7,15})\]/);
    if (m2) orderNo = m2[1];
  }

  const productName = extractField(text, '상품\\s*명');
  const optionRaw = extractField(text, '옵션\\s*정보');
  const recipient = extractField(text, '수취인\\s*명');
  const recipientPhoneRaw = extractField(text, '수취인\\s*연락처');
  const address = extractField(text, '배송지\\s*주소');
  let memoRaw = extractField(text, '배송\\s*메모');
  if (!memoRaw) memoRaw = extractField(text, '배송\\s*메시지');

  /* 에이블리 주문서가 아닌 글(주문번호도 수취인도 없음) */
  if (!orderNo && !recipient && !productName) {
    return fail('not_ably_order', '에이블리 주문서에서 읽을 수 있는 내용이 없습니다. 주문 상세 화면을 통째로 복사해 붙여넣어 주세요.');
  }
  if (!orderNo) {
    return fail('order_no_missing', '주문번호를 찾지 못했습니다. 주문서 맨 위의 "상품주문정보 조회 [번호]"까지 함께 복사해 주세요.');
  }
  if (!recipient) {
    return fail('recipient_missing', '수취인 이름을 찾지 못했습니다. "배송지정보"의 수취인명까지 함께 복사해 주세요.');
  }

  /* 수량: '수량1결제 금액…' → 1. 없으면 1 */
  const qtyRaw = extractField(text, '수량');
  let qty = 1;
  const qm = qtyRaw.match(/\d{1,3}/);
  if (qm) qty = parseInt(qm[0], 10) || 1;
  if (qty < 1) qty = 1;
  if (qty > 999) qty = 999;

  /* 기종은 상품명에서, 용량·색상은 옵션정보에서 먼저 찾고 옵션에 없으면 상품명에서 찾는다 */
  let model = detectAblyModel(productName);
  if (!model && productName) model = detectAblyModel('아이폰 ' + productName);
  const opt = parseAblyOption(optionRaw);
  let storage = opt.storage;
  let color = opt.color;
  let colorLabel = opt.colorLabel;

  if (storage == null) {
    storage = ablyStorageNumber(productName);
    if (storage != null) warnings.push('옵션정보에서 용량을 읽지 못해 상품명에서 읽었습니다.');
  }
  if (!color) {
    const fromName = detectAblyColor(productName);
    if (fromName) {
      color = fromName.code;
      colorLabel = fromName.label;
      warnings.push('옵션정보에서 색상을 읽지 못해 상품명에서 읽었습니다.');
    }
  }
  if (!model) warnings.push('상품명에서 기종을 읽지 못했습니다. 미리보기에서 상품을 직접 골라 주세요.');
  if (storage == null) warnings.push('옵션에서 용량을 읽지 못했습니다. 미리보기에서 상품을 직접 골라 주세요.');
  if (!color) warnings.push('옵션에서 색상을 읽지 못했습니다. 미리보기에서 상품을 직접 골라 주세요.');

  const recipientPhone = formatLogenPhone(recipientPhoneRaw);
  const addressClean = address;
  const memo = normalizeAblyMemo(memoRaw);

  return {
    ok: true,
    error: null,
    message: '',
    warnings: warnings,
    orderNo: orderNo,
    productName: productName,
    optionRaw: optionRaw,
    qty: qty,
    model: model || null,
    storage: storage,
    color: color || null,
    colorLabel: colorLabel || null,
    recipient: recipient,
    recipientPhone: recipientPhone,
    address: addressClean,
    memo: memo
  };
}

/* 재고 상품 한 건의 기종·용량·색상. SKU('IP-XS-256-SV')가 가장 정확하고,
   형식이 다르면 상품명에서 읽는다. */
export function ablyProductSpec(product) {
  if (!product || !product.sku) return null;
  const sku = String(product.sku).trim().toUpperCase();
  const m = sku.match(/^IP-(.+)-(\d{2,4})-([A-Z]{2,3})$/);
  if (m) {
    return {
      sku: String(product.sku),
      name: product.name || '',
      stock: Number(product.stock || 0),
      model: m[1].toUpperCase(),
      storage: parseInt(m[2], 10),
      color: m[3]
    };
  }
  const name = String(product.name || '');
  const model = detectAblyModel(name) || detectAblyModel('아이폰 ' + name);
  const storage = ablyStorageNumber(name);
  const c = detectAblyColor(name);
  return {
    sku: String(product.sku),
    name: product.name || '',
    stock: Number(product.stock || 0),
    model: model || null,
    storage: storage,
    color: c ? c.code : null
  };
}

/* 주문(기종·용량·색상)에 가장 맞는 재고 상품을 고른다.
   - exact: 기종+용량+색상이 모두 맞는 상품이 정확히 하나
   - partial: 가까운 상품을 골라 두었으니 미리보기에서 확인이 필요함
   - none: 같은 기종 상품이 없음(직접 고르게) */
export function matchAblyProduct(order, products) {
  const out = { sku: '', matchType: 'none', candidates: [], warnings: [] };
  if (!order) return out;
  if (!order.model) {
    out.warnings.push('기종을 읽지 못해 상품을 자동으로 고르지 못했습니다. 미리보기에서 골라 주세요.');
    return out;
  }
  const specs = (products || []).map(ablyProductSpec).filter(Boolean);
  const sameModel = specs.filter((s) => s.model === order.model);
  if (!sameModel.length) {
    out.warnings.push('재고에 아이폰 ' + order.model + ' 상품이 없습니다. 미리보기에서 상품을 직접 골라 주세요.');
    return out;
  }

  const hasStorage = order.storage != null;
  const hasColor = !!order.color;
  const scored = sameModel.map((s) => {
    let score = 10;
    if (hasStorage && s.storage === order.storage) score += 40;
    if (hasColor && s.color === order.color) score += 40;
    if (hasStorage && hasColor && s.storage === order.storage && s.color === order.color) score += 10;
    return { spec: s, score: score };
  }).sort((a, b) => (b.score - a.score) || String(a.spec.sku).localeCompare(String(b.spec.sku)));

  out.candidates = scored.map((x) => x.spec.sku);
  const top = scored[0];
  const tied = scored.filter((x) => x.score === top.score);

  if (hasStorage && hasColor && top.score >= 100 && tied.length === 1) {
    out.sku = top.spec.sku;
    out.matchType = 'exact';
    return out;
  }

  out.sku = top.spec.sku;
  out.matchType = 'partial';
  if (!hasColor || !hasStorage) {
    out.warnings.push('기종·용량·색상을 모두 읽지 못해 가장 가까운 상품을 골라 두었습니다. 미리보기에서 확인해 주세요.');
  } else if (top.score < 100) {
    out.warnings.push('옵션(' + (order.colorLabel || order.color) + ' / ' + order.storage + 'GB)과 정확히 맞는 재고 상품이 없어 가장 가까운 상품을 골라 두었습니다. 미리보기에서 확인해 주세요.');
  } else if (tied.length > 1) {
    out.warnings.push('같은 조건의 재고 상품이 ' + tied.length + '개라 하나를 골라 두었습니다. 미리보기에서 확인해 주세요.');
  }
  return out;
}

/* 붙여넣은 텍스트 + 재고 상품 목록 → 미리보기용 전체 결과 */
export function parseAblyOrder(rawText, products) {
  const base = parseAblyOrderText(rawText);
  if (!base.ok) {
    return Object.assign({}, base, { sku: '', matchType: 'none', candidates: [] });
  }
  const match = matchAblyProduct(base, products);
  return Object.assign({}, base, {
    sku: match.sku,
    matchType: match.matchType,
    candidates: match.candidates,
    warnings: (base.warnings || []).concat(match.warnings || [])
  });
}

/* 재고 목록에서 미리보기 드롭다운에 넣을 순서: 기종→색상→용량 순서를 모르면 SKU 순.
   (화면은 stockname.js 의 compareStockOrder 로 정렬해 넘긴다) */
export function ablyProductOptionLabel(product) {
  if (!product) return '';
  const stock = Number(product.stock || 0);
  return (product.name || product.sku) + '  ·  ' + product.sku + '  ·  재고 ' + stock;
}
