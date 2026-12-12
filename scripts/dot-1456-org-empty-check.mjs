// Юнит 1456: страница профиля организатора БЕЗ событий не индексируется и не
// попадает в sitemap (класс 1454: посадочная с self-canonical и 0 ссылок на
// события = сирота в карте). Проверяется решение orgProfileHasEvents и то, что
// сборка его реально применяет (статлинт по seo-prerender.mjs).
// Запуск: SEO_NO_RUN=1 node scripts/dot-1456-org-empty-check.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, 'seo-prerender.mjs');
const src = readFileSync(FILE, 'utf8');

let ok = 0;
const fails = [];
function check(name, cond) {
  if (cond) {
    ok += 1;
    console.log(`OK   ${name}`);
  } else {
    fails.push(name);
    console.log(`FAIL ${name}`);
  }
}

const { orgProfileHasEvents } = await import('./seo-prerender.mjs?no-run=1');

// 1. Сама функция: пустой профиль (как 44ceb00e: display_name + bio, 0 событий)
check('пустой профиль не индексируется', orgProfileHasEvents({ active: [], past: [] }) === false);
check('профиль только с активным событием индексируется', orgProfileHasEvents({ active: [{}, {}], past: [] }) === true);
check('профиль только с прошедшим событием индексируется', orgProfileHasEvents({ active: [], past: [{}] }) === true);
check('CONTROL: отсутствие items не индексируется', orgProfileHasEvents(undefined) === false);
check('CONTROL: мусор вместо массивов не падает и не индексирует', orgProfileHasEvents({ active: null, past: undefined }) === false);

// 2. Сборка применяет решение к ОБЕИМ локалям профиля
check('RU-страница профиля получает noindex при пустом профиле', /bodySeo: orgBlockHtml\('ru'\),\s*\n\s*noindex: !orgIndexable,/.test(src));
check('EN-страница профиля получает noindex при пустом профиле', /bodySeo: orgBlockHtml\('en'\),\s*\n\s*noindex: !orgIndexable,/.test(src));
check('RU-URL попадает в sitemap только при событиях', /if \(orgIndexable\) \{\s*\n\s*locs\.push\(url\);/.test(src));
check('EN-URL попадает в sitemap только при событиях', /if \(orgIndexable\) locs\.push\(enUrl\);/.test(src));
check('решение вынесено в функцию (нет инлайнового счётчика)', /const orgIndexable = orgProfileHasEvents\(items\);/.test(src));
// 3. Ссылка «Организатор» на страницах событий по-прежнему включается
//    условием публикации, а не индексируемости — иначе пропадут ссылки на
//    профили с событиями (условия не должны слипнуться).
check(
  'ссылка «Организатор» включается orgProfilePublished (не orgIndexable)',
  /if \(ownerId && orgProfilePublished\(ownerId\)\)/.test(src),
);
check('CONTROL: noindex не выставлен всем профилям подряд', !/noindex: true,/.test(src));

console.log(`\nИТОГ: ${ok} ok / ${fails.length} fail`);
process.exit(fails.length ? 1 : 0);
