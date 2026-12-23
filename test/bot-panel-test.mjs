/* 자동 발주·취소 패널 + PC 데스크톱 알림 검증 (DB·브라우저 없이)
   - lib/bot.js 순수 함수: 기본값/요약/오늘 건수(KST)/새 로그·새 주문 감지/알림 문구(모두 silent:true 는 app.js)
   - 로컬 저장소: 기본 OFF/OFF/ON, 부분 업데이트 저장
   - 소스 배선: index.html 패널·버튼·캐시버전, app.js Notification silent:true·기준선, store.js RPC·ntfy_topic 비노출
   - 마이그레이션 012: 표·컬럼·RLS·부분 유니크 인덱스·RPC, 기존 테이블 미수정
*/
const { readFileSync } = await import('node:fs');
const bot = await import('../assets/lib/bot.js');
const { createLocalStore } = await import('../assets/lib/store.js');

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 순수 함수 ---------- */
check(bot.botSettingsWithDefaults(null).auto_confirm_enabled === false
  && bot.botSettingsWithDefaults(null).auto_cancel_enabled === false
  && bot.botSettingsWithDefaults(null).ntfy_enabled === true,
  '기본값: 발주 OFF · 취소 OFF · ntfy ON');
check(bot.botSettingsWithDefaults({ ntfy_enabled: false }).ntfy_enabled === false,
  '명시적 ntfy_enabled=false 는 유지');
check(bot.botSummary({ auto_confirm_enabled: true, auto_cancel_enabled: false, ntfy_enabled: true })
  === '발주 ON · 취소 OFF · 알림 ON', '요약 문구');
check(bot.botSummary({ auto_confirm_enabled: false, auto_cancel_enabled: false, ntfy_enabled: true })
  === '발주 OFF · 취소 OFF · 알림 ON', '요약 문구(둘 다 OFF)');

check(bot.botActionLabel('AUTO_CONFIRM') === '발주확인'
  && bot.botActionLabel('AUTO_CANCEL') === '취소승인'
  && bot.botActionLabel('AUTO_CANCEL_SKIPPED') === '취소보류'
  && bot.botActionLabel('ERROR') === '오류', '동작 이름 4종');
check(bot.botResultLabel('SUCCESS') === '성공' && bot.botResultLabel('SKIPPED') === '보류'
  && bot.botResultLabel('FAILED_PERMANENT') === '실패' && bot.botResultLabel('FAILED') === '재시도 대기',
  '결과 이름');
check(bot.botResultKind('SUCCESS') === 'ok' && bot.botResultKind('SKIPPED') === 'warn'
  && bot.botResultKind('FAILED_PERMANENT') === 'bad', '결과 색 구분');
check(bot.botOrderTail('PG-12345') === '12345', '주문 끝자리 5자리', bot.botOrderTail('PG-12345'));
check(bot.botOrderTail('') === '', '빈 주문번호 끝자리');

const today = '2026-12-17';
const dayOf = (v) => String(v || '').slice(0, 10); // 테스트에선 ISO 앞 10자리
const logs = [
  { id: 1, action_type: 'AUTO_CONFIRM', status: 'SUCCESS', created_at: '2026-12-17T01:00:00+09:00' },
  { id: 2, action_type: 'AUTO_CONFIRM', status: 'FAILED_PERMANENT', created_at: '2026-12-17T01:01:00+09:00' },
  { id: 3, action_type: 'AUTO_CANCEL', status: 'SUCCESS', created_at: '2026-12-17T02:00:00+09:00' },
  { id: 4, action_type: 'AUTO_CANCEL_SKIPPED', status: 'SKIPPED', created_at: '2026-12-17T02:01:00+09:00' },
  { id: 5, action_type: 'AUTO_CONFIRM', status: 'SUCCESS', created_at: '2026-12-16T23:59:59+09:00' },
  { id: 6, action_type: 'AUTO_CANCEL', status: 'SUCCESS', created_at: '2026-12-16T12:00:00+09:00' }
];
const counts = bot.countTodayBotActions(logs, today, dayOf);
check(counts.confirm === 1 && counts.cancel === 1, '오늘(KST 날짜) 자동 발주 1건 · 자동 취소 1건', counts);

