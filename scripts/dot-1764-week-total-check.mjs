// Приёмка задачи «недельные посадочные: честное число событий недели».
//
// Пре-рендер пишет на странице только ближайшие WEEK_LIST_LIMIT (50) событий
// окна, но тексты (интро, FAQ, description) обязаны называть ПОЛНОЕ число
// событий недели (total) и честно говорить «Показаны 50 ближайших из N» +
// «Остальные K из N — на карте города». При total <= 50 — всё дословно как
// раньше (никаких «из N» и «Остальные»).
//
// Проверяет на собранном dist:
//   A. Для каждого города/языка: N из intro == N из description == N из
//      «Показаны N ближайших из M» == N в «Остальные K из M»; K == M - 50.
//   B. Ссылок на события на странице ровно 50 == ItemList.numberOfItems ==
//      числу <li> списка (как на месячных), N > 50 при усечении.
//   C. Если усечения нет — слов «из N» и «Остальные» нет, число == list.length.
//   D. Ссылка «Остальные…» ведёт на хаб своего языка.
//
// Запуск: node scripts/dot-1764-week-total-check.mjs [--dist dist]

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const DIST = isAbsolute(arg('dist', 'dist')) ? arg('dist', 'dist') : join(ROOT, arg('dist', 'dist'));
const CITIES = ['bali', 'da-nang', 'nha-trang', 'cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos'];
const LIMIT = 50;

const unescape = (s) =>
  String(s).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Реальное число событий окна недели считаем по тому же снимку, что читал
