/* 일일 자동 마감 규칙 검증 (node test/active-list-test.mjs)
   - 어제 등록 + 송장번호 있음 → 오늘 기본 목록에서 빠짐
   - 어제 들어옴 + 송장번호 없음 → 오늘 기본 목록에 계속 보임
   - 오늘 등록 + 송장번호 있음 → 오늘 기본 목록에 보임 */

import { kstDateKey, isTrackingMissing, dayState, isActiveToday, splitShipments } from '../assets/lib/active.js';

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) { failed += 1; }
}

const DAY = '2026-12-15';
const at = (iso) => iso;

const yesterdayTracked = {
  tracking_no: '2512345678901', recipient: '어제 고객', status: 'pending',
  created_at: at('2026-12-14T02:10:00.000Z'), archived_at: null, awaiting_tracking: false
};
const yesterdayUntracked = {
  tracking_no: '', recipient: '어제 19시 이후 주문', status: 'pending',
  created_at: at('2026-12-14T11:40:00.000Z'), archived_at: null, awaiting_tracking: false
};
const yesterdayTempNo = {
  tracking_no: 'TMP-20261214-01', recipient: '미발송 주문', status: 'pending',
  created_at: at('2026-12-14T11:50:00.000Z'), archived_at: null, awaiting_tracking: false
};
const todayTracked = {
  tracking_no: '2512345678902', recipient: '오늘 고객', status: 'pending',
  created_at: at('2026-12-15T01:05:00.000Z'), archived_at: null, awaiting_tracking: false
};
const todayDone = {
  tracking_no: '2512345678903', recipient: '오늘 완료', status: 'completed',
  created_at: at('2026-12-15T00:30:00.000Z'), completed_at: at('2026-12-15T02:00:00.000Z'),
  archived_at: null, awaiting_tracking: false
};
const todayClosed = {
  tracking_no: '2512345678904', recipient: '마감된 대기', status: 'pending',
  created_at: at('2026-12-15T00:40:00.000Z'), archived_at: at('2026-12-15T10:00:00.000Z'),
  awaiting_tracking: false
};
const yesterdayDone = {
  tracking_no: '2512345678905', recipient: '어제 완료', status: 'completed',
  created_at: at('2026-12-14T03:00:00.000Z'), completed_at: at('2026-12-14T05:00:00.000Z'),
  archived_at: null, awaiting_tracking: false
};

/* ---------------- 한국 시간 경계 ---------------- */
check(kstDateKey('2026-12-14T15:30:00.000Z') === DAY, 'UTC 15:30 = 한국 00:30 → 오늘', kstDateKey('2026-12-14T15:30:00.000Z'));
check(kstDateKey('2026-12-14T14:59:00.000Z') === '2026-12-14', 'UTC 14:59 = 한국 23:59 → 어제', kstDateKey('2026-12-14T14:59:00.000Z'));
check(kstDateKey('2026-12-15T14:59:00.000Z') === DAY, 'UTC 12-15 14:59 = 한국 23:59 → 오늘', kstDateKey('2026-12-15T14:59:00.000Z'));

/* ---------------- 송장번호 판정 ---------------- */
check(isTrackingMissing(yesterdayUntracked) === true, '빈 송장번호 = 미발송');
check(isTrackingMissing(yesterdayTempNo) === true, '임시 번호(TMP-) = 미발송');
check(isTrackingMissing({ tracking_no: '2512 3456 7890' }) === false, '공백 섞인 숫자 = 송장번호');
check(isTrackingMissing({ tracking_no: '12345678', awaiting_tracking: true }) === true, 'awaiting_tracking=true = 미발송');
check(isTrackingMissing({ tracking_no: '1234' }) === true, '자릿수 부족 = 미발송');

/* ---------------- 3가지 기본 케이스 ---------------- */
check(dayState(yesterdayTracked, DAY) === 'past', '어제 등록 + 송장번호 → past');
check(isActiveToday(yesterdayTracked, DAY) === false, '어제 등록 + 송장번호 → 오늘 목록에 없음');