check(bot.maxBotLogId(logs) === 6, 'maxBotLogId');
check(bot.maxShipmentId([{ shipment_id: 3 }, { shipment_id: 11 }, { shipment_id: null }]) === 11, 'maxShipmentId');
check(bot.pickFreshBotLogs(logs, 4).map((l) => l.id).join(',') === '6,5', '기준선(4)보다 새 로그만 내림차순', bot.pickFreshBotLogs(logs, 4).map((l) => l.id));
check(bot.pickFreshBotLogs(logs, 6).length === 0, '기준선과 같으면 새 로그 0');
check(bot.pickFreshShipments([{ shipment_id: 3 }, { shipment_id: 4 }], 3).map((s) => s.shipment_id).join(',') === '4', '새 shipment 만');

/* 알림 문구 */
{
  const notes = bot.buildBotNotifications([
    { id: 10, action_type: 'AUTO_CONFIRM', status: 'SUCCESS', product_order_id: 'P-00010', item_summary: '아이폰 13 액정 × 1' },
    { id: 11, action_type: 'AUTO_CONFIRM', status: 'SUCCESS', product_order_id: 'P-00011', item_summary: '아이폰 12 배터리 × 2' }
  ]);
  check(notes.length === 1 && notes[0].title === '📱 신규 발주확인 2건', '발주확인 2건은 1건 알림으로 묶음', notes);
  check(notes[0].body.includes('신규 2건 발주 완료') && notes[0].body.includes('아이폰 13 액정'), '발주확인 알림 본문', notes[0].body);
  check(notes[0].tag === 'analo-confirm-11', '알림 tag 에 최신 id', notes[0].tag);
}
{
  const notes = bot.buildBotNotifications([
    { id: 12, action_type: 'AUTO_CANCEL', status: 'SUCCESS', product_order_id: 'PG-55555', item_summary: '아이폰 13 액정 × 1' }
  ]);
  check(notes.length === 1 && notes[0].title === '🗑️ 자동 취소 승인 1건', '취소 승인 알림');
  check(notes[0].body === '주문번호 끝자리 55555 자동 취소/환불 완료', '취소 승인 알림 본문', notes[0].body);
}
{
  const notes = bot.buildBotNotifications([
    { id: 13, action_type: 'AUTO_CANCEL_SKIPPED', status: 'SKIPPED', product_order_id: 'PG-77777',
      message: '이미 출고 완료된 건이라 수동 확인 필요' }
  ]);
  check(notes.length === 1 && notes[0].title.includes('자동 취소 보류'), '취소보류 알림');
  check(notes[0].body.includes('주문번호 끝자리 77777')
    && notes[0].body.includes('이미 출고 완료된 건이라 수동 확인 필요'), '취소보류 알림 본문', notes[0].body);
  check(notes[0].kind === 'skipped', '취소보류 kind');
}
{
  const notes = bot.buildBotNotifications([
    { id: 14, action_type: 'AUTO_CONFIRM', status: 'FAILED', product_order_id: 'P-1' },
    { id: 15, action_type: 'AUTO_CONFIRM', status: 'IN_PROGRESS', product_order_id: 'P-2' }
  ]);
  check(notes.length === 0, '재시도 대기(FAILED)·처리중은 알리지 않는다', notes);
}
{
  const notes = bot.buildBotNotifications([
    { id: 16, action_type: 'AUTO_CANCEL', status: 'FAILED_PERMANENT', product_order_id: 'P-99999',
      error_code: 'INVALID_STATUS', message: '상태 불일치' }
  ]);
  check(notes.length === 1 && notes[0].title.includes('자동 처리 실패') && notes[0].body.includes('99999'), '영구 실패 알림', notes);
}
{
  const notes = bot.buildBotNotifications([
    { id: 17, action_type: 'AUTO_CANCEL_SKIPPED', status: 'SKIPPED', product_order_id: 'P-11111', message: '보류' },
    { id: 18, action_type: 'AUTO_CONFIRM', status: 'SUCCESS', product_order_id: 'P-22222', item_summary: 'x' }
  ]);
  check(notes.length === 2 && notes[0].kind === 'skipped' && notes[1].kind === 'confirm',
    '보류를 가장 먼저 띄우고 발주확인은 따로', notes.map((n) => n.kind));
}
{
  const n = bot.buildShipmentNotification([{ shipment_id: 900, recipient: '홍길동', order_no: 'ORD-12345', total_qty: 1 }]);
  check(n && n.title === '📦 새 주문 1건' && n.body.includes('홍길동') && n.body.includes('12345'), '새 주문 알림', n);
  check(n.tag === 'analo-new-order-900', '새 주문 알림 tag');
  const n2 = bot.buildShipmentNotification([{ shipment_id: 901, recipient: '김철수' }, { shipment_id: 902, recipient: '이영희' }]);
  check(n2.title === '📦 새 주문 2건' && n2.body === '김철수 외 1건', '새 주문 여러 건 요약', n2);
}

