/* 판매·발주(스마트스토어 판매 기준) 화면 규칙 검증 (DB·서버 없이)
   1. 상태 이름 · 서버 요청 주소 · 오류 문구
   2. 상태 칩(발주대상·품절·긴급·주의·여유·저회전·판매없음) + 기종/색상/용량/검색 필터 + 정렬
   3. 그래프 3종 데이터: 일별 판매 추이 SVG · 재고 vs 판매량 막대 · 남은 일수 게이지
   4. 발주 목록 복사 문구 · CSV(BOM·헤더·이스케이프)
   5. 화면 배선: index.html(상단·하단 탭, 새 화면 요소) · app.js · CSS(모바일 카드형) */

const lib = await import('../assets/lib/forecast.js');
const {
  buildForecastQuery, fetchForecast, forecastErrorMessage, forecastFilterOptions, filterForecast,
  sortForecast, countForecast, dailyChartSvg, stockVsSalesRows, gaugeRows, gaugeTone,
  forecastOrderText, forecastCsv, forecastCsvFileName, statusLabel, flagLabel, escHtml
} = lib;
const { readFileSync } = await import('node:fs');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 표본: 실제 API 응답(items)과 같은 모양 ---------- */
const ITEMS = [
  { sku: 'IP-SE-16-SG', name: '아이폰 SE 스페이스 그레이 16GB', model: 'SE', capacity: '16GB', color: 'SG', color_label: '스페이스 그레이',
    stock: 0, sold_7: 3, sold_14: 8, sold_30: 15, sold_60: 22, daily_avg: 0.529, days_left: 0, days_label: '품절',
    stockout_date: '2026-12-18', stockout_label: '품절', gauge: 0, status: 'SOLD_OUT', status_label: '품절', recommended_qty: 15, flags: [] },
  { sku: 'IP-6S-64-RG', name: '아이폰 6S 로즈 골드 64GB', model: '6S', capacity: '64GB', color: 'RG', color_label: '로즈 골드',
    stock: 1, sold_7: 5, sold_14: 9, sold_30: 16, sold_60: 25, daily_avg: 0.657, days_left: 1.5, days_label: '1.5일',
    stockout_date: '2026-12-19', stockout_label: '12/19', gauge: 1.5, status: 'URGENT', status_label: '긴급', recommended_qty: 17, flags: [] },
  { sku: 'IP-SE-32-SG', name: '아이폰 SE 스페이스 그레이 32GB', model: 'SE', capacity: '32GB', color: 'SG', color_label: '스페이스 그레이',
    stock: 5, sold_7: 10, sold_14: 18, sold_30: 23, sold_60: 35, daily_avg: 1.189, days_left: 4.2, days_label: '4.2일',
    stockout_date: '2026-12-22', stockout_label: '12/22', gauge: 4.2, status: 'URGENT', status_label: '긴급', recommended_qty: 28, flags: [] },
  { sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', model: 'XS', capacity: '256GB', color: 'SV', color_label: '실버',
    stock: 10, sold_7: 14, sold_14: 22, sold_30: 39, sold_60: 55, daily_avg: 1.667, days_left: 6.0, days_label: '6.0일',
    stockout_date: '2026-12-23', stockout_label: '12/23', gauge: 6.0, status: 'WARN', status_label: '주의', recommended_qty: 36, flags: ['BULK_ORDER'] },
  { sku: 'IP-6S-32-SV', name: '아이폰 6S 실버 32GB', model: '6S', capacity: '32GB', color: 'SV', color_label: '실버',
    stock: 23, sold_7: 12, sold_14: 25, sold_30: 41, sold_60: 70, daily_avg: 1.58, days_left: 14.6, days_label: '14.6일',
    stockout_date: '2027-01-01', stockout_label: '1/1', gauge: 14.6, status: 'ENOUGH', status_label: '여유', recommended_qty: 20, flags: [] },
  { sku: 'IP-7-128-MB', name: '아이폰 7 매트블랙 128GB', model: '7', capacity: '128GB', color: 'MB', color_label: '매트블랙',
    stock: 1, sold_7: 0, sold_14: 1, sold_30: 1, sold_60: 2, daily_avg: 0.033, days_left: null, days_label: '-',
    stockout_date: null, stockout_label: '-', gauge: null, status: 'LOW_ROTATION', status_label: '저회전', recommended_qty: 0, flags: [] },
  { sku: 'IP-5S-64-GD', name: '아이폰 5S 골드 64GB', model: '5S', capacity: '64GB', color: 'GD', color_label: '골드',
    stock: 1, sold_7: 0, sold_14: 0, sold_30: 0, sold_60: 0, daily_avg: 0, days_left: null, days_label: '-',
    stockout_date: null, stockout_label: '-', gauge: null, status: 'NO_SALES', status_label: '판매없음', recommended_qty: 0, flags: ['LONG_STOCKOUT'] }
];

