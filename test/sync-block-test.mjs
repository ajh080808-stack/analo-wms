/* 재고 동기화 급락 보류(BLOCKED) 알림 배너·모달 배선 검증 (DB 없이) — 마이그레이션 024
   - wms_sync_get_blocked() 응답을 사람이 읽는 문구로 바꾼다
     ("채널 29개 → 사이트 6개 (−23)", "정말 네이버 옵션형 재고를 29개 → 6개로 바꿀까요?")
   - 클라우드 저장소: loadBlockedSync → wms_sync_get_blocked 1회, approveBlocked → wms_sync_approve_blocked(p_listing_ids)
   - 함수가 아직 없는 DB(마이그레이션 전)·권한 없음 → 빈 목록(화면이 죽지 않는다)
   - 로컬 모드: 보류 목록 비어 있고 승인은 cloud_only
   - 화면 배선: 배너·모달·버튼·확인창·재고 이동·캐시 버전 */

import { readFileSync } from 'node:fs';
import {
  syncBlockItems, syncBlockChannelKey, syncBlockChannelLabel, syncBlockDelta,
  syncBlockShiftText, syncBlockConfirmTitle, syncBlockBatchDetail,
  syncBlockProductName, syncBlockSubline
} from '../assets/lib/syncblock.js';
import { createCloudStore, createLocalStore } from '../assets/lib/store.js';

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 표시 문구 ---------- */
const NAVER_OPT = {
  outbox_id: 2091, listing_id: 97, sku: 'IP-6S-32-SV', store_id: 'NAVER_MAIN', platform: 'NAVER',
  channel_role: 'naver_option', option_name: '색상: 실버 / 용량: 32G',
  product_name: '아이폰 6S 실버 32GB', last_pushed_qty: 29, target_qty: 6,
  blocked_reason: '급락 차단: 채널 29개 → 6개(한 번에 23개 감소)',
  blocked_at: '2026-12-23T06:33:00+00:00', blocked_rows: 10
};
const NAVER_SINGLE = Object.assign({}, NAVER_OPT, { listing_id: 17, channel_role: 'naver_single', option_name: '' });
const CAFE24 = Object.assign({}, NAVER_OPT, {
  listing_id: 203, store_id: 'CAFE24_MAIN', platform: 'CAFE24', channel_role: 'cafe24', option_name: '실버/32G'
});

check(syncBlockChannelLabel(NAVER_OPT) === '네이버 옵션형', '네이버 옵션형 라벨', syncBlockChannelLabel(NAVER_OPT));
check(syncBlockChannelLabel(NAVER_SINGLE) === '네이버 낱개형', '네이버 낱개형 라벨');
check(syncBlockChannelLabel(CAFE24) === '카페24', '카페24 라벨');
check(syncBlockChannelKey(NAVER_OPT) === 'naver' && syncBlockChannelKey(CAFE24) === 'cafe24', '채널 키(배지 색)');
check(syncBlockChannelLabel({ platform: 'NAVER', store_id: 'NAVER_MAIN', channel_role: 'generic' }) === '네이버', '역할 없으면 플랫폼 라벨');
check(syncBlockChannelLabel({}) === '채널', '알 수 없으면 채널');

check(syncBlockDelta(NAVER_OPT) === -23, '차이 −23', syncBlockDelta(NAVER_OPT));
check(syncBlockShiftText(NAVER_OPT) === '채널 29개 → 사이트 6개 (−23)', '수량 변화 문구', syncBlockShiftText(NAVER_OPT));
check(syncBlockShiftText({ last_pushed_qty: 0, target_qty: 5 }) === '채널 0개 → 사이트 5개 (+5)', '증가 표기 +5');
check(syncBlockShiftText({ target_qty: 5 }) === '채널 — → 사이트 5개', '채널 값 모르면 —');
check(syncBlockShiftText({ last_pushed_qty: 5, target_qty: 5 }) === '채널 5개 → 사이트 5개', '같으면 꼬리 없음');

