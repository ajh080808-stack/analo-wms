/* 에이블리 주문 붙여넣기 등록 배선 검증 (DB 없이)
   - 로컬 저장소: 등록 → 에이블리 배지 + 송장 대기 주문 + 재고 차감 + 로젠 엑셀 대상 포함
     · 같은 주문번호 두 번째 등록은 duplicate_order 로 막고 재고는 한 번만 빠진다
     · 미등록 상품·빈 수취인·빈 주문번호 거절
   - 클라우드 저장소(가짜 Supabase): wms_register_manual_order RPC 이름·인자 8개 확인
     · 함수가 없는 DB(PGRST202)면 MISSING_RPC 오류, ok:false 응답은 그대로 돌려줌
   - 화면 배선: index.html 버튼, app.js 모달/파서 import/등록 호출 */

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };

const { createLocalStore, createCloudStore } = await import('../assets/lib/store.js');
const { parseAblyOrder } = await import('../assets/lib/ably.js');
const { channelBadge } = await import('../assets/lib/channel.js');
const { buildLogenRows } = await import('../assets/lib/logenexcel.js');
const { readFileSync } = await import('node:fs');

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

const REAL_TEXT = `상품주문정보 조회 [685124133]
주문상세정보
상품명 [당일출고] 아이폰XS 최상급 공기계 세컨폰 배터리성능 100%
주문상태상품 준비중주문접수일2026-12-17 14:07
수량1결제 금액419,641원
옵션정보실버/256G
배송지정보
수취인명강서율수취인 연락처010-7237-7754
배송지 주소경기 부천시 원미구 신흥로 22 스카이파크 605호
배송 메모현관 앞, 공동현관번호 없음`;