const PAYLOAD = {
  ok: true, today: '2026-12-18', store: 'NAVER_MAIN', source_label: '스마트스토어 판매 기준',
  params: { period: 'weighted', target_days: 21, lead_days: 3, buffer_days: 3, min_q30: 3, urgent_days: 5, warn_days: 10 },
  items: ITEMS
};
const DAILY = Array.from({ length: 30 }, (_, i) => ({
  date: '2026-12-' + String(i < 13 ? 18 + (i - 12) + 12 : i - 12).padStart(2, '0'),
  label: '12/' + (i + 1), qty: i % 7 === 0 ? 0 : (i % 5) + 1, ma7: i < 6 ? null : 6.5
}));

/* ---------- 1. 요청 주소 · 문구 ---------- */
check(buildForecastQuery({}) === 'period=weighted&target_days=21', '기본 요청 = 가중·목표 21일');
check(buildForecastQuery({ period: '7', targetDays: 30 }) === 'period=7&target_days=30', '기간 7일·목표 30일');
check(buildForecastQuery({ period: '99', targetDays: 5 }) === 'period=weighted&target_days=21', '잘못된 값은 기본값으로');
check(statusLabel('URGENT') === '긴급' && statusLabel('NOPE') === 'NOPE', '상태 이름');
check(flagLabel('BULK_ORDER') === '대량주문 포함' && flagLabel('LONG_STOCKOUT') === '장기품절 의심', '경고 태그 이름');
check(forecastErrorMessage(401, null).includes('로그인'), '401 문구');
check(forecastErrorMessage(403, null).includes('권한'), '403 문구');
check(forecastErrorMessage(500, { message: '서버가 보낸 문구' }) === '서버가 보낸 문구', '서버 문구 우선');
check(escHtml('<b>"x"</b>') === '&lt;b&gt;&quot;x&quot;&lt;/b&gt;', 'HTML 이스케이프');

let seen = null;
const fakeFetch = async (url, init) => {
  seen = { url, init };
  return { ok: true, status: 200, json: async () => PAYLOAD };
};
const got = await fetchForecast({ syncUrl: 'https://sync.analo.kr/', token: 'tok-1', fetchImpl: fakeFetch, period: 'weighted', targetDays: 21 });
check(got.ok === true && got.body.today === '2026-12-18', 'fetchForecast 성공');
check(seen.url === 'https://sync.analo.kr/wms/analytics/stock-forecast?period=weighted&target_days=21', '주소에 슬래시 중복 없음', seen.url);
check(seen.init.headers.Authorization === 'Bearer tok-1', 'Bearer 토큰 첨부');
const denied = await fetchForecast({ syncUrl: 'https://sync.analo.kr', token: 'x', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ code: 'unauthorized' }) }) });
check(denied.ok === false && denied.code === 'unauthorized' && denied.message.includes('로그인'), '401 처리');
const noUrl = await fetchForecast({ syncUrl: '' });
check(noUrl.ok === false && noUrl.code === 'no_sync_url', '서버 주소 없음');