check(dayState(yesterdayUntracked, DAY) === 'untracked', '어제 + 송장번호 없음 → untracked');
check(isActiveToday(yesterdayUntracked, DAY) === true, '어제 + 송장번호 없음 → 오늘 목록에 계속 보임');
check(isActiveToday(yesterdayTempNo, DAY) === true, '어제 + 임시 송장번호 → 오늘 목록에 계속 보임');

check(dayState(todayTracked, DAY) === 'today', '오늘 등록 + 송장번호 → today');
check(isActiveToday(todayTracked, DAY) === true, '오늘 등록 + 송장번호 → 오늘 목록에 보임');

/* ---------------- 보조 케이스 ---------------- */
check(dayState(todayClosed, DAY) === 'closed', '오늘 마감한 건 → closed');
check(isActiveToday(todayClosed, DAY) === false, '마감한 건 → 오늘 목록에 없음');
check(dayState(todayDone, DAY) === 'today', '오늘 완료 → today 상태 유지');

const split = splitShipments(
  [yesterdayTracked, yesterdayUntracked, yesterdayTempNo, todayTracked, todayDone, todayClosed, yesterdayDone],
  DAY
);

check(split.todayOpen.length === 3, '오늘 대기 = 오늘 송장 + 미발송 2건', split.todayOpen.map((s) => s.tracking_no));
check(split.todayOpen.some((s) => s.tracking_no === todayTracked.tracking_no), '오늘 대기 목록에 오늘 송장 있음');
check(split.todayOpen.some((s) => s.tracking_no === yesterdayUntracked.tracking_no), '오늘 대기 목록에 어제 미발송 건 있음');
check(!split.todayOpen.some((s) => s.tracking_no === yesterdayTracked.tracking_no), '오늘 대기 목록에 어제 송장 없음');
check(split.todayDone.length === 1, '오늘 완료 = 1건', split.todayDone.map((s) => s.tracking_no));
check(split.todayClosed.length === 1, '오늘 마감 = 1건', split.todayClosed.map((s) => s.tracking_no));
check(split.pastOpen.length === 2, '지난 미완료 = 어제 송장 + 마감 송장', split.pastOpen.map((s) => s.tracking_no));
check(split.pastDone.length === 1, '지난 완료 = 1건', split.pastDone.map((s) => s.tracking_no));

/* 다음 날이 되면 오늘 송장도 지난 송장으로 넘어가고, 미발송 건은 그대로 남는다 */
const NEXT = '2026-12-16';
const nextSplit = splitShipments([yesterdayTracked, yesterdayUntracked, todayTracked, todayDone], NEXT);
check(!nextSplit.todayOpen.some((s) => s.tracking_no === todayTracked.tracking_no), '다음 날: 오늘 송장이 기본 목록에서 빠짐');
check(nextSplit.todayOpen.some((s) => s.tracking_no === yesterdayUntracked.tracking_no), '다음 날: 미발송 건은 그대로 남음');
check(nextSplit.pastOpen.some((s) => s.tracking_no === todayTracked.tracking_no), '다음 날: 빠진 송장은 지난 송장에 있음');

/* ---------------- 마감 표시(이 브라우저) ---------------- */
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};

const { dayCloseInfo, isDayClosed, closeDay, openDay, closedDays } = await import('../assets/lib/dayclose.js');

check(isDayClosed(DAY) === false, '마감 전에는 마감 아님');
const mark = closeDay(DAY, 3);
check(isDayClosed(DAY) === true, '마감하면 마감 상태');
check(dayCloseInfo(DAY).count === 3, '마감 건수 기록', dayCloseInfo(DAY));
openDay(DAY);
check(isDayClosed(DAY) === false, '마감 취소하면 다시 열림');
check(dayCloseInfo(DAY) === null, '마감 취소하면 기록 삭제');

/* 최근 14일만 남긴다 */
for (let d = 1; d <= 20; d++) {
  closeDay('2026-11-' + String(d).padStart(2, '0'), 1);
}
const kept = closedDays();
check(kept.length === 14, '마감 기록은 최근 14일만 유지', kept.length);
check(kept[0] === '2026-11-20', '가장 최근 날짜가 앞', kept[0]);

console.log(failed ? '\n' + failed + ' FAILED' : '\nALL PASS');
if (typeof process !== 'undefined') process.exit(failed ? 1 : 0);
