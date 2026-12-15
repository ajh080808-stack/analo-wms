/* 당일 목록 마감 표시

   '오늘 목록 마감'은 DB 행을 건드리지 않고, 이 브라우저에서 그날 송장 목록을
   화면에서 내리는 표시만 남긴다. 날짜가 바뀌면 어차피 모든 기기에서 자동으로
   빠지므로(자정 지나면 지난 송장), 마감은 그날 저녁 목록을 미리 치우는 용도다.
   새 명세를 올리면 그날 표시를 지워 목록을 다시 연다. */

const KEY = 'analo.dayclose.v1';
const KEEP_DAYS = 14;

function readAll() {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) { return {}; }
}

function writeAll(map) {
  try { localStorage.setItem(KEY, JSON.stringify(map)); } catch (e) {}
}

function prune(map) {
  const days = Object.keys(map).sort();
  while (days.length > KEEP_DAYS) {
    delete map[days.shift()];
  }
  return map;
}

/* { at: ISO, count: 마감한 건수 } 또는 null */
export function dayCloseInfo(day) {
  if (!day) return null;
  const row = readAll()[day];
  return row && row.at ? row : null;
}

export function isDayClosed(day) {
  return !!dayCloseInfo(day);
}

export function closeDay(day, count) {
  if (!day) return null;
  const map = readAll();
  map[day] = { at: new Date().toISOString(), count: Number(count) || 0 };
  writeAll(prune(map));
  return map[day];
}

export function openDay(day) {
  if (!day) return;
  const map = readAll();
  if (!map[day]) return;
  delete map[day];
  writeAll(map);
}

export function closedDays() {
  return Object.keys(readAll()).sort().reverse();
}