/* ---------- 2. 필터·정렬 ---------- */
const orderOnly = filterForecast(ITEMS, { status: 'ORDER' });
check(orderOnly.length === 5 && orderOnly.every((x) => x.recommended_qty > 0), '발주대상 = 권장 발주 > 0 만');
check(!orderOnly.some((x) => x.sku === 'IP-7-128-MB' || x.sku === 'IP-5S-64-GD'), '재고 1개여도 저회전·판매없음은 발주 대상에서 제외');
check(orderOnly.some((x) => x.sku === 'IP-SE-32-SG'), '재고 5개여도 빨리 팔리면 발주 대상에 포함');
check(filterForecast(ITEMS, { status: 'LOW_ROTATION' }).length === 1, '상태 저회전 필터');
check(filterForecast(ITEMS, { status: 'NO_SALES' })[0].sku === 'IP-5S-64-GD', '상태 판매없음 필터');
check(filterForecast(ITEMS, { model: 'SE' }).length === 2, '기종 필터(SE 2종)');
check(filterForecast(ITEMS, { color: 'SG' }).length === 2, '색상 필터(스그 2종)');
check(filterForecast(ITEMS, { capacity: '64GB' }).length === 2, '용량 필터(64GB 2종)');
check(filterForecast(ITEMS, { model: 'SE', color: 'SG', capacity: '32GB' })[0].sku === 'IP-SE-32-SG', '기종·색상·용량 AND');
check(filterForecast(ITEMS, { q: '로즈' }).length === 1, '검색어(상품명)');
check(filterForecast(ITEMS, { q: 'ip-se' }).length === 2, '검색어(SKU, 대소문자 무시)');

const opt = forecastFilterOptions(ITEMS);
check(opt.models.join(',') === '5S,6S,7,SE,XS', '기종 옵션 정렬', opt.models);
check(opt.capacities.join(',') === '16GB,32GB,64GB,128GB,256GB', '용량 숫자 오름차순', opt.capacities);
check(opt.colors.length === 5 && opt.colors[0].code === 'GD' || opt.colors.some((c) => c.code === 'RG' && c.label === '로즈 골드'), '색상 코드·이름');

const urgentOrder = sortForecast(ITEMS, 'urgent').map((x) => x.sku);
check(urgentOrder.join(',') === 'IP-SE-16-SG,IP-6S-64-RG,IP-SE-32-SG,IP-XS-256-SV,IP-6S-32-SV,IP-7-128-MB,IP-5S-64-GD', '품절→긴급→주의→여유→저회전→판매없음 순', urgentOrder);
check(urgentOrder[1] === 'IP-6S-64-RG' && urgentOrder[2] === 'IP-SE-32-SG', '긴급은 남은 일수 짧은 순(1.5일 → 4.2일)');
check(sortForecast(ITEMS, 'sold')[0].sku === 'IP-6S-32-SV', '많이 팔리는 순(30일 41대)');
check(sortForecast(ITEMS, 'stock')[0].sku === 'IP-6S-32-SV', '재고 많은 순(23개)');
check(sortForecast(ITEMS, 'order')[0].sku === 'IP-XS-256-SV', '권장 발주 많은 순(36대)');
const cnt = countForecast(ITEMS);
check(cnt.total === 7 && cnt.orderSku === 5 && cnt.orderQty === 15 + 17 + 28 + 36 + 20, '표시 건수·발주 합계', cnt);
check(cnt.byStatus.SOLD_OUT === 1 && cnt.byStatus.URGENT === 2, '상태별 건수');

