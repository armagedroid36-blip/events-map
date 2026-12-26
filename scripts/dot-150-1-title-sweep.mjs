// Сплошной обход собранного dist: длины и дубли <title> (промпт 150 №1).
//
// Критерий приёмки: title > 70 знаков — 0 страниц (после того как диапазон
// недели на границе лет стал компактным, как в SPA), дублей title — 0.
// Дополнительно считает, сколько страниц какого типа длиннее 70, чтобы
// правка не «спрятала» другие длинные title.
//
// Запуск: node scripts/dot-150-1-title-sweep.mjs [--dist dist]

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { isAbsolute, join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const DIST = isAbsolute(arg('dist', 'dist')) ? arg('dist', 'dist') : join(ROOT, arg('dist', 'dist'));
if (!existsSync(DIST)) {
  console.log(`dist не найден: ${DIST}`);
  process.exit(2);
}

const unescape = (s) =>
  String(s).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name === 'index.html') files.push(p);
  }
};
walk(DIST);

const long = [];
const byTitle = new Map();
let ok = 0;
let aliases = 0;
for (const file of files) {
  const rel = relative(DIST, file).split(sep).join('/').replace(/\/index\.html$/, '');
  const html = readFileSync(file, 'utf8');
  const m = /<title>([\s\S]*?)<\/title>/i.exec(html);
  if (!m) continue;
  const title = unescape(m[1].trim());
  const kind = /\/(this-week|today)$/.test(rel)
    ? 'week/today'
    : /^en\/?$|^$/.test(rel)
      ? 'home'
      : /\/event\//.test(rel)
        ? 'event'
        : /\/(org|blog)\//.test(rel)
          ? 'org/blog'
          : 'other';
  if (title.length > 70) long.push({ rel: rel || '/', len: title.length, kind, title });
  // Алиасы (страницы с canonical на другой URL, напр. alt-слаги событий, и
  // soft-alias'ы событий на хаб) в дубли не считаем — их title наследуется
  // от целевой страницы, это норма проекта.
  const canon = unescape((/<link rel="canonical" href="([^"]*)"/i.exec(html) ?? [])[1] ?? '');
  const self = `https://mypins.site/${rel ? `${rel}/` : ''}`;
  const isAlias = Boolean(canon) && canon !== self;
  if (isAlias) {
    aliases += 1;
  } else {
    if (!byTitle.has(title)) byTitle.set(title, []);
    byTitle.get(title).push(rel || '/');
  }
  ok += 1;
}

const dupes = [...byTitle.entries()].filter(([, urls]) => urls.length > 1);

console.log(`страниц с <title>: ${ok} (алиасов с canonical на другой URL: ${aliases})`);
console.log(`title > 70: ${long.length}`);
for (const row of long.slice(0, 40)) console.log(`  [${row.len}] ${row.rel} — «${row.title}»`);
console.log(`дублей title: ${dupes.length}`);
for (const [title, urls] of dupes.slice(0, 15)) console.log(`  «${title.slice(0, 70)}» → ${urls.slice(0, 4).join(', ')}${urls.length > 4 ? ` …+${urls.length - 4}` : ''}`);

const bad = long.length + dupes.length;
console.log(`\nИТОГ: ${bad === 0 ? 'OK' : `провалов ${bad}`}`);
process.exit(bad ? 1 : 0);