const PRODUCTS = [
  { sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', stock: 14, memo: '' },
  { sku: 'IP-XS-256-SG', name: '아이폰 XS 스페이스 그레이 256GB', stock: 16, memo: '' },
  { sku: 'IP-XS-256-GD', name: '아이폰 XS 골드 256GB', stock: 16, memo: '' }
];

/* ---------- 1. 로컬 저장소: 등록 → 주문/품목/재고 ---------- */

{
  const store = createLocalStore();
  for (const p of PRODUCTS) await store.upsertProduct(p);
  await store.load();

  const parsed = parseAblyOrder(REAL_TEXT, store.snapshot().products);
  check(parsed.ok && parsed.sku === 'IP-XS-256-SV', '실제 예시 파싱 → IP-XS-256-SV', { ok: parsed.ok, sku: parsed.sku });

  const res = await store.registerManualOrder({
    store_id: 'ABLY_MANUAL',
    order_no: parsed.orderNo,
    sku: parsed.sku,
    qty: parsed.qty,
    recipient: parsed.recipient,
    recipient_phone: parsed.recipientPhone,
    recipient_address: parsed.address,
    shipping_memo: parsed.memo
  });
  check(res.ok === true && !!res.shipment_id, '로컬 등록 ok + shipment_id', res);
  check(res.qty === 1 && res.stock === 13, '재고 14 → 13 (1대 차감)', { qty: res.qty, stock: res.stock });

  const snap = store.snapshot();
  const ship = snap.shipments.find((s) => s.shipment_id === res.shipment_id);
  check(!!ship, '송장 행이 생겼다', ship && ship.shipment_id);
  check(ship.store_id === 'ABLY_MANUAL' && ship.source_mode === 'MANUAL', 'store_id ABLY_MANUAL · source_mode MANUAL', ship);
  check(ship.tracking_no === null && ship.awaiting_tracking === true && ship.status === 'pending', '송장 대기(pending, tracking null, awaiting true)', ship);
  check(ship.order_no === '685124133', 'order_no 685124133', ship.order_no);
  check(ship.recipient === '강서율' && ship.recipient_phone === '010-7237-7754', '수취인·연락처 저장', ship);
  check(ship.recipient_address === '경기 부천시 원미구 신흥로 22 스카이파크 605호', '주소 저장', ship.recipient_address);
  check(ship.shipping_memo === '현관 앞, 공동현관번호 없음', '배송메모 저장', ship.shipping_memo);

  const badge = channelBadge(ship);
  check(badge && badge.key === 'ably' && badge.label === '에이블리', '판매처 배지 = 에이블리(핑크)', badge);

  const item = snap.items.find((i) => i.shipment_id === res.shipment_id);
  check(item && item.sku === 'IP-XS-256-SV' && item.required_qty === 1 && item.clean_item_name === '아이폰 XS 실버 256GB',
    '품목: IP-XS-256-SV 1대 · 상품명은 재고 이름', item);

  const rows = buildLogenRows(snap.shipments, snap.items, snap.products);
  check(rows.length === 1, '로젠 엑셀 대상 1건(송장 대기)으로 잡힌다', rows.length);
  check(rows[0] && rows[0].recipient === '강서율' && rows[0].recipient_phone === '010-7237-7754'
    && rows[0].recipient_address === '경기 부천시 원미구 신흥로 22 스카이파크 605호'
    && rows[0].shipping_memo === '현관 앞, 공동현관번호 없음'
    && rows[0].item_text === '아이폰 XS 실버 256GB', '로젠 엑셀 행 내용(수취인·주소·전화·품목·메모)', rows[0]);

  /* 같은 주문번호 두 번째 등록 → 거절, 재고 그대로 13 */
  const dup = await store.registerManualOrder({
    store_id: 'ABLY_MANUAL', order_no: '685124133', sku: 'IP-XS-256-SV', qty: 1,
    recipient: '강서율', recipient_phone: '010-7237-7754', recipient_address: '경기 부천시', shipping_memo: ''
  });
  check(dup.ok === false && dup.error === 'duplicate_order', '같은 주문번호 재등록 → duplicate_order', dup);
  check(store.snapshot().products.find((p) => p.sku === 'IP-XS-256-SV').stock === 13, '중복 시 재고는 그대로 13');
  check(store.snapshot().shipments.length === 1 && store.snapshot().items.length === 1, '중복 시 송장·품목도 늘지 않는다');

  /* 잘못된 인자 */
  const badSku = await store.registerManualOrder({ order_no: '9001', sku: 'NOPE', qty: 1, recipient: '홍길동' });
  check(badSku.ok === false && badSku.error === 'unknown_sku', '없는 상품 → unknown_sku', badSku.error);
  const badRec = await store.registerManualOrder({ order_no: '9002', sku: 'IP-XS-256-SV', qty: 1, recipient: '  ' });
  check(badRec.ok === false && badRec.error === 'recipient_missing', '빈 수취인 → recipient_missing', badRec.error);
  const badNo = await store.registerManualOrder({ order_no: '', sku: 'IP-XS-256-SV', qty: 1, recipient: '홍길동' });
  check(badNo.ok === false && badNo.error === 'order_no_missing', '빈 주문번호 → order_no_missing', badNo.error);
  const badQty = await store.registerManualOrder({ order_no: '9003', sku: 'IP-XS-256-SV', qty: 0, recipient: '홍길동' });
  check(badQty.ok === false && badQty.error === 'bad_qty', '수량 0 → bad_qty', badQty.error);
}

/* ---------- 2. 클라우드 저장소(가짜 Supabase): RPC 이름·인자 ---------- */

function makeClient(rows, rpcImpl) {
  const calls = [];
  function chain(table) {
    const q = { table: table, filters: [] };
    const finish = () => {
      let list = (rows[table] || []).slice();
      q.filters.forEach((f) => { list = list.filter((r) => String(r[f.col]) === String(f.val)); });
      return { data: list, error: null };
    };
    q.select = () => q;
    q.order = () => q;
    q.limit = () => q;
    q.eq = (col, val) => { q.filters.push({ col: col, val: val }); return q; };
    q.then = (resolve) => resolve(finish());
    return q;
  }
  return {
    calls: calls,
    from: chain,
    channel: () => ({ on: function () { return this; }, subscribe: () => {} }),
    removeChannel: () => {},
    rpc: (name, args) => {
      calls.push({ op: 'rpc', name: name, args: args });
      return Promise.resolve(rpcImpl(name, args));
    }
  };
}

{
  const rows = {
    products: PRODUCTS.map((p) => ({ sku: p.sku, name: p.name, stock: p.stock, memo: '' })),
    product_aliases: [],
    shipments: [],
    shipment_items: []
  };
  const client = makeClient(rows, (name, args) => {
    if (name === 'wms_register_manual_order') {
      return {
        data: {
          ok: true, shipment_id: 99, store_id: args.p_store_id, order_no: args.p_order_no,
          sku: args.p_sku, qty: args.p_qty, recipient: args.p_recipient,
          stock: 13, reserved_qty: 3, outbox_pushed: 3
        },
        error: null
      };
    }
    return { data: null, error: { message: 'unexpected rpc ' + name } };
  });
  const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });
  await cloud.load();

  const res = await cloud.registerManualOrder({
    store_id: 'ABLY_MANUAL', order_no: '685124133', sku: 'IP-XS-256-SV', qty: 1,
    recipient: '강서율', recipient_phone: '010-7237-7754',
    recipient_address: '경기 부천시 원미구 신흥로 22 스카이파크 605호', shipping_memo: '현관 앞, 공동현관번호 없음'
  });
  const rpcCall = client.calls.find((c) => c.op === 'rpc' && c.name === 'wms_register_manual_order');
  check(!!rpcCall, 'wms_register_manual_order RPC 를 부른다', client.calls.map((c) => c.name));
  const a = rpcCall ? rpcCall.args : {};
  check(a.p_store_id === 'ABLY_MANUAL' && a.p_order_no === '685124133' && a.p_sku === 'IP-XS-256-SV' && a.p_qty === 1,
    'RPC 인자: p_store_id·p_order_no·p_sku·p_qty', a);
  check(a.p_recipient === '강서율' && a.p_recipient_phone === '010-7237-7754'
    && a.p_recipient_address === '경기 부천시 원미구 신흥로 22 스카이파크 605호'
    && a.p_shipping_memo === '현관 앞, 공동현관번호 없음', 'RPC 인자: 수취인·연락처·주소·배송메모', a);
  check(Object.keys(a).length === 8, 'RPC 인자는 정확히 8개', Object.keys(a));
  check(res && res.ok === true && res.shipment_id === 99 && res.outbox_pushed === 3, 'RPC 응답을 그대로 돌려준다', res);

  /* DB 함수가 돌려준 ok:false 는 throw 하지 않고 그대로 */
  const client2 = makeClient(rows, () => ({ data: { ok: false, error: 'duplicate_order' }, error: null }));
  const cloud2 = createCloudStore('https://demo.supabase.co', 'anon', { client: client2 });
  await cloud2.load();
  const dupRes = await cloud2.registerManualOrder({ order_no: '685124133', sku: 'IP-XS-256-SV', qty: 1, recipient: '강서율' });
  check(dupRes && dupRes.ok === false && dupRes.error === 'duplicate_order', 'ok:false 응답은 그대로 반환', dupRes);

  /* 마이그레이션 009 전 DB → MISSING_RPC 오류 */
  const client3 = makeClient(rows, () => ({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function public.wms_register_manual_order' }
  }));
  const cloud3 = createCloudStore('https://demo.supabase.co', 'anon', { client: client3 });
  await cloud3.load();
  let errCode = '';
  let errMsg = '';
  try {
    await cloud3.registerManualOrder({ order_no: '685124133', sku: 'IP-XS-256-SV', qty: 1, recipient: '강서율' });
  } catch (e) { errCode = e.code || ''; errMsg = e.message || ''; }
  check(errCode === 'MISSING_RPC' && /009/.test(errMsg), '함수 없는 DB → MISSING_RPC (009 안내)', { errCode: errCode, errMsg: errMsg });
}