/* ---------- 3. 그래프 ---------- */
const svg = dailyChartSvg(DAILY);
check(svg.startsWith('<svg viewBox="0 0 640 220"') && svg.includes('width:100%'), '일별 차트 SVG viewBox + 반응형');
check((svg.match(/data-fc-day=/g) || []).length === 30, '막대 30개(30일)');
check(svg.includes('<polyline') && svg.includes('#0f151b'), '7일 이동평균 선');
check(svg.includes('12/1') && svg.includes('12/30'), 'X축 라벨');
check(dailyChartSvg([]).includes('판매 기록이 아직 없습니다'), '자료 없음 안내');
const peak = dailyChartSvg([{ date: '2026-12-18', label: '12/18', qty: 14, ma7: 10 }]);
check((peak.match(/data-fc-day=/g) || []).length === 1 && peak.includes('14대'), '하루치 막대·툴팁');
check(peak.includes('fill="#2f6fed"'), '판매 막대 색');

const bars = stockVsSalesRows(ITEMS, 8);
check(bars.length === 6 && bars[0].sku === 'IP-SE-16-SG' && bars[1].sku === 'IP-SE-32-SG', '재고 vs 판매 막대: 품절·긴급 우선, 판매 많은 순');
check(bars.every((b) => b.max >= b.stock && b.max >= b.sold), '막대 최대값 기준 정규화');
check(stockVsSalesRows(ITEMS, 3).length === 3, '상위 N개만');
const barsNoSales = stockVsSalesRows([ITEMS[6]], 8);
check(barsNoSales.length === 0, '판매없음·재고만 있는 상품은 막대에서 뺀다');

const gauges = gaugeRows(ITEMS, 8);
check(gauges.map((g) => g.sku).join(',') === 'IP-SE-16-SG,IP-6S-64-RG,IP-SE-32-SG,IP-XS-256-SV', '남은 일수 게이지: 품절·긴급·주의만, 짧은 순');
check(gauges[0].daysLabel === '품절' && gauges[0].pct === 0, '품절 게이지');
check(Math.abs(gauges[1].pct - 5.0) < 0.01, '1.5일 = 30일 스케일의 5%', gauges[1].pct);
check(gaugeTone('SOLD_OUT') === 'out' && gaugeTone('URGENT') === 'urgent' && gaugeTone('WARN') === 'warn' && gaugeTone('ENOUGH') === 'ok', '게이지 색 구분');

/* ---------- 4. 복사 문구 · CSV ---------- */
const text = forecastOrderText(PAYLOAD);
check(text.startsWith('[아날로 발주목록 2026-12-18 · 스마트스토어 판매 기준 · 목표 보유 21일]'), '복사 문구 머리말', text.split('\n')[0]);
check(text.includes('- 아이폰 6S 로즈 골드 64GB (IP-6S-64-RG): 17대 (긴급 · 1.5일)'), '복사 문구 한 줄');
check(text.includes('합계 5종 116대'), '복사 문구 합계', text.split('\n').slice(-1)[0]);
check(!text.includes('IP-7-128-MB') && !text.includes('IP-5S-64-GD'), '저회전·판매없음은 발주 목록에서 빠진다');
check(forecastOrderText({ today: '2026-12-18', items: [], params: { target_days: 21 } }).includes('발주 필요 상품이 없습니다'), '발주 대상 0개');

const csv = forecastCsv(sortForecast(ITEMS, 'urgent'), { targetDays: 21 });
check(csv.charCodeAt(0) === 0xFEFF, 'CSV 맨 앞 BOM(엑셀 한글 깨짐 방지)');
const lines = csv.replace(/^\ufeff/, '').trimEnd().split('\r\n');
check(lines.length === 8, 'CSV: 헤더 + 7행', lines.length);
check(lines[0] === '상태,SKU,상품명,기종,색상,용량,현재고,7일판매,14일판매,30일판매,60일판매,일평균판매,남은예상일수,예상품절일,목표보유일수,권장발주수량,비고', 'CSV 헤더', lines[0]);
check(lines[1].startsWith('품절,IP-SE-16-SG,아이폰 SE 스페이스 그레이 16GB,SE,스페이스 그레이,16GB,0,3,8,15,22,0.53,품절,2026-12-18,21,15,'), 'CSV 첫 행(품절)', lines[1]);
check(lines[4].includes('주의,IP-XS-256-SV') && lines[4].endsWith('대량주문 포함'), 'CSV 비고(경고 태그)', lines[4]);
const quoted = forecastCsv([{ ...ITEMS[0], name: '아이폰, "특가" SE' }], { targetDays: 21 }).split('\r\n')[1];
check(quoted.includes('"아이폰, ""특가"" SE"'), 'CSV 쉼표·따옴표 이스케이프', quoted);
check(forecastCsvFileName('2026-12-18') === 'analo-발주추천-2026-12-18.csv', 'CSV 파일 이름');

