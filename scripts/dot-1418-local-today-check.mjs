// Юнит: «сегодня» карточки в её собственном поясе против UTC-даты сборки.
// Приёмка: на ОБОИХ слотах rebuild окно устаревания для МСК/Кипра/Бали = 0,
// а UTC-счёт (как сейчас в seo-prerender) — показывает прежнее окно (CONTROL).
import { cityZone, localTodayIso, utcTodayIso } from './card-local-today.mjs';

let ok = 0; let fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok += 1; console.log(`ok   ${name}`); } else { fail += 1; console.log(`FAIL ${name} ${extra}`); }
};

// Пояса
t('zone Никосия', cityZone('Никосия, Кипр') === 'Europe/Nicosia', cityZone('Никосия, Кипр'));
t('zone Лимасол', cityZone('Лимасол, Кипр') === 'Europe/Nicosia');
t('zone Убуд', cityZone('Убуд, Bali') === 'Asia/Makassar', cityZone('Убуд, Bali'));
t('zone Печату (Улувату)', cityZone('Печату (Улувату), Bali') === 'Asia/Makassar');
t('zone Дананг', cityZone('Дананг, Вьетнам') === 'Asia/Ho_Chi_Minh');
t('zone Нячанг', cityZone('Нячанг') === 'Asia/Ho_Chi_Minh');
t('zone неизвестного города -> Europe/Moscow', cityZone('Атлантида') === 'Europe/Moscow');
t('zone пустой метки -> Europe/Moscow', cityZone(null) === 'Europe/Moscow');

// Слот 17:50Z (20:50 МСК): местная дата = 11.12 у МСК/Кипра/Бали, UTC = 10.12
const slotA = '2026-12-10T17:50:00Z';
t('17:50Z UTC = 10.12 (как считает пререндер)', utcTodayIso(slotA) === '2026-12-10');
// МСК (UTC+3) в 17:50Z — это 20:50 того же 10.12: дата сборки локально ВЕРНА,
// окно 8.17 ч возникает ПОЗЖЕ (после местной полуночи 21:00Z до сборки 05:10Z).
t('17:50Z МСК = 10.12 (в момент сборки верно)', localTodayIso('Россия', slotA) === '2026-12-10', localTodayIso('Россия', slotA));
t('17:50Z Кипр = 10.12 (22:50 местного, верно)', localTodayIso('Никосия, Кипр', slotA) === '2026-12-10', localTodayIso('Никосия, Кипр', slotA));
t('17:50Z Бали = 11.12 (01:50 местного)', localTodayIso('Убуд, Bali', slotA) === '2026-12-11', localTodayIso('Убуд, Bali', slotA));

// Слот 05:10Z (08:10 МСК): все три пояса уже 11.12
const slotB = '2026-12-11T05:10:00Z';
t('05:10Z МСК = 11.12', localTodayIso('Россия', slotB) === '2026-12-11');
t('05:10Z Кипр = 11.12', localTodayIso('Лимасол, Кипр', slotB) === '2026-12-11');
t('05:10Z Бали = 11.12', localTodayIso('Чангу, Bali', slotB) === '2026-12-11');

// Вьетнам UTC+7: в 17:50Z = 00:50 11.12
t('17:50Z Вьетнам = 11.12', localTodayIso('Дананг, Вьетнам', slotA) === '2026-12-11');

// Какой-нибудь ранний слот 01:00Z — Бали уже 09:00 11.12, Кипр 03:00 11.12
t('01:00Z Кипр = 11.12', localTodayIso('Пафос, Кипр', '2026-12-11T01:00:00Z') === '2026-12-11');
t('01:00Z МСК = 11.12', localTodayIso('Россия', '2026-12-11T01:00:00Z') === '2026-12-11');

// CONTROL: зонд не слепой — UTC-счёт на слоте A обязан дать вчерашнюю дату
const ctl = utcTodayIso(slotA);
t('CONTROL: UTC-счёт даёт 10.12 на слоте 17:50Z', ctl === '2026-12-10', ctl);
t('CONTROL: поэтому класс существует (локальная != UTC)', localTodayIso('Убуд, Bali', slotA) !== ctl);

console.log(`\nИТОГ: ok ${ok}, fail ${fail}`);
process.exit(fail ? 1 : 0);