check(syncBlockConfirmTitle(NAVER_OPT) === '정말 네이버 옵션형 재고를 29개 → 6개로 바꿀까요?', '확인창 제목', syncBlockConfirmTitle(NAVER_OPT));
const batch = syncBlockBatchDetail([NAVER_OPT, CAFE24]);
check(batch.includes('네이버 옵션형 채널 29개 → 사이트 6개 (−23)') && batch.includes('카페24'), '일괄 확인창 본문', batch);

check(syncBlockProductName(NAVER_OPT, '아이폰 6S 실버 32GB') === '아이폰 6S 실버 32GB', '상품명');
check(syncBlockProductName({ sku: 'X-1' }) === 'X-1', '상품명 없으면 SKU');
check(syncBlockSubline(NAVER_OPT) === 'IP-6S-32-SV · 색상: 실버 / 용량: 32G', '보조줄 SKU · 옵션', syncBlockSubline(NAVER_OPT));
check(syncBlockSubline(NAVER_SINGLE) === 'IP-6S-32-SV', '옵션 없으면 SKU만');

check(syncBlockItems({ ok: true, items: [NAVER_OPT, CAFE24] }).length === 2, 'items 배열 추출');
check(syncBlockItems({ ok: false, error: 'forbidden' }).length === 0, 'ok:false 는 빈 목록');
check(syncBlockItems(null).length === 0, 'null 은 빈 목록');
check(syncBlockItems({ ok: true, items: [{ listing_id: 1 }, { listing_id: 0 }, null] }).length === 1, '불량 항목은 버린다');

/* ---------- 2. 클라우드 저장소 RPC ---------- */
function makeClient(opts) {
  const o = opts || {};
  const calls = [];
  return {
    calls: calls,
    from: () => {
      const q = {
        select: () => q, order: () => q, limit: () => q, eq: () => q,
        then: (resolve) => resolve({ data: [], error: null, count: 0 })
      };
      return q;
    },
    channel: () => ({ on: function () { return this; }, subscribe: () => {} }),
    removeChannel: () => {},
    rpc: (name, args) => {
      calls.push({ name: name, args: args });
      if (name === 'wms_sync_get_blocked') {
        if (o.getBlockedError) return Promise.resolve({ data: null, error: o.getBlockedError });
        return Promise.resolve({ data: o.getBlocked || { ok: true, count: 3, items: [NAVER_OPT, NAVER_SINGLE, CAFE24] }, error: null });
      }
      if (name === 'wms_sync_approve_blocked') {
        if (o.approveError) return Promise.resolve({ data: null, error: o.approveError });
        return Promise.resolve({ data: o.approve || { ok: true, approved: 1, items: [] }, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    }
  };
}

const client = makeClient();
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });

let res = await cloud.loadBlockedSync();
const getCall = client.calls.filter((c) => c.name === 'wms_sync_get_blocked');
check(getCall.length === 1, 'loadBlockedSync → wms_sync_get_blocked 1회', client.calls.map((c) => c.name));
check(res.ok === true && res.items.length === 3, '보류 3건을 그대로 돌려준다', res);
check(res.unavailable === false, 'unavailable=false');

client.calls.length = 0;
res = await cloud.approveBlocked([97, 203]);
const appCall = client.calls.filter((c) => c.name === 'wms_sync_approve_blocked');
check(appCall.length === 1, 'approveBlocked → wms_sync_approve_blocked 1회');
check(JSON.stringify(appCall[0].args) === JSON.stringify({ p_listing_ids: [97, 203] }), 'RPC 인자 p_listing_ids', appCall[0].args);
check(res && res.ok === true && res.approved === 1, '승인 응답 그대로', res);

client.calls.length = 0;
res = await cloud.approveBlocked([]);
check(res && res.ok === false && res.error === 'empty', '빈 목록은 empty');
check(client.calls.length === 0, '빈 목록은 RPC 호출 0건');

/* 함수가 아직 없는 DB(마이그레이션 전) → 빈 목록, 화면 유지 */
const oldClient = makeClient({
  getBlockedError: { code: 'PGRST202', message: 'Could not find the function public.wms_sync_get_blocked' },
  approveError: { code: 'PGRST202', message: 'Could not find the function public.wms_sync_approve_blocked' }
});
const oldStore = createCloudStore('https://demo.supabase.co', 'anon', { client: oldClient });
res = await oldStore.loadBlockedSync();
check(res.ok === true && res.items.length === 0 && res.unavailable === true, '마이그레이션 전이면 빈 목록(배너 숨김)', res);
let threw = null;
try { await oldStore.approveBlocked([97]); } catch (e) { threw = e; }
check(threw && threw.code === 'MISSING_RPC', '승인 함수가 없으면 MISSING_RPC 오류', threw && threw.message);

/* 권한 없음(42501) → 빈 목록 */
const deniedClient = makeClient({ getBlockedError: { code: '42501', message: 'permission denied for function wms_sync_get_blocked' } });
const deniedStore = createCloudStore('https://demo.supabase.co', 'anon', { client: deniedClient });
res = await deniedStore.loadBlockedSync();
check(res.ok === true && res.items.length === 0 && res.unavailable === true, '권한 없으면 빈 목록', res);

/* DB 가 forbidden 을 돌려주면 그대로 */
const forbClient = makeClient({ getBlocked: { ok: false, error: 'forbidden' } });
const forbStore = createCloudStore('https://demo.supabase.co', 'anon', { client: forbClient });
res = await forbStore.loadBlockedSync();
check(res.ok === false && res.error === 'forbidden', 'ok:false 는 그대로 전달', res);

/* ---------- 3. 로컬 모드 ---------- */
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };
const local = createLocalStore();
const localBlocked = await local.loadBlockedSync();
check(localBlocked && localBlocked.ok === true && localBlocked.items.length === 0, '로컬 모드는 보류 0건');
const localApprove = await local.approveBlocked([1]);
check(localApprove && localApprove.ok === false && localApprove.error === 'cloud_only', '로컬 승인은 cloud_only');

