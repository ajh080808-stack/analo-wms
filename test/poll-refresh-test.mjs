/* 신규 주문 자동 폴링·Realtime 재연결 검증 (DB·브라우저 없이) — 2026-12-24
   - snapshotSignature: 안 바뀐 데이터는 같은 시그니처(재렌더 0), 바뀐 열은 다른 시그니처
   - pendingShipmentKeys / newPendingShipmentKeys: 초기 로드 뒤 새로 생긴 '송장 대기' 송장만
   - nextReconnectDelay: 2s → 4s → 8s → 16s → 최대 30s
   - 클라우드 store.pollRefresh(): 변경 없으면 emit 0, 바뀌면 emit 1 + newPending
   - ensureRealtime subscribe 콜백: SUBSCRIBED → 조용한 동기화·백오프 0, CHANNEL_ERROR → 재구독 예약
   - 화면 배선(app.js): 20초 폴링 유지·visibilitychange·focus·online·TOKEN_REFRESHED/setAuth·토스트·연결 칩·입력 보호 */

import { readFileSync } from 'node:fs';
import {
  snapshotSignature, pendingShipmentKeys, newPendingShipmentKeys,
  nextReconnectDelay, REALTIME_BACKOFF_MS, createCloudStore, createLocalStore
} from '../assets/lib/store.js';

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 시그니처 ---------- */
function baseSnap() {
  return {
    products: [{ sku: 'IP-13-128-BK', name: '아이폰 13 128 블랙', stock: 5, updated_at: '2026-12-24T01:00:00Z' }],
    aliases: [{ id: 1, alias_name: '13블랙', sku: 'IP-13-128-BK' }],
    shipments: [
      { shipment_id: 100, tracking_no: '123456789012', status: 'pending', awaiting_tracking: false, store_id: 'NAVER_MAIN', recipient: '홍길동', total_qty: 1, created_at: '2026-12-24T01:00:00Z', updated_at: '2026-12-24T01:00:00Z' },
      { shipment_id: 101, tracking_no: null, status: 'pending', awaiting_tracking: true, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL', order_no: 'AB-1', recipient: '김철수', total_qty: 1, created_at: '2026-12-24T01:01:00Z', updated_at: '2026-12-24T01:01:00Z' }
    ],
    items: [
      { id: 900, shipment_id: 100, tracking_no: '123456789012', sku: 'IP-13-128-BK', required_qty: 1, scanned_qty: 0, clean_item_name: '아이폰 13 128 블랙' }
    ],
    returns: []
  };
}
const s0 = baseSnap();
check(snapshotSignature(s0) === snapshotSignature(baseSnap()), '같은 데이터 → 같은 시그니처');
check(snapshotSignature(s0) !== snapshotSignature(Object.assign({}, baseSnap(), { shipments: baseSnap().shipments.map((x, i) => i === 0 ? Object.assign({}, x, { status: 'completed' }) : x) })),
  '송장 status 변경 → 시그니처 달라짐');
check(snapshotSignature(s0) !== snapshotSignature(Object.assign({}, baseSnap(), { shipments: baseSnap().shipments.map((x, i) => i === 0 ? Object.assign({}, x, { tracking_no: '999888777666' }) : x) })),
  'tracking_no 변경 → 시그니처 달라짐');
check(snapshotSignature(s0) !== snapshotSignature(Object.assign({}, baseSnap(), { items: [Object.assign({}, baseSnap().items[0], { scanned_qty: 1 })] })),
  '품목 scanned_qty 변경 → 시그니처 달라짐');
check(snapshotSignature(s0) !== snapshotSignature(Object.assign({}, baseSnap(), { products: [Object.assign({}, baseSnap().products[0], { stock: 4 })] })),
  '재고 stock 변경 → 시그니처 달라짐');
check(snapshotSignature(s0) !== snapshotSignature(Object.assign({}, baseSnap(), { aliases: [{ id: 1, alias_name: '13블랙', sku: 'OTHER' }] })),
  '별칭 변경 → 시그니처 달라짐');
{
  const s3 = baseSnap();
  s3.shipments.push({ shipment_id: 102, tracking_no: null, status: 'pending', awaiting_tracking: true, store_id: 'ABLY_MANUAL', created_at: '2026-12-24T01:05:00Z' });
  check(snapshotSignature(s0) !== snapshotSignature(s3), '새 송장 추가 → 시그니처 달라짐');
  const s4 = baseSnap();
  s4.returns.push({ id: 7, status: 'pending', sku: 'IP-13-128-BK' });
  check(snapshotSignature(s0) !== snapshotSignature(s4), '반품 대기 추가 → 시그니처 달라짐');
}

/* ---------- 2. 새 pending 송장 감지 ---------- */
const keys0 = pendingShipmentKeys(s0.shipments);
check(keys0.join(',') === 'id:100,id:101', 'pending 키는 shipment_id 우선', keys0);
check(pendingShipmentKeys([{ tracking_no: '555', status: 'pending' }]).join(',') === 'tr:555', 'shipment_id 없으면 tracking_no 키');
check(pendingShipmentKeys([{ shipment_id: 1, status: 'completed' }, { shipment_id: 2, status: 'pending', is_canceled: false }]).join(',') === 'id:2',
  'completed 송장은 pending 아님');
check(newPendingShipmentKeys(new Set(keys0), s0.shipments).length === 0, '이미 본 pending 은 새 주문 아님');
{
  const next = baseSnap().shipments.concat([
    { shipment_id: 103, tracking_no: '777777777777', status: 'pending' },
    { shipment_id: 104, tracking_no: null, status: 'pending', source_mode: 'MANUAL' },
    { shipment_id: 105, tracking_no: '888888888888', status: 'completed' }
  ]);
  const fresh = newPendingShipmentKeys(new Set(keys0), next);
  check(fresh.length === 2 && fresh.includes('id:103') && fresh.includes('id:104'), '새 pending 송장 2건만 잡는다(completed 제외)', fresh);
  const nextPending = pendingShipmentKeys(next);
  check(newPendingShipmentKeys(nextPending, next).length === 0, '한 번 본 뒤에는 다시 잡지 않는다(중복 토스트 없음)');
}

/* ---------- 3. 재연결 백오프 ---------- */
check(JSON.stringify(REALTIME_BACKOFF_MS) === '[2000,4000,8000,16000,30000]', '백오프 기준표 2/4/8/16/30초');
check(nextReconnectDelay(0) === 2000 && nextReconnectDelay(1) === 4000 && nextReconnectDelay(2) === 8000
  && nextReconnectDelay(3) === 16000 && nextReconnectDelay(4) === 30000 && nextReconnectDelay(9) === 30000
  && nextReconnectDelay(-3) === 2000 && nextReconnectDelay('x') === 2000, 'nextReconnectDelay: 최대 30초 고정');

/* ---------- 4. 클라우드 pollRefresh ---------- */
function makeCloudClient(state) {
  const calls = [];
  const channels = [];
  const removed = [];
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const client = {
    calls, channels, removed, state,
    from(table) {
      calls.push(table);
      const q = {
        select() { return q; },
        order() { return q; },
        limit() { return q; },
        then(resolve) { resolve({ data: clone(state[table] || []), error: null, count: (state[table] || []).length }); }
      };
      return q;
    },
    rpc(name, args) {
      calls.push('rpc:' + name);
      if (name === 'wms_sync_get_blocked') return Promise.resolve({ data: { ok: true, items: [] }, error: null });
      return Promise.resolve({ data: { ok: true }, error: null });
    },
    channel(name) {
      const ch = {
        name, tables: [], subscribeCb: null,
        on(_evt, filter) { this.tables.push(filter && filter.table); return this; },
        subscribe(cb) { this.subscribeCb = cb; return this; }
      };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { removed.push(ch); return Promise.resolve('ok'); }
  };
  return client;
}

const state = {
  products: baseSnap().products,
  product_aliases: baseSnap().aliases,
  shipments: baseSnap().shipments,
  shipment_items: baseSnap().items,
  return_review_queue: []
};
const client = makeCloudClient(state);
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client });