/* ---------- 3. 화면 배선 ---------- */

{
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const storeSrc = readFileSync(new URL('../assets/lib/store.js', import.meta.url), 'utf8');

  check(/id="btnAblyPaste"/.test(html), 'index.html: 에이블리 주문 붙여넣기 버튼');
  check(/id="btnAblyPaste"[^>]*data-perm="can_outbound"|data-perm="can_outbound"[^>]*id="btnAblyPaste"/.test(html),
    'index.html: 버튼에 출고 권한 data-perm');
  check(/<button class="btn small ably-btn" id="btnAblyPaste"/.test(html), 'index.html: 로젠 엑셀 버튼 옆 도구줄');

  check(appSrc.includes("from './lib/ably.js"), 'app.js: ably.js import');
  check(appSrc.includes('function openAblyPasteModal'), 'app.js: 모달 함수');
  check(appSrc.includes("$('#btnAblyPaste')") && appSrc.includes('openAblyPasteModal'), 'app.js: 버튼 클릭 → 모달');
  check(appSrc.includes('parseAblyOrder(ta.value, ST.products)'), 'app.js: 붙여넣은 텍스트를 파서로 읽음');
  check(appSrc.includes('ST.store.registerManualOrder('), 'app.js: 등록 버튼 → store.registerManualOrder');
  check(appSrc.includes("'등록하고 재고 ' + qty + ' 빼기'"), "app.js: 버튼 문구 '등록하고 재고 N 빼기'");
  check(appSrc.includes('data-ably-sku'), 'app.js: 미리보기 상품 드롭다운');
  check(storeSrc.includes('async registerManualOrder'), 'store.js: registerManualOrder (로컬·클라우드)');
  check(storeSrc.includes("client.rpc('wms_register_manual_order'"), 'store.js: wms_register_manual_order 호출');
}

console.log('\n' + passed + ' PASS / ' + failed + ' FAIL' + (failed ? '  (FAILED)' : '  ALL PASS'));
process.exit(failed ? 1 : 0);
