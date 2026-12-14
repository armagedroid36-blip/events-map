// Юнит проверки cleanEndTime (scripts/end-time-guard.mjs) на реальных формах
// данных источников: заглушка снимается, настоящее окончание остаётся.
import { cleanEndTime } from './end-time-guard.mjs';

const cases = [
  // [вход, ожидание, описание]
  [{ start_date: '2026-10-18', start_time: '16:00', end_date: '2026-10-18', end_time: '00:00' }, null,
    'Cyprus Now: полночь того же дня = окончания нет (4576efc3)'],
  [{ start_date: '2026-11-07', start_time: '14:00', end_date: '2026-11-07', end_time: '12:00' }, null,
    'окончание раньше начала того же дня = заглушка'],
  [{ start_date: '2026-10-20', start_time: '18:00', end_date: '2026-10-20', end_time: '09:00' }, null,
    'cyprus.bz endDate=startDate (dfe6ba57)'],
  [{ start_date: '2026-10-24', start_time: '19:00', end_date: '2026-10-24', end_time: '14:00' }, null,
    'Балифорум UTC-полночь (af61ca24)'],
  [{ start_date: '2026-10-10', start_time: '09:00', end_date: '2026-10-11', end_time: '00:00' }, '00:00',
    'многодневное: полночь ПОСЛЕДНЕГО дня — настоящее окончание, оставляем'],
  [{ start_date: '2026-10-10', start_time: '13:00', end_date: '2026-10-10', end_time: '15:00' }, '15:00',
    'настоящий диапазон в один день'],
  // До правила 24.11 (183eb4a54fd) этот кейс ждал 20:59 — считался «ночным переходом».
  // Но 23:00 -> 20:59 следующего дня = 22 часа, это не ночь: у CN end_at — конец СУТОК
  // (20:59Z = 22:59 местного), т.е. та же заглушка, что 23:59. Правило 24.11 снимает её;
  // живые карточки класса (Historic Limassol Walk) в снимке 14.12 уже с end_time null,
  // законных ночных переходов (конец <= 06:00) 59 — они остаются.
  [{ start_date: '2026-10-10', start_time: '23:00', end_date: '2026-10-11', end_time: '20:59' }, null,
    'конец суток следующего дня, а не ночь (Historic Limassol Walk, 0863b0c6) -> снимаем'],
  [{ start_date: '2026-10-10', start_time: null, end_date: '2026-10-10', end_time: '00:00' }, '00:00',
    'начала нет — не догадываемся'],
  [{ start_date: '2026-10-10', start_time: '20:00', end_date: '2026-10-10', end_time: null }, null,
    'окончания нет'],
  [{ start_date: '2026-10-24', start_time: null, end_date: '2026-10-24', end_time: '23:59' }, null,
    'заглушка ленты: 23:59 без начала — окончание бессмысленно (Savaya, dfd56bc5)'],
  [{ start_date: '2026-10-24', start_time: '19:30', end_date: '2026-10-24', end_time: '23:59' }, '23:59',
    'начало есть, 23:59 — настоящее окончание, оставляем'],
];

let ok = 0;
for (const [input, want, desc] of cases) {
  const got = cleanEndTime(input);
  const pass = got === want;
  if (pass) ok++;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${desc} -> ${JSON.stringify(got)} (ждали ${JSON.stringify(want)})`);
}
console.log(`\nИтог: ${ok}/${cases.length}`);
process.exit(ok === cases.length ? 0 : 1);