// пре-рендер (dist/data/events.json — полный активный набор: generated_at +
// карточки), город — через cityPath/isCyprusCity из src/lib/address.ts, дата —
// nextOccurrenceDate из src/lib/recurrence.ts. Иначе проверка «N == полное
// число» сверяла бы страницу сама с собой, а старый баг (50 вместо N) проходил
// бы незамеченным.
import { readFileSync as readSync } from 'node:fs';
const { createJiti } = await import('jiti');
const jiti = createJiti(import.meta.url);
const { nextOccurrenceDate } = await jiti.import(join(ROOT, 'src/lib/recurrence.ts'));
const addr = await jiti.import(join(ROOT, 'src/lib/address.ts'));
const { localTodayIso } = await import('./card-local-today.mjs');
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
let ALL_CARDS = null;
const expectedTotal = (city, lang) => {
  if (!ALL_CARDS) {
    try {
      ALL_CARDS = JSON.parse(readSync(join(DIST, 'data', 'events.json'), 'utf8')).cards || [];
    } catch {
      return null;
    }
  }
  const start = localTodayIso(city, JSON.parse(readSync(join(DIST, 'data', 'events.json'), 'utf8')).generated_at);
  const end = addDays(start, 6);
  return ALL_CARDS.filter((c) => {
    const inCity = city === 'cyprus' ? addr.isCyprusCity(c.city) : addr.cityPath(c.city) === city;
    if (!inCity) return false;
    const n = nextOccurrenceDate(c, start);
    if (!n || n < start || n > end) return false;
    if (lang === 'en' && !(c.title_en || c.source_lang === 'en')) return false;
    return true;
  }).length;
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

const rows = [];
for (const city of CITIES) {
  for (const lang of ['ru', 'en']) {
    const rel = lang === 'en' ? `en/${city}/this-week` : `${city}/this-week`;
    const file = join(DIST, ...rel.split('/'), 'index.html');
    if (!existsSync(file)) continue; // страницы нет — гейт недели не пустил
    const html = readFileSync(file, 'utf8');
    const blockStart = html.indexOf('<div id="seo-week-block">');
    const blockEnd = html.indexOf('</div>', blockStart);
    const blockHtml = blockStart >= 0 ? html.slice(blockStart, blockEnd) : '';
    const desc = unescape((/<meta name="description" content="([^"]*)"/i.exec(html) ?? [])[1] ?? '');
    const li = [...blockHtml.matchAll(/<li>/g)].length;
    const itemList = /"@type":"ItemList"[\s\S]*?"numberOfItems":(\d+)/.exec(html.replace(/\s+/g, ''));
    const numberOfItems = itemList ? Number(itemList[1]) : -1;
    const links = lang === 'en'
      ? [...blockHtml.matchAll(/href="\/en\/event\//g)].length
      : [...blockHtml.matchAll(/href="\/event\//g)].length; // RU-ссылки на события (EN-страница их тоже не содержит)
    const introP = /<h1[^>]*>[\s\S]*?<\/h1>\s*<p>([\s\S]*?)<\/p>/.exec(blockHtml)?.[1] ?? '';
    const intro = unescape(introP);
    const more = /<p class="seo-week-more">([\s\S]*?)<\/p>/.exec(blockHtml);
    const moreText = more ? unescape(more[1].replace(/<[^>]+>/g, '')) : '';
    const moreHref = more ? (/href="([^"]+)"/.exec(more[1]) ?? [])[1] : '';
    const faq = [...blockHtml.matchAll(/<details>[\s\S]*?<\/details>/g)].map((m) => unescape(m[0].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' '));

    const truncIntro = lang === 'en'
      ? /Showing the (\d+) nearest of (\d+) events this week/.exec(intro)
      : /Показаны (\d+) ближайших из (\d+) событий недели/.exec(intro);
    const leadCount = lang === 'en'
      ? /^(\d+) events (are|is)/.exec(intro)
      : /^(\d+) (?:событие|события|событий) (?:проходит|проходят)/.exec(intro);
    const descCount = lang === 'en' ? /^(\d+) events? /.exec(desc) : /^(\d+) (?:событие|события|событий) /.exec(desc);
    const descNum = descCount ? Number(descCount[1]) : -1;

    const isTrunc = Boolean(truncIntro);
    const exp = expectedTotal(city, lang);
    if (exp != null) {
      if (exp > LIMIT) {
        t(`${city}/${lang}: при total>50 страница усечена и говорит «из N»`, isTrunc, `ожидали total ${exp}`);
        if (isTrunc) t(`${city}/${lang}: N == полному числу окна`, Number(truncIntro[2]) === exp, `${truncIntro[2]} vs ${exp}`);
      } else {
        t(`${city}/${lang}: при total<=50 усечения нет`, !isTrunc, `ожидали total ${exp}`);
        t(`${city}/${lang}: N == полному числу окна`, li === exp, `${li} vs ${exp}`);
      }
    }
    if (isTrunc) {
      const [, shown, total] = truncIntro.map(Number);
      t(`${city}/${lang}: показаны 50`, shown === LIMIT, String(shown));
      t(`${city}/${lang}: total > 50`, total > LIMIT, String(total));
      t(`${city}/${lang}: total в description == total в intro`, descNum === total, `${descNum} vs ${total}`);
      t(`${city}/${lang}: «Остальные K из N» есть`, Boolean(more), 'нет блока seo-week-more');
      const m = lang === 'en'
        ? /The remaining (\d+) of (\d+) events/.exec(moreText)
        : /Остальные (\d+) из (\d+) событий/.exec(moreText);
      t(`${city}/${lang}: K == N - 50`, Boolean(m) && Number(m[1]) === total - LIMIT, moreText.slice(0, 80));
      t(`${city}/${lang}: N в «Остальные» == N intro`, Boolean(m) && Number(m[2]) === total, moreText.slice(0, 80));
      t(`${city}/${lang}: ссылка «Остальные» — хаб языка`, moreHref === `${lang === 'en' ? '/en' : ''}/${city}/`, String(moreHref));
      t(`${city}/${lang}: FAQ называет «из N»`, faq.some((f) => f.includes(`of ${total}`) || f.includes(`из ${total}`)), '');
    } else {
      const n = leadCount ? Number(leadCount[1]) : -1;
      t(`${city}/${lang}: без усечения intro по шаблону «N событий…»`, n > 0, intro.slice(0, 80));
      t(`${city}/${lang}: без усечения нет «из N»`, !/ближайших из|nearest of/.test(intro), intro.slice(0, 80));
      t(`${city}/${lang}: без усечения нет «Остальные»`, !more, moreText.slice(0, 60));
      t(`${city}/${lang}: без усечения N == list.length`, n === li, `${n} vs ${li}`);
      t(`${city}/${lang}: без усечения N в description == N intro`, descNum === n, `${descNum} vs ${n}`);
    }
    t(`${city}/${lang}: ItemList.numberOfItems == числу <li>`, numberOfItems === li, `${numberOfItems} vs ${li}`);
    t(`${city}/${lang}: ссылок на события == числу <li>`, links === li, `${links} vs ${li}`);
    t(`${city}/${lang}: <li> не больше лимита 50`, li <= LIMIT, String(li));

    rows.push(`${city}/${lang}: ${isTrunc ? `50 из ${truncIntro[2]}` : `${li}`} (li=${li}, links=${links}, n=${numberOfItems})`);
  }
}

console.log('\n' + rows.join('\n'));
console.log(`\nИТОГ: ok ${ok}, fail ${bad}`);
process.exit(bad ? 1 : 0);
