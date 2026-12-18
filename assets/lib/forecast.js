/* 판매·발주 (스마트스토어 판매 기준) — 화면 보조 모듈

   서버(analo-sync)의 GET /wms/analytics/stock-forecast 하나만 부른다(읽기 전용).
   이 파일이 정하는 것
   - 기준 기간·목표 보유일수 요청 모양과 오류 문구
   - 상태 칩·기종/색상/용량·검색 필터와 정렬
   - 상단 그래프 3종의 데이터(일별 판매 추이 SVG, 재고 vs 판매량 막대, 남은 일수 게이지)
   - 발주 목록 복사 문구와 CSV(엑셀) 텍스트

   재고·금액은 이 화면에서 절대 바뀌지 않는다. 서버도 읽기만 한다. */

export const FORECAST_PERIODS = ['weighted', '7', '14', '30'];
export const FORECAST_TARGETS = [14, 21, 30];

export const FORECAST_STATUS_LABELS = {
  SOLD_OUT: '품절',
  URGENT: '긴급',
  WARN: '주의',
  ENOUGH: '여유',
  LOW_ROTATION: '저회전',
  NO_SALES: '판매없음'
};

/* 상태 칩 순서 — 발주에 쓰는 것부터 */
export const FORECAST_STATUS_CHIPS = [
  { key: '', label: '전체' },
  { key: 'ORDER', label: '발주대상' },
  { key: 'SOLD_OUT', label: '품절' },
  { key: 'URGENT', label: '긴급' },
  { key: 'WARN', label: '주의' },
  { key: 'ENOUGH', label: '여유' },
  { key: 'LOW_ROTATION', label: '저회전(주문 불필요)' },
  { key: 'NO_SALES', label: '판매없음' }
];

export const FORECAST_FLAG_LABELS = {
  BULK_ORDER: '대량주문 포함',
  LONG_STOCKOUT: '장기품절 의심',
  LOW_CONFIDENCE: '데이터 축적 중'
};

export function statusLabel(code) {
  return FORECAST_STATUS_LABELS[code] || String(code || '');
}

export function flagLabel(code) {
  return FORECAST_FLAG_LABELS[code] || String(code || '');
}

export function escHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

/* ---------------- 서버 호출 ---------------- */

export function buildForecastQuery(params) {
  const p = params || {};
  const period = FORECAST_PERIODS.includes(String(p.period)) ? String(p.period) : 'weighted';
  const target = FORECAST_TARGETS.includes(Number(p.targetDays)) ? Number(p.targetDays) : 21;
  return 'period=' + encodeURIComponent(period) + '&target_days=' + target;
}

export function forecastErrorMessage(status, body) {
  const fromServer = body && typeof body.message === 'string' ? body.message.trim() : '';
  if (fromServer) return fromServer;
  if (status === 401) return '로그인이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요';
  if (status === 403) return '판매 분석을 볼 권한이 없습니다. 관리자에게 요청하세요';
  if (status === 503) return '판매 분석 데이터를 지금 읽을 수 없습니다. 잠시 후 다시 시도해 주세요';
  return status ? '판매 분석을 불러오지 못했습니다 (HTTP ' + status + ')' : '서버에 연결하지 못했습니다';
}

/* 서버 호출 1회. 반환 { ok, status, code, message, body } */
export async function fetchForecast(opts) {
  const o = opts || {};
  const base = String(o.syncUrl || '').replace(/\/+$/, '');
  if (!base) return { ok: false, status: 0, code: 'no_sync_url', message: '서버 주소가 설정되지 않았습니다(assets/config.js)' };
  const doFetch = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { ok: false, status: 0, code: 'no_fetch', message: '이 브라우저에서는 실행할 수 없습니다' };
  const headers = { Accept: 'application/json' };
  if (o.token) headers.Authorization = 'Bearer ' + o.token;
  let res = null;
  try {
    res = await doFetch(base + '/wms/analytics/stock-forecast?' + buildForecastQuery(o), { method: 'GET', headers: headers });
  } catch (e) {
    return { ok: false, status: 0, code: 'network', message: '서버에 연결하지 못했습니다. 네트워크를 확인해 주세요' };
  }
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  if (res.ok && body && body.ok === true) return { ok: true, status: res.status, code: 'ok', message: '', body: body };
  return {
    ok: false,
    status: res.status,
    code: (body && body.code) || 'http_' + res.status,
    message: forecastErrorMessage(res.status, body),
    body: body
  };
}