/* ---------- 2. 로컬 저장소 봇 설정 ---------- */
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };
{
  const store = createLocalStore();
  const first = await store.loadBot();
  check(first.settings.auto_confirm_enabled === false && first.settings.auto_cancel_enabled === false
    && first.settings.ntfy_enabled === true, '로컬 기본값 OFF/OFF/ON', first.settings);
  const r1 = await store.setBotSettings({ auto_confirm_enabled: true });
  check(r1.ok === true && r1.auto_confirm_enabled === true && r1.auto_cancel_enabled === false,
    '로컬 토글 부분 업데이트(발주만 ON)', r1);
  const r2 = await store.setBotSettings({ auto_cancel_enabled: true });
  check(r2.auto_confirm_enabled === true && r2.auto_cancel_enabled === true, '두 번째 토글도 유지', r2);
  const r3 = await store.setBotSettings({ ntfy_enabled: false });
  check(r3.ntfy_enabled === false && r3.auto_confirm_enabled === true, 'ntfy 끄기', r3);
  const saved = await store.loadBot();
  check(saved.settings.auto_confirm_enabled === true && saved.settings.ntfy_enabled === false,
    '저장된 설정 다시 읽기', saved.settings);
}

/* ---------- 3. 소스 배선 ---------- */
{
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const storeSrc = readFileSync(new URL('../assets/lib/store.js', import.meta.url), 'utf8');
  const idxSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const migSrc = readFileSync(new URL('../supabase/migrations/012_auto_order_bot.sql', import.meta.url), 'utf8');
  const botSrc = readFileSync(new URL('../assets/lib/bot.js', import.meta.url), 'utf8');

  check(idxSrc.includes('id="botPanel"') && idxSrc.includes('id="botAutoConfirm"')
    && idxSrc.includes('id="botAutoCancel"') && idxSrc.includes('id="botNtfy"')
    && idxSrc.includes('id="botLogs"') && idxSrc.includes('id="botToday"'), 'index.html: 봇 패널·토글 3개·내역·오늘 건수');
  check(idxSrc.includes('id="btnPcNotify"') && idxSrc.includes('PC 알림 켜기'), 'index.html: PC 알림 버튼');
  check(idxSrc.includes('styles.css?v=20261223a') && idxSrc.includes('app.js?v=20261223b'), 'index.html: 캐시 버전 20261223a');
  check(appSrc.includes("from './lib/bot.js?v=20261217l'"), 'app.js: bot.js import(버전 i)');
  check(appSrc.includes('silent: true') && appSrc.includes('new Notification('), 'app.js: silent:true Notification');
  /* 2026-12-17 업그레이드: 확인 전까지 PC 알림이 사라지지 않도록 requireInteraction */
  check(appSrc.includes('requireInteraction: true'), 'app.js: PC 알림 requireInteraction:true(사용자가 닫기 전까지 유지)');
  check(appSrc.includes('note.onclick') && appSrc.includes('focusFromNotification'),
    'app.js: 알림 클릭 → window.focus() + 해당 화면 이동');
  check(appSrc.includes('salealert.js') && appSrc.includes('pushAlerts('),
    'app.js: 화면 안 팔렸습니다 알림 배선');
  check(appSrc.includes('botBaselineReady') && appSrc.includes('primeNotifyBaseline'),
    'app.js: 첫 로드 기준선(알림 폭탄 방지)');
  check(appSrc.includes('LAST_NOTIFIED_BOT_KEY') && appSrc.includes('LAST_NOTIFIED_SHIP_KEY'),
    'app.js: 멀티탭 중복 알림 방지(공유 localStorage id)');
  check(appSrc.includes('Notification.requestPermission()') && appSrc.includes('analo.pcNotify.v1'),
    'app.js: 권한 요청 + localStorage 설정 저장');
  check(appSrc.includes("document.addEventListener('visibilitychange'") && appSrc.includes('setInterval(botQuietRefresh, 20000)'),
    'app.js: 20초 폴링 + visibilitychange 즉시 갱신');
  check(appSrc.includes("if (checked) {") && appSrc.includes('confirmModal({') && appSrc.includes('PC 24H 봇이 꺼져 있는지 확인하세요'),
    'app.js: ON 토글 확인 다이얼로그(낙관적 업데이트 금지)');
  check(appSrc.includes('notificationsSupported()') && appSrc.includes('PC 알림 차단됨'),
    'app.js: 권한 거부·미지원 안내');
  check(appSrc.includes("esc(l.item_summary") || appSrc.includes("esc(main)"), 'app.js: 내역 textContent/esc 렌더(XSS 방지)');

  /* 자동 발주 전용 탭 분리(2026-12-17) */
  check(idxSrc.includes('data-view="bot"') && idxSrc.includes('id="view-bot"')
    && idxSrc.includes('id="tabBotDot"') && idxSrc.includes('id="tabBotDotM"'),
    'index.html: 자동 발주 탭(상단·하단) + 상태 점');
  {
    const outStart = idxSrc.indexOf('id="view-outbound"');
    const botStart = idxSrc.indexOf('id="view-bot"');
    const inStart = idxSrc.indexOf('id="view-inbound"');
    const panelAt = idxSrc.indexOf('id="botPanel"');
    check(outStart > -1 && botStart > outStart && panelAt > botStart && panelAt < inStart && inStart > botStart,
      'index.html: 봇 패널이 출고 검수가 아닌 자동 발주 전용 view-bot 안에 있다');
    const outboundBlock = idxSrc.slice(outStart, botStart);
    check(!outboundBlock.includes('botPanel') && !outboundBlock.includes('botAutoConfirm') && !outboundBlock.includes('botToday')
      && !outboundBlock.includes('botLogs'), 'index.html: 출고 검수 화면에는 자동 발주 패널 요소가 없다');
    check(!idxSrc.includes('id="botToggle"') && !idxSrc.includes('id="botBody" hidden'),
      'index.html: 접이식 토글 제거 — 자동 발주 탭에서 항상 펼쳐진 전용 화면');
    check(idxSrc.includes('<span>자동 발주</span>') && idxSrc.includes('tabbtn-label">자동 발주'),
      'index.html: 탭 라벨 자동 발주(상단·하단)');
  }
  check(appSrc.includes("outbound: 'can_outbound', bot: 'can_outbound'")
    && appSrc.includes("'outbound', 'bot', 'talktalk', 'forecast', 'inbound', 'stock', 'logs', 'accounts', 'settings'"),
    'app.js: 자동 발주 탭 권한(can_outbound)·화면 전환 목록(톡톡 탭 포함)');
  check(appSrc.includes("else if (ST.view === 'bot') { renderBotPanel(); }")
    && appSrc.includes("if (view === 'bot') { loadBot(false); }"),
    'app.js: 자동 발주 탭 렌더·진입 시 갱신');
  check(appSrc.includes("['#tabBotDot', '#tabBotDotM']") && appSrc.includes("tab-dot' + (active ? ' on' : '')"),
    'app.js: 탭 상태 점(발주·취소 ON 이면 초록)');
  check(appSrc.includes('btnPcNotify') && appSrc.includes('startBotWatch();')
    && appSrc.includes('setInterval(botQuietRefresh, 20000)') && appSrc.includes('silent: true'),
    'app.js: PC 알림 버튼·20초 폴링·silent 알림 유지(탭 위치 무관)');
  check(!appSrc.includes('BOT_OPEN_KEY') && !appSrc.includes('botToggle'), 'app.js: 접이식 패널 상태 제거');
  {
    const cssSrc = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');
    check(cssSrc.includes('.tab-dot.on') && cssSrc.includes('.tabbtn .tab-dot')
      && cssSrc.includes('.bot-hero') && cssSrc.includes('.bot-body { padding: 16px 18px 18px; display: grid;'),
      'styles.css: 자동 발주 탭 상태 점·전용 화면 스타일');
  }

  check(storeSrc.includes("client.from('bot_settings')")
    && storeSrc.includes("select('id,auto_confirm_enabled,auto_cancel_enabled,ntfy_enabled,updated_at')"),
    'store.js: bot_settings 조회 컬럼에 ntfy_topic 없음');
  check(!storeSrc.includes(".select('*').eq('id', 1)") && !/bot_settings'\)\s*\.select\('\*'\)/.test(storeSrc),
    'store.js: bot_settings 를 select * 로 읽지 않는다');
  check(storeSrc.includes("client.rpc('wms_set_bot_settings', args)"), 'store.js: RPC 이름 wms_set_bot_settings');
  check(storeSrc.includes("client.from('bot_action_logs')"), 'store.js: bot_action_logs 조회');
  check(storeSrc.includes('async loadBot()') && storeSrc.includes('async setBotSettings(patch)'),
    'store.js: 로컬·클라우드 모두 loadBot/setBotSettings');
  check(botSrc.includes('export function buildBotNotifications') && botSrc.includes('export function buildShipmentNotification'),
    'bot.js: 알림 문구 함수 export');

  check(migSrc.includes('create table if not exists public.bot_settings')
    && migSrc.includes('auto_confirm_enabled boolean not null default false')
    && migSrc.includes('auto_cancel_enabled boolean not null default false')
    && migSrc.includes('ntfy_enabled boolean not null default true')
    && migSrc.includes("ntfy_topic text not null default 'Analo_order_secret99'")
    && migSrc.includes('check (id = 1)'), '012: bot_settings 단일 행·기본값 OFF/OFF/ON');
  check(migSrc.includes('create table if not exists public.bot_action_logs')
    && migSrc.includes("action_type in ('AUTO_CONFIRM', 'AUTO_CANCEL', 'AUTO_CANCEL_SKIPPED', 'ERROR')")
    && migSrc.includes("status in ('IN_PROGRESS', 'SUCCESS', 'FAILED', 'FAILED_PERMANENT', 'SKIPPED')"),
    '012: bot_action_logs 동작·상태 제약');
  check(migSrc.includes('uq_bot_action_logs_terminal_or_active')
    && migSrc.includes("where status in ('IN_PROGRESS', 'SUCCESS', 'FAILED_PERMANENT', 'SKIPPED')"),
    '012: 중복 방지 부분 유니크 인덱스');
  check(migSrc.includes('enable row level security')
    && migSrc.includes("public.wms_has_permission('can_outbound')")
    && migSrc.includes('revoke all on table public.bot_settings from anon')
    && migSrc.includes('grant select (id, auto_confirm_enabled, auto_cancel_enabled, ntfy_enabled, updated_at, updated_by)'),
    '012: RLS can_outbound · anon 차단 · ntfy_topic 컬럼 SELECT 제외');
  check(migSrc.includes('create or replace function public.wms_set_bot_settings(')
    && migSrc.includes('security definer') && migSrc.includes('set search_path = public, pg_temp')
    && migSrc.includes('revoke all on function public.wms_set_bot_settings(boolean, boolean, boolean) from public'),
    '012: wms_set_bot_settings security definer·search_path·권한 회수');
  check(!/update\s+public\.(products|inventory_balances|shipments|shipment_items)\b/i.test(migSrc)
    && !/insert\s+into\s+public\.(products|inventory_balances|shipments|shipment_items)\b/i.test(migSrc)
    && !/delete\s+from\s+public\.(products|inventory_balances|shipments|shipment_items)\b/i.test(migSrc),
    '012: 기존 재고·송장 테이블을 건드리지 않는다');
  check(!/contents\/qnas|register_qna_answer|get_unanswered_qnas|commentContent/i.test(migSrc + botSrc)
    && !/qna/i.test(appSrc), 'Q&A 문의 답변 기능을 포함하지 않는다');
}

console.log('\n' + passed + ' PASS / ' + failed + ' FAIL' + (failed ? '  (FAILED)' : '  ALL PASS'));
process.exit(failed ? 1 : 0);
