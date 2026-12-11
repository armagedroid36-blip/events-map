// Юнит 1432: текст месячной посадочной обязан называть потолок MONTH_LIST_LIMIT.
// Импортирует реальный monthPageHtml из scripts/seo-prerender.mjs (SEO_NO_RUN=1).
import { monthPageHtml } from './seo-prerender.mjs';

const mk = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `id-${String(i).padStart(4, '0')}`,
    title: `Событие ${i}`,
    title_ru: `Событие ${i}`,
    title_en: `Event ${i}`,
    city: 'Лимасол, Кипр',
    address: 'Rialto Theatre, Limassol',
    start_date: '2026-12-12',
    start_time: '19:30',
    price: 0,
    category_id: 'concert',
  }));

function render(n, total, lang) {
  const list = mk(n);
  return monthPageHtml({
    cityPath: 'limassol',
    monthKey: '2026-12',
    lang,
    list,
    cells: new Map(),
    catById: new Map(),
    total,
  }).html;
}

let ok = 0;
let fail = 0;
const check = (name, cond) => {
  if (cond) { ok++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}`); }
};

const truncRu = render(50, 108, 'ru');
check('RU(50/108): FAQ честно говорит «Показаны 50 ближайших из 108»', truncRu.includes('Показаны 50 ближайших из 108'));
check('RU(50/108): нет ложного «Полный список … на этой странице»', !truncRu.includes('Полный список с датами и площадками — на этой странице'));
check('RU(50/108): есть ссылка «остальные на карте» на /limassol/', /Остальные 58 из 108 событий — на карте города: <a href="\/limassol\/"/.test(truncRu));
check('RU(50/108): строк-карточек ровно 50', (truncRu.match(/<li>/g) || []).length === 50);

const fullRu = render(21, 21, 'ru');
check('RU(21/21): остаётся «Полный список … на этой странице»', fullRu.includes('Полный список с датами и площадками — на этой странице'));
check('RU(21/21): блока «остальные на карте» нет', !fullRu.includes('seo-month-more'));

const truncEn = render(50, 347, 'en');
check('EN(50/347): FAQ называет потолок', truncEn.includes('Showing the 50 nearest of 347'));
check('EN(50/347): есть ссылка на карту города', truncEn.includes('The remaining 297 of 347 events are on the city map'));

const fullEn = render(9, 9, 'en');
check('EN(9/9): без упоминания потолка', fullEn.includes('The full list with dates is on this page.') && !fullEn.includes('nearest of'));

// CONTROL: подставной total меньше списка — потолка нет, текста про срез нет
const ctl = render(10, 5, 'ru');
check('CONTROL(total<list): фраза о срезе не появляется', !ctl.includes('Показаны') || !ctl.includes('из 5 событий'));

console.log(`\nИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