/* ---------- 5. 화면 배선 ---------- */
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');
check((html.match(/data-view="forecast"/g) || []).length === 2, '상단 탭 + 하단 탭에 forecast 배치');
check(html.includes('<button class="tab" data-view="forecast" data-perm="can_outbound"'), '데스크톱 상단 탭(권한 can_outbound)');
check(html.includes('<button class="tabbtn" data-view="forecast" data-perm="can_outbound"'), '모바일 하단 탭(권한 can_outbound)');
check(html.includes('id="view-forecast"'), '판매·발주 화면 섹션');
for (const id of ['fcKpis', 'fcDailyChart', 'fcBars', 'fcGauges', 'fcStatusChips', 'fcModel', 'fcColor', 'fcCapacity', 'fcSearch', 'fcPeriod', 'fcTarget', 'fcSort', 'fcTable', 'btnFcCopy', 'btnFcCsv', 'btnFcRefresh', 'fcMeta', 'fcError']) {
  check(html.includes('id="' + id + '"'), 'index.html 요소 #' + id);
}
check(html.includes('스마트스토어 판매 기준'), '화면에 스마트스토어 판매 기준 표기');
check(html.includes('저회전·판매없음') && html.includes('재고가 1개여도 발주에서 뺍니다'), '저회전 제외 안내 문구');
check(html.includes("forecast.js?v=20261218e") || app.includes("forecast.js?v=20261218e"), 'app.js 가 forecast.js 를 가져온다');
check(app.includes("forecast: 'can_outbound'"), 'forecast 탭 권한(can_outbound)');
check(app.includes("if (view === 'forecast') { loadForecast(false).catch(() => {}); }"), '탭 진입 시 판매 분석 불러오기');
check(app.includes("else if (ST.view === 'forecast') { renderForecast(); }"), '판매·발주 렌더');
check(app.includes('function bindForecastUI()') && app.includes('bindForecastUI();'), '이벤트 배선');
check(app.includes('fetchForecast({'), 'app.js 는 fetchForecast 한 함수만 부른다');
check(readFileSync(new URL('../assets/lib/forecast.js', import.meta.url), 'utf8').includes("/wms/analytics/stock-forecast?"), 'forecast.js 가 분석 API 주소를 만든다');
check(app.includes('forecastCsv(fcFiltered()') && app.includes('forecastOrderText(FC.data)'), 'CSV·복사 버튼 동작');
check(css.includes('.fc-kpis {') && css.includes('.fc-charts {') && css.includes('.fc-bar-track {') && css.includes('.fc-gauge-track {'), '그래프 CSS 존재');
check(css.includes('.fc-badge.st-URGENT') && css.includes('.fc-badge.st-LOW_ROTATION') && css.includes('.fc-badge.st-SOLD_OUT'), '상태 배지 색');
check(css.includes('@media (max-width: 700px)') && css.split('@media (max-width: 700px)')[1].includes('.fc-table thead { display: none; }'), '모바일 700px 이하 표→카드형');
check(css.split('@media (max-width: 700px)')[1].includes('td::before { content: attr(data-label)'), '모바일 카드 라벨');

console.log('\n' + (failed ? failed + ' FAIL' : 'ALL PASS'));
process.exit(failed ? 1 : 0);