/* ---------------- 필터·정렬 ---------------- */

export function forecastFilterOptions(items) {
  const models = new Set(), colors = new Map(), caps = new Set();
  (items || []).forEach((it) => {
    if (it.model) models.add(it.model);
    if (it.color) colors.set(it.color, it.color_label || it.color);
    if (it.capacity) caps.add(it.capacity);
  });
  const byCap = (a, b) => parseInt(a, 10) - parseInt(b, 10);
  return {
    models: Array.from(models).sort((a, b) => String(a).localeCompare(String(b), 'ko', { numeric: true })),
    colors: Array.from(colors.entries()).map(([code, label]) => ({ code: code, label: label })),
    capacities: Array.from(caps).sort(byCap)
  };
}

export function filterForecast(items, filter) {
  const f = filter || {};
  const q = String(f.q || '').trim().toLowerCase();
  return (items || []).filter((it) => {
    if (f.status === 'ORDER') {
      if (!(Number(it.recommended_qty) > 0)) return false;
    } else if (f.status) {
      if (it.status !== f.status) return false;
    }
    if (f.model && it.model !== f.model) return false;
    if (f.color && it.color !== f.color) return false;
    if (f.capacity && it.capacity !== f.capacity) return false;
    if (q) {
      const hay = (String(it.sku || '') + ' ' + String(it.name || '')).toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
}

const STATUS_RANK = { SOLD_OUT: 0, URGENT: 1, WARN: 2, ENOUGH: 3, LOW_ROTATION: 4, NO_SALES: 5 };

export function sortForecast(items, sortKey) {
  const list = (items || []).slice();
  const key = String(sortKey || 'urgent');
  if (key === 'sold') {
    return list.sort((a, b) => (b.sold_30 - a.sold_30) || (b.daily_avg - a.daily_avg) || String(a.sku).localeCompare(String(b.sku)));
  }
  if (key === 'stock') {
    return list.sort((a, b) => (b.stock - a.stock) || (b.sold_30 - a.sold_30) || String(a.sku).localeCompare(String(b.sku)));
  }
  if (key === 'order') {
    return list.sort((a, b) => (b.recommended_qty - a.recommended_qty) || (b.sold_30 - a.sold_30) || String(a.sku).localeCompare(String(b.sku)));
  }
  // 품절 임박순: 상태 우선순위 → 남은 일수 → 최근 30일 판매
  return list.sort((a, b) => {
    const ra = STATUS_RANK[a.status] != null ? STATUS_RANK[a.status] : 9;
    const rb = STATUS_RANK[b.status] != null ? STATUS_RANK[b.status] : 9;
    if (ra !== rb) return ra - rb;
    const da = a.days_left == null ? 1e6 : a.days_left;
    const db = b.days_left == null ? 1e6 : b.days_left;
    if (da !== db) return da - db;
    return (b.sold_30 - a.sold_30) || String(a.sku).localeCompare(String(b.sku));
  });
}

export function countForecast(items) {
  const out = { total: 0, orderSku: 0, orderQty: 0, byStatus: {} };
  (items || []).forEach((it) => {
    out.total += 1;
    if (Number(it.recommended_qty) > 0) { out.orderSku += 1; out.orderQty += Number(it.recommended_qty); }
    out.byStatus[it.status] = (out.byStatus[it.status] || 0) + 1;
  });
  return out;
}

/* ---------------- 그래프 데이터 ---------------- */

function fmtInt(n) { return String(Math.round(Number(n) || 0)); }

/* ① 최근 30일 일별 판매 추이 — 막대(일 판매) + 7일 이동평균 선. 경량 인라인 SVG(외부 라이브러리 없음) */
export function dailyChartSvg(daily) {
  const rows = Array.isArray(daily) ? daily : [];
  const W = 640, H = 220, L = 34, R = 10, T = 14, B = 30;
  const plotW = W - L - R, plotH = H - T - B;
  if (!rows.length) {
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="일별 판매 추이 없음" style="width:100%;height:auto;display:block">' +
      '<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" font-size="13" fill="#66717d">판매 기록이 아직 없습니다</text></svg>';
  }
  let maxV = 1;
  rows.forEach((r) => {
    maxV = Math.max(maxV, Number(r.qty) || 0, Math.ceil(Number(r.ma7) || 0));
  });
  // 보기 좋은 눈금: 4칸이 딱 떨어지는 간격을 고른다(예: 50 → 0·13·25처럼 어중간한 숫자가 안 나오게)
  const niceSteps = [1, 2, 5, 10, 20, 25, 50, 100, 150, 200, 250, 300, 400, 500, 1000, 2000, 5000];
  let gStep = niceSteps.find((v) => v * 4 >= maxV);
  if (!gStep) gStep = Math.ceil(maxV / 4);
  const top = gStep * 4;
  const y = (v) => (T + plotH - (Math.min(v, top) / top) * plotH);
  const n = rows.length;
  const slot = plotW / n;
  const barW = Math.max(2, slot * 0.68);

  // 앱 전역 CSS(svg { fill:none; stroke:currentColor; stroke-width:1.6 })가 막대·글자에도 상속되므로
  // 루트에서 stroke:none 으로 끊고, 선(눈금·추세선)에만 stroke 를 직접 준다.
  let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="최근 ' + n + '일 일별 판매 추이" preserveAspectRatio="xMidYMid meet" style="width:100%;height:auto;display:block;stroke:none">';
  // 가로 눈금선 4개
  for (let g = 0; g <= 4; g++) {
    const v = gStep * g;
    const gy = y(v);
    svg += '<line x1="' + L + '" y1="' + gy.toFixed(1) + '" x2="' + (W - R) + '" y2="' + gy.toFixed(1) + '" stroke="#e3e7ec" stroke-width="1"' + (g === 0 ? '' : ' stroke-dasharray="3 3"') + '/>';
    svg += '<text x="' + (L - 5) + '" y="' + (gy + 3.5).toFixed(1) + '" text-anchor="end" font-size="10" fill="#66717d">' + fmtInt(v) + '</text>';
  }
  // 막대
  rows.forEach((r, i) => {
    const q = Math.max(0, Number(r.qty) || 0);
    const x = L + slot * i + (slot - barW) / 2;
    const bh = (q / top) * plotH;
    const by = T + plotH - bh;
    const tip = (r.label || r.date || '') + ' · ' + fmtInt(q) + '대';
    svg += '<g data-fc-day="' + escHtml(r.date || '') + '" data-fc-tip="' + escHtml(tip) + '" style="cursor:pointer">' +
      '<rect x="' + (L + slot * i).toFixed(1) + '" y="' + T + '" width="' + slot.toFixed(1) + '" height="' + plotH + '" fill="transparent" stroke="none"/>' +
      '<rect x="' + x.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + Math.max(0, bh).toFixed(1) + '" rx="1.5" fill="' + (q > 0 ? '#2f6fed' : '#e3e7ec') + '" stroke="none"/>' +
      (q > 0 ? '<title>' + escHtml(tip) + '</title>' : '') +
      '</g>';
  });
  // 7일 이동평균 선
  const pts = [];
  rows.forEach((r, i) => {
    if (r.ma7 == null) return;
    const px = L + slot * i + slot / 2;
    pts.push(px.toFixed(1) + ',' + y(Number(r.ma7) || 0).toFixed(1));
  });
  if (pts.length > 1) {
    svg += '<polyline points="' + pts.join(' ') + '" fill="none" stroke="#0f151b" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>';
  }
  // X축 라벨: 5일 간격 + 마지막 날
  rows.forEach((r, i) => {
    if (i % 5 !== 0 && i !== n - 1) return;
    const lx = L + slot * i + slot / 2;
    svg += '<text x="' + lx.toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" font-size="10" fill="#66717d">' + escHtml(r.label || '') + '</text>';
  });
  svg += '</svg>';
  return svg;
}

/* ② 인기/품절임박 상품 현재 재고 vs 판매량 비교 바 — 상위 N개 */
export function stockVsSalesRows(items, n) {
  const rank = (it) => (STATUS_RANK[it.status] != null ? STATUS_RANK[it.status] : 9);
  const list = (items || [])
    .filter((it) => it.status !== 'NO_SALES' && (Number(it.sold_30) > 0 || Number(it.stock) > 0))
    .slice()
    .sort((a, b) => (rank(a) - rank(b)) || (b.sold_30 - a.sold_30) || (a.stock - b.stock));
  const picked = list.slice(0, n || 8);
  const max = picked.reduce((m, it) => Math.max(m, Number(it.stock) || 0, Number(it.sold_7) || 0, Number(it.sold_30) || 0), 1);
  return picked.map((it) => ({
    sku: it.sku,
    label: it.name,
    stock: Number(it.stock) || 0,
    sold: Number(it.sold_30) || 0,
    status: it.status,
    max: max
  }));
}

/* ③ 남은 예상 일수 게이지 — 품절·긴급·주의(발주 대상) 상위 N개 */
export function gaugeRows(items, n) {
  return (items || [])
    .filter((it) => ['SOLD_OUT', 'URGENT', 'WARN'].includes(it.status))
    .slice()
    .sort((a, b) => {
      const da = a.days_left == null ? (a.status === 'SOLD_OUT' ? -1 : 1e6) : a.days_left;
      const db = b.days_left == null ? (b.status === 'SOLD_OUT' ? -1 : 1e6) : b.days_left;
      return (da - db) || (b.sold_30 - a.sold_30);
    })
    .slice(0, n || 8)
    .map((it) => ({
      sku: it.sku,
      label: it.name,
      status: it.status,
      statusLabel: statusLabel(it.status),
      daysLeft: it.days_left,
      daysLabel: it.days_label,
      stock: Number(it.stock) || 0,
      sold30: Number(it.sold_30) || 0,
      pct: it.days_left == null ? 0 : Math.max(0, Math.min(100, (Number(it.days_left) / 30) * 100))
    }));
}

export function gaugeTone(status) {
  if (status === 'SOLD_OUT') return 'out';
  if (status === 'URGENT') return 'urgent';
  if (status === 'WARN') return 'warn';
  return 'ok';
}

/* ---------------- 복사 · CSV ---------------- */

export function forecastOrderText(payload) {
  const body = payload || {};
  const items = (body.items || []).filter((it) => Number(it.recommended_qty) > 0);
  const p = body.params || {};
  const today = body.today || '';
  const head = '[아날로 발주목록 ' + today + ' · 스마트스토어 판매 기준 · 목표 보유 ' + (p.target_days != null ? p.target_days : 21) + '일]';
  if (!items.length) return head + '\n발주 필요 상품이 없습니다.';
  const lines = items.map((it) => {
    const tail = it.days_label && it.days_label !== '-' ? ' (' + it.status_label + ' · ' + it.days_label + ')' : ' (' + it.status_label + ')';
    return '- ' + it.name + ' (' + it.sku + '): ' + it.recommended_qty + '대' + tail;
  });
  const total = items.reduce((s, it) => s + Number(it.recommended_qty || 0), 0);
  return head + '\n' + lines.join('\n') + '\n합계 ' + items.length + '종 ' + total + '대';
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/* CSV(엑셀) 다운로드용 텍스트. 맨 앞 BOM(﻿)은 엑셀 한글 깨짐 방지용. */
export function forecastCsv(items, params) {
  const p = params || {};
  const header = ['상태', 'SKU', '상품명', '기종', '색상', '용량', '현재고', '7일판매', '14일판매', '30일판매', '60일판매',
    '일평균판매', '남은예상일수', '예상품절일', '목표보유일수', '권장발주수량', '비고'];
  const rows = (items || []).map((it) => [
    it.status_label || statusLabel(it.status), it.sku, it.name, it.model, it.color_label || it.color, it.capacity,
    it.stock, it.sold_7, it.sold_14, it.sold_30, it.sold_60, Number(it.daily_avg || 0).toFixed(2),
    it.days_label || '-', it.stockout_date || '-', p.targetDays != null ? p.targetDays : 21,
    it.recommended_qty, (it.flags || []).map(flagLabel).join(' ')
  ]);
  const text = [header].concat(rows).map((r) => r.map(csvCell).join(',')).join('\r\n');
  return '\ufeff' + text + '\r\n';
}

export function forecastCsvFileName(today) {
  return 'analo-발주추천-' + String(today || 'today').replace(/[^0-9-]/g, '') + '.csv';
}