/* ---------- 4. 화면 배선 ---------- */
const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const htmlSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const storeSrc = readFileSync(new URL('../assets/lib/store.js', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');

for (const key of [
  'refreshSyncBlocked', 'renderSyncBlockBanner', 'openSyncBlockedModal', 'renderSyncBlockedModal',
  'approveBlockedItems', 'gotoSyncBlockedStock', 'syncBlockConfirmTitle', 'data-sb-approve-all',
  'data-sb-approve', 'data-sb-edit', "from './lib/syncblock.js?v=20261223a'"
]) {
  check(appSrc.includes(key), 'app.js 포함: ' + key);
}
check(appSrc.includes("from './lib/store.js?v=20261223a'"), 'store.js 캐시 버전 올림');
check(appSrc.includes("await refreshSyncBlocked()"), '로그인 직후 첫 조회');
check(appSrc.includes('refreshSyncBlocked();\n}') || appSrc.includes('refreshSyncBlocked();'), '20초 폴링에서도 다시 센다');
check(storeSrc.includes("client.rpc('wms_sync_get_blocked')"), 'store.js: wms_sync_get_blocked 호출');
check(storeSrc.includes("client.rpc('wms_sync_approve_blocked', { p_listing_ids: ids })"), 'store.js: wms_sync_approve_blocked 호출');
for (const key of [
  'id="syncBlockBanner"', 'id="syncBlockCount"', 'id="btnSyncBlocked"',
  'id="tabStockBlockBadge"', 'id="tabStockBlockBadgeM"', 'styles.css?v=20261223a', 'app.js?v=20261223b'
]) {
  check(htmlSrc.includes(key), 'index.html 포함: ' + key);
}
check(htmlSrc.includes('재고 동기화 보류 <b id="syncBlockCount">0</b>건 — 채널 재고와 사이트 재고가 다릅니다'), '배너 문구');
check(cssSrc.includes('.sync-block-banner') && cssSrc.includes('.sb-card'), 'styles.css: 배너·카드 스타일');
check(cssSrc.includes('.tab-badge'), 'styles.css: 탭 배지');

console.log('\n' + passed + '/' + (passed + failed) + ' passed');
process.exit(failed ? 1 : 0);
