// Приёмка задачи «датовые посадочные считают "сегодня" в поясе города».
//
// Проверяет:
//   A. Пояса городов (card-local-today.mjs): bali → Asia/Makassar,
//      da-nang/nha-trang → Asia/Ho_Chi_Minh, (кипрские) → Europe/Nicosia.
//   B. Слоты сборки: в 17:50Z у Бали и Вьетнама уже СЛЕДУЮЩИЙ день, у Кипра —
//      ещё текущий; летом Кипр на DST (+3) — сдвиг на сутки на 22:30Z.
//   C. Статика dist: дата в <title>, в h2 «События <дата>», в «Данные обновлены»
//      (<time datetime>) и в h2 недели — это ОДНА И ТА ЖЕ локальная дата города;
//      недельный диапазон — ровно 7 дней от неё.
//
// Запуск: node scripts/dot-1660-local-today-landings.mjs [--dist dist]

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cityZone, localTodayIso, utcTodayIso } from './card-local-today.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const DIST = join(ROOT, arg('dist', 'dist'));

let ok = 0;
let bad = 0;
const t = (name, cond, extra = '') => {
  if (cond) ok += 1;
  else {
    bad += 1;
    console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

// A. Пояса городов-посадочных
t('zone bali', cityZone('bali') === 'Asia/Makassar', cityZone('bali'));
t('zone da-nang', cityZone('da-nang') === 'Asia/Ho_Chi_Minh', cityZone('da-nang'));
t('zone nha-trang', cityZone('nha-trang') === 'Asia/Ho_Chi_Minh', cityZone('nha-trang'));
for (const c of ['cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos']) {
  t(`zone ${c}`, cityZone(c) === 'Europe/Nicosia', cityZone(c));
}

// B. Слоты сборки (17:50Z — дневная сборка; 05:10Z — ночная)
const slotDay = '2026-12-20T17:50:00Z';
t('17:50Z UTC-дата = 20.12', utcTodayIso(slotDay) === '2026-12-20', utcTodayIso(slotDay));
t('17:50Z Бали = 21.12', localTodayIso('bali', slotDay) === '2026-12-21', localTodayIso('bali', slotDay));
t('17:50Z Дананг = 21.12', localTodayIso('da-nang', slotDay) === '2026-12-21', localTodayIso('da-nang', slotDay));
t('17:50Z Нячанг = 21.12', localTodayIso('nha-trang', slotDay) === '2026-12-21', localTodayIso('nha-trang', slotDay));
t('17:50Z Кипр = 20.12', localTodayIso('nicosia', slotDay) === '2026-12-20', localTodayIso('nicosia', slotDay));
const slotNight = '2026-12-21T05:10:00Z';
for (const c of ['bali', 'da-nang', 'nicosia']) {
  t(`05:10Z ${c} = 21.12`, localTodayIso(c, slotNight) === '2026-12-21', localTodayIso(c, slotNight));
}
// DST Кипра: летом EEST (UTC+3) — в 22:30Z уже 02.07
t('DST Кипр 22:30Z летом = 02.07', localTodayIso('nicosia', '2026-07-01T22:30:00Z') === '2026-07-02', localTodayIso('nicosia', '2026-07-01T22:30:00Z'));
// Бали без DST: 16:00Z — уже полночь следующего дня
t('Бали 16:00Z = +1 день', localTodayIso('bali', '2026-12-20T16:00:00Z') === '2026-12-21', localTodayIso('bali', '2026-12-20T16:00:00Z'));

// C. Статика dist
const CITIES = ['bali', 'da-nang', 'nha-trang', 'cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos'];
const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const ruDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_RU[m - 1]} ${y}`;
};
const enDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS_EN[m - 1]} ${d}, ${y}`;
};
/** «21–27 декабря 2026» / «30 ноября – 6 декабря 2026» — как weekRangeRu в пре-рендере. */
const weekRangeRu = (start, end) => {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  if (ys === ye && ms === me) return `${ds}–${de} ${MONTHS_RU[ms - 1]} ${ys}`;
  if (ys === ye) return `${ds} ${MONTHS_RU[ms - 1]} – ${de} ${MONTHS_RU[me - 1]} ${ye}`;
  return `${ds} ${MONTHS_RU[ms - 1]} ${ys} – ${de} ${MONTHS_RU[me - 1]} ${ye}`;
};
/** «December 21–27, 2026» — как weekRangeEn в пре-рендере. */
const weekRangeEn = (start, end) => {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  if (ys === ye && ms === me) return `${MONTHS_EN[ms - 1]} ${ds}–${de}, ${ys}`;
  if (ys === ye) return `${MONTHS_EN[ms - 1]} ${ds} – ${MONTHS_EN[me - 1]} ${de}, ${ye}`;
  return `${MONTHS_EN[ms - 1]} ${ds}, ${ys} – ${MONTHS_EN[me - 1]} ${de}, ${ye}`;
};

if (!existsSync(DIST)) {
  console.log('dist нет — статическую часть пропускаю (сначала npm run build)');
} else {
  for (const city of CITIES) {
    for (const lang of ['ru', 'en']) {
      const base = lang === 'en' ? `en/${city}` : city;
      const file = join(DIST, ...base.split('/'), 'today', 'index.html');
      if (!existsSync(file)) {
        t(`${city}/${lang} today существует`, false, file);
        continue;
      }
      const html = readFileSync(file, 'utf8');
      const title = (/<title>([\s\S]*?)<\/title>/i.exec(html) ?? [])[1] ?? '';
      // <time datetime="YYYY-MM-DD"> рядом с «Данные обновлены»
      const upd = /(?:Данные обновлены|Data updated)[^<]*<time datetime="(\d{4}-\d{2}-\d{2})"/.exec(html);
      const updIso = upd ? upd[1] : '';
      const h2 = lang === 'en' ? `Events on ${enDate(updIso)}` : `События ${ruDate(updIso)}`;
      t(`${city}/${lang} today title содержит дату «Данные обновлены»`, Boolean(updIso) && title.includes(lang === 'en' ? enDate(updIso) : ruDate(updIso)), `«${title}» vs ${updIso}`);
      t(`${city}/${lang} today h2 списка = локальная дата`, html.includes(`>${h2}<`), h2);
      t(`${city}/${lang} today дата — локальная дата города`, updIso === localTodayIso(city), `${updIso} vs ${localTodayIso(city)}`);

      const wfile = join(DIST, ...base.split('/'), 'this-week', 'index.html');
      if (!existsSync(wfile)) continue;
      const whtml = readFileSync(wfile, 'utf8');
      const wupd = /(?:Данные обновлены|Data updated)[^<]*<time datetime="(\d{4}-\d{2}-\d{2})"/.exec(whtml);
      const wUpdIso = wupd ? wupd[1] : '';
      t(`${city}/${lang} week «Данные обновлены» = локальная дата города`, wUpdIso === updIso && wUpdIso === localTodayIso(city), `${wUpdIso} vs ${updIso}`);
      // диапазон в title: ровно D–D+6 теми же словами, что в h2
      const end = addDays(wUpdIso, 6);
      const wtitle = (/<title>([\s\S]*?)<\/title>/i.exec(whtml) ?? [])[1] ?? '';
      const range = lang === 'en' ? weekRangeEn(wUpdIso, end) : weekRangeRu(wUpdIso, end);
      t(`${city}/${lang} week title содержит диапазон D–D+6`, wtitle.includes(range), `«${wtitle}» нет «${range}»`);
    }
  }
}

console.log(`\nИТОГ: ok ${ok}, fail ${bad}`);
process.exit(bad ? 1 : 0);
