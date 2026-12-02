// Гейт «insert-пейлоад сборщика»: класс дефектов, который уже дважды валил сбор
// (Мегатикс 16.11.2026: description=null -> NOT NULL violation на КАЖДОЙ карточке;
// theatre-llm отдаёт description=null, если на странице текста нет).
// G1: `description` в пейлоаде не может быть голым <obj>.description / null — нужен
//     fallback ('' или служебная строка из полей источника).
// G2: `category_id` от LLM не может идти сырым — нужен нормализатор
//     (pickCategory/extractCategory/normalizeCategory) или известный литерал;
//     у голого идентификатора проверяется его присваивание в этом же файле.
// G3: в каждом сборщике виден хотя бы один пейлоад вставки (иначе гейт слеп).
// 0 запросов к базе. CONTROL=1 портит копию в памяти — гейт обязан упасть.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const DIR = 'scripts';
const files = readdirSync(DIR).filter((f) => /^collect-.*\.mjs$/.test(f)).sort();
const KNOWN_CATS = new Set([
  'concert', 'sport', 'exhibition', 'food', 'conference', 'lecture', 'theatre',
  'cinema', 'festival', 'party', 'games', 'show', 'other', 'dance', 'workshop',
]);
const CAT_NORM = /(pickCategory|extractCategory|normalizeCategory|CATEGORY_IDS)\s*\(|CATEGORY_IDS\.has/;

const CONTROL = process.env.CONTROL === '1';
let pass = 0;
let fail = 0;
let insertSites = 0;
const problems = [];

/** Все присваивания переменной в файле (многострочные выражения — до 6 строк),
 *  чтобы проверить, откуда приходит значение: LLM-нормализатор или литерал. */
function assignmentOf(lines, name) {
  const re = new RegExp(`(?:const|let|var)\\s+${name}\\s*=(?!=)|^\\s*${name}\\s*=(?!=)`);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) out.push(lines.slice(i, i + 6).join(' '));
  }
  return out.join(' ');
}

for (const f of files) {
  let text = readFileSync(path.join(DIR, f), 'utf8');
  if (CONTROL && f === 'collect-theatres.mjs') {
    text = text.replace('description: ev.description || \'\',', 'description: ev.description,');
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const t = line.trim();
    if (/^description:\s*(null|[A-Za-z_$][\w$.[\]]*\.description)\s*,?$/.test(t)) {
      problems.push(`${f}:${i + 1} G1 голый description без fallback -> ${t}`);
      fail++;
    } else if (/^description:/.test(t)) {
      pass++;
    }
    if (/\bdb\.from\(['"]events['"]\)\.(insert|upsert)\(/.test(line)) insertSites++;
    const cat = t.match(/^category_id:\s*([A-Za-z_$][\w$.]*)\s*,?$/);
    if (cat) {
      const v = cat[1];
      const literal = /^['"]/.test(v) || KNOWN_CATS.has(v);
      const src = literal ? '' : assignmentOf(lines, v);
      if (literal || CAT_NORM.test(src) || KNOWN_CATS.has((src.match(/'([a-z_]+)'/g) || []).join('').replace(/'/g, ''))) {
        pass++;
      } else {
        problems.push(`${f}:${i + 1} G2 сырой category_id без нормализатора -> ${t} [= ${src.trim().slice(0, 60)}]`);
        fail++;
      }
    }
  });
}

// G3: гейт не должен быть слепым — пейлоады вставки действительно найдены.
const rowsLiteral = files.reduce((n, f) => {
  const t = readFileSync(path.join(DIR, f), 'utf8');
  return n + (t.match(/status:\s*['"]moderation['"]/g) || []).length;
}, 0);
if (rowsLiteral < files.length) {
  problems.push(`G3 слепота: пейлоадов со status=moderation ${rowsLiteral} на ${files.length} сборщиков`);
  fail++;
} else {
  pass++;
}

console.log(`Файлов: ${files.length}; строк-пейлоадов со status=moderation: ${rowsLiteral}; insert-сайтов: ${insertSites}`);
console.log(`Проверок: PASS ${pass}, FAIL ${fail}`);
for (const p of problems) console.log(`  FAIL ${p}`);
if (CONTROL) console.log(fail > 0 ? 'КОНТРОЛЬ: PASS (порча поймана)' : 'КОНТРОЛЬ: FAIL (гейт слепой)');
process.exit(fail === 0 && (!CONTROL || problems.length > 0) ? 0 : 1);
