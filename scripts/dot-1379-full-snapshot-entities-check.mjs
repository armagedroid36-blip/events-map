/**
 * Проверка корня 1379: полный снимок (events-full.json) обязан снимать
 * HTML-сущности источников так же, как lite-снимок.
 *
 * История: lite чистился в main() (decodeEventEntitiesAll), а buildFullSnapshot
 * собирается своим путём — и на проде 08.12.2026 в events-full лежали
 * `Lady&#8217;s Mile Beach` (89d6e890, address) и `&amp;` в title_en (001191c4).
 * Пререндер страницы события берёт текст ИЗ ЭТОГО файла, поэтому сущности
 * печатались на странице.
 *
 * Проверки:
 *  1) код: в build-events-snapshot.mjs вызов decodeEventEntitiesAll(rawCards)
 *     стоит ДО fs.writeFileSync(FULL_FILE …) — статический линт;
 *  2) функция: decodeEventEntitiesAll на реальной строке карточки снимает
 *     `&#8217;` и `&amp;` (эталон прод-снимка 05:49Z);
 *  3) CONTROL: копия файла без правки → линт обязан провалиться, иначе тест слепой.
 *
 * Запуск: node scripts/dot-1379-full-snapshot-entities-check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { decodeEventEntitiesAll } from './html-entities.mjs';

const SRC = path.join(import.meta.dirname, 'build-events-snapshot.mjs');
const PAT = /&(amp|nbsp|quot|lt|gt|rsquo|laquo|raquo|hellip|mdash|ndash);|&#\d{2,5};/i;

function lintFullSnapshotWired(text) {
  const call = text.indexOf('decodeEventEntitiesAll(rawCards)');
  const write = text.indexOf('fs.writeFileSync(FULL_FILE');
  return call !== -1 && write !== -1 && call < write;
}

let ok = 0;
let fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok += 1; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

const src = fs.readFileSync(SRC, 'utf8');
console.log('1) код сборки полного снимка');
t('decodeEventEntitiesAll(rawCards) стоит до записи FULL_FILE', lintFullSnapshotWired(src));

console.log('2) функция декодирования на реальных строках');
const rows = [
  { id: '89d6e890', address: 'Lady&#8217;s Mile Beach, Limassol' },
  { id: '001191c4', title_en: 'Rock &amp; Roll Night', description: 'Fish &amp; chips' },
  { id: 'keep01', address: 'Jl. Raya Ubud No. 8, Ubud' },
];
const dec = decodeEventEntitiesAll(rows);
t('апостроф-числовая снята', dec[0].address === 'Lady\u2019s Mile Beach, Limassol', dec[0].address);
t('&amp; снят в названии и описании', dec[1].title_en === 'Rock & Roll Night' && dec[1].description === 'Fish & chips', dec[1].title_en);
t('строка без сущностей не тронута', dec[2].address === rows[2].address);
t('после декодирования сущностей нет', dec.every((r) => !PAT.test(r.address || '') && !PAT.test(r.title_en || '') && !PAT.test(r.description || '')));

console.log('3) CONTROL — тест не слепой');
const broken = src.replace('const cards = decodeEventEntitiesAll(rawCards);', 'const cards = rawCards;');
t('линт ловит сборку без декодирования', !lintFullSnapshotWired(broken));
t('функция на подставной сущности работает', decodeEventEntitiesAll([{ address: 'x&#38;y' }])[0].address === 'x&y');

console.log(`ИТОГ: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
