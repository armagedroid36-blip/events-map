// Юнит-проверка формата диапазона недели (промпт 150 №1): статика
// (weekRangeRu/weekRangeEn из scripts/seo-prerender.mjs) должна печатать год
// ОДИН раз — как SPA (CityWeek.weekRange, seo.ts weekRangeText).
//
// Функции не экспортируются (модуль seo-prerender.mjs при импорте запускает
// сборку), поэтому берём их исходники регексом и исполняем в изоляции.
//
// Запуск: node scripts/dot-150-1-weekrange-year-check.mjs

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'scripts', 'seo-prerender.mjs'), 'utf8');

const grab = (name) => {
  const m = new RegExp(`function ${name}\\(start, end\\) \\{[\\s\\S]*?\\n\\}`).exec(src);
  if (!m) throw new Error(`${name} не найдена`);
  return m[0];
};
const monthsRu = /const RU_MONTHS_GEN = \[[\s\S]*?\];/.exec(src)[0];
const monthsEn = /const EN_MONTHS_FULL = \[[\s\S]*?\];/.exec(src)[0];

const factory = new Function(
  `${monthsRu}\n${monthsEn}\n${grab('weekRangeRu')}\n${grab('weekRangeEn')}\nreturn { weekRangeRu, weekRangeEn };`,
);
const { weekRangeRu, weekRangeEn } = factory();

// Эталон SPA — та же логика (CityWeek.weekRange / seo.ts weekRangeText).
const spaRu = (start, end) => {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  if (ys === ye && ms === me) return `${ds}–${de} ${['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][ms - 1]} ${ys}`;
  return `${ds} ${['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][ms - 1]} – ${de} ${['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][me - 1]} ${ye}`;
};
const spaEn = (start, end) => {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  if (ys === ye && ms === me) return `${M[ms - 1]} ${ds}–${de}, ${ys}`;
  return `${M[ms - 1]} ${ds} – ${M[me - 1]} ${de}, ${ye}`;
};

let ok = 0;
let bad = 0;
const t = (name, cond, extra = '') => {
  if (cond) ok += 1;
  else {
    bad += 1;
    console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

const cases = [
  ['2026-11-16', '2026-11-22', '16–22 ноября 2026', 'November 16–22, 2026'],
  ['2026-11-30', '2026-12-06', '30 ноября – 6 декабря 2026', 'November 30 – December 6, 2026'],
  ['2026-12-26', '2027-01-01', '26 декабря – 1 января 2027', 'December 26 – January 1, 2027'],
  // те же формы на других датах
  ['2026-12-28', '2027-01-03', '28 декабря – 3 января 2027', 'December 28 – January 3, 2027'],
  ['2026-01-29', '2026-02-04', '29 января – 4 февраля 2026', 'January 29 – February 4, 2026'],
];
for (const [s, e, ru, en] of cases) {
  t(`RU ${s}..${e}`, weekRangeRu(s, e) === ru, `${weekRangeRu(s, e)} != ${ru}`);
  t(`EN ${s}..${e}`, weekRangeEn(s, e) === en, `${weekRangeEn(s, e)} != ${en}`);
  t(`RU == SPA ${s}..${e}`, weekRangeRu(s, e) === spaRu(s, e));
  t(`EN == SPA ${s}..${e}`, weekRangeEn(s, e) === spaEn(s, e));
}

// Год начала не печатается при смене года
t('RU без года начала', !weekRangeRu('2026-12-26', '2027-01-01').includes('2026'));
t('EN без года начала', !weekRangeEn('2026-12-26', '2027-01-01').includes('2026'));

// Длина title недельных страниц (проверяем на самых длинных названиях городов)
const RU_LOC = { 'Лимасол': 'Лимасоле', 'Никосия': 'Никосии', 'Нячанг': 'Нячанге', 'Дананг': 'Дананге', 'Бали': 'Бали', 'Кипр': 'Кипре', 'Ларнака': 'Ларнаке', 'Пафос': 'Пафосе' };
const EN_NAME = { 'Лимасол': 'Limassol', 'Никосия': 'Nicosia', 'Нячанг': 'Nha Trang', 'Дананг': 'Da Nang', 'Бали': 'Bali', 'Кипр': 'Cyprus', 'Ларнака': 'Larnaca', 'Пафос': 'Paphos' };
for (const city of Object.keys(RU_LOC)) {
  const ruTitle = `События ${RU_LOC[city]} на этой неделе: ${weekRangeRu('2026-12-26', '2027-01-01')} | MyPins`;
  const enTitle = `Events in ${EN_NAME[city]} this week: ${weekRangeEn('2026-12-26', '2027-01-01')} | MyPins`;
  t(`title RU ${city} <= 70 (${ruTitle.length})`, ruTitle.length <= 70);
  t(`title EN ${city} <= 70 (${enTitle.length})`, enTitle.length <= 70);
}

console.log(`\nИТОГ: ok ${ok}, fail ${bad}`);
process.exit(bad ? 1 : 0);