let emitCount = 0;
await cloud.load();
cloud.onChange(() => { emitCount += 1; });
check(emitCount === 0, '초기 load 는 emit 없음');

const baseCalls = client.calls.length;
let r = await cloud.pollRefresh();
check(r.changed === false && r.newPending.length === 0, '변경 없는 폴링: changed=false', r);
check(emitCount === 0, '변경 없는 폴링: emit 0 (DOM 재렌더 없음)');
check(client.calls.length - baseCalls === 5, '폴링 1회 = 테이블 5개(products·aliases·shipments·items·return_review_queue)만 읽는다');

/* 새 pending 송장 도착 */
state.shipments = baseSnap().shipments.concat([{ shipment_id: 200, tracking_no: null, status: 'pending', awaiting_tracking: true, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL', order_no: 'AB-9', recipient: '이영희', total_qty: 1, created_at: '2026-12-24T02:00:00Z' }]);
r = await cloud.pollRefresh();
check(r.changed === true, '새 pending 송장 → changed=true');
check(r.newPending.length === 1 && r.newPending[0] === 'id:200', 'newPending=[id:200]', r.newPending);
check(emitCount === 1, '바뀌면 emit 1회');
check(cloud.snapshot().shipments.length === 3, '데이터가 새 송장을 포함한다');

emitCount = 0;
r = await cloud.pollRefresh();
check(r.changed === false && r.newPending.length === 0 && emitCount === 0, '같은 변경을 다시 폴링하면 조용하다(토스트·emit 0)');

/* 상태 변경(검수)도 잡는다 */
state.shipment_items = baseSnap().items.map((x) => Object.assign({}, x, { scanned_qty: 1 }));
r = await cloud.pollRefresh();
check(r.changed === true && r.newPending.length === 0 && emitCount === 1, '품목 scanned_qty 변경 → emit 1, 새 주문 토스트는 없음');
emitCount = 0;

/* ---------- 5. Realtime 재연결 ---------- */
const ch1 = client.channels[0];
check(client.channels.length === 1 && ch1.tables.includes('shipments') && ch1.tables.includes('shipment_items')
  && ch1.tables.includes('products') && ch1.tables.includes('product_aliases') && ch1.tables.includes('return_review_queue'),
  'ensureRealtime: 테이블 5개 구독', ch1.tables);
check(typeof ch1.subscribeCb === 'function', 'subscribe(status) 콜백을 넘긴다');

/* SUBSCRIBED → 백오프 0 + 1회 조용한 동기화 */
const beforeSub = client.calls.length;
ch1.subscribeCb('SUBSCRIBED');
await new Promise((res) => setTimeout(res, 30));
check(cloud.realtimeStatus() === 'SUBSCRIBED' && cloud._rtAttempt === 0, 'SUBSCRIBED: 상태·백오프 0');
check(client.calls.length - beforeSub >= 5, 'SUBSCRIBED 뒤 1회 조용한 동기화(pollRefresh)');
check(emitCount === 0, '바뀐 게 없으면 조용한 동기화도 emit 0');

/* CHANNEL_ERROR → 백오프(2초) 재구독 예약 */
ch1.subscribeCb('CHANNEL_ERROR');
check(cloud._rtAttempt === 1 && !!cloud._rtTimer && cloud._rtStatus === 'CHANNEL_ERROR', 'CHANNEL_ERROR: 2초 뒤 재구독 예약');
cloud.checkRealtime(true);
check(client.removed.length === 1 && client.removed[0] === ch1, '채널 상태 점검(force) → 옛 채널 removeChannel');
check(client.channels.length === 2 && cloud._channel === client.channels[1] && cloud._rtAttempt === 0, '새 채널을 다시 만든다');
cloud.dispose();
check(cloud._rtDisposed === true, 'dispose: 타이머 정리·재구독 중지');

/* CLOSED·TIMED_OUT 도 재구독 대상 */
{
  const c2 = makeCloudClient(state);
  const st2 = createCloudStore('https://demo.supabase.co', 'anon', { client: c2 });
  await st2.load();
  st2.onChange(() => {});
  const ch = c2.channels[0];
  ch.subscribeCb('TIMED_OUT');
  check(st2._rtAttempt === 1 && !!st2._rtTimer, 'TIMED_OUT 도 재구독 예약');
  st2.dispose();
  const c3 = makeCloudClient(state);
  const st3 = createCloudStore('https://demo.supabase.co', 'anon', { client: c3 });
  await st3.load();
  st3.onChange(() => {});
  c3.channels[0].subscribeCb('CLOSED');
  check(st3._rtAttempt === 1 && !!st3._rtTimer, 'CLOSED 도 재구독 예약');
  st3.dispose();
}

/* ---------- 6. 로컬 저장소 ---------- */
{
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k)
  };
  globalThis.window = { addEventListener() {} };
  const local = createLocalStore();
  const lr = await local.pollRefresh();
  check(lr && lr.changed === false && Array.isArray(lr.newPending), '로컬 모드 pollRefresh 는 변경 없음(폴링 없음)');
  check(typeof local.checkRealtime === 'function', '로컬 모드 checkRealtime 있는 척');
}

/* ---------- 7. 화면 배선 ---------- */
{
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const idxSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const storeSrc = readFileSync(new URL('../assets/lib/store.js', import.meta.url), 'utf8');
  const cssSrc = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');
  for (const key of [
    'setInterval(botQuietRefresh, 20000)', "document.addEventListener('visibilitychange'",
    "window.addEventListener('online'", "window.addEventListener('focus'",
    "document.addEventListener('focusout'", 'pollNow()', 'pollRefresh()', 'pollInFlight',
    'newPending', "toast('새 주문 ' + fresh + '건 들어왔어요'",
    'TOKEN_REFRESHED', 'SIGNED_IN', 'setAuth(', 'checkRealtimeHealth', 'checkRealtime(',
    'notePollFailure', 'notePollSuccess', '재연결 중…', 'pollInFlight', 'isProtectedInteraction', 'pendingQuietRender',
    "if (ST.view === 'logs') { refreshLogs().catch(() => {}); }", 'requestQuietRender', 'flushPendingRender'
  ]) {
    check(appSrc.includes(key), 'app.js 포함: ' + key);
  }
  check(!appSrc.includes('botPollBusy'), '옛 botPollBusy 제거(하나의 inFlight 로 통합)');
  check(appSrc.includes('새 주문 ') && appSrc.includes('들어왔어요'), '조용한 토스트 문구');
  check(storeSrc.includes('async pollRefresh()'), 'store.js: pollRefresh');
  check(storeSrc.includes('removeChannel') && storeSrc.includes('nextReconnectDelay'), 'store.js: 재구독·백오프');
  check(storeSrc.includes("client.realtime") === false, 'store.js 는 realtime.setAuth 를 직접 부르지 않는다(app.js 담당)');
  check(idxSrc.includes('assets/styles.css?v=20261224a') && idxSrc.includes('assets/app.js?v=20261224a'), 'index.html: 캐시 버전 20261224a');
  check(idxSrc.includes('id="syncBlockBanner"') && idxSrc.includes('id="connChip"'), 'index.html: BLOCKED 배너·연결 칩 보존');
  check(cssSrc.includes('.conn-chip.reconnecting'), 'styles.css: 재연결 중 칩 스타일');
  check(appSrc.includes("from './lib/store.js?v=20261224a'"), 'app.js: store.js 캐시 버전 20261224a');
}

console.log('\n' + passed + ' PASS / ' + failed + ' FAIL' + (failed ? '  (FAILED)' : '  ALL PASS'));
process.exit(failed ? 1 : 0);
