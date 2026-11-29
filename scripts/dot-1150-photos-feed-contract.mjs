#!/usr/bin/env node
// dot-1150: контракт миграции 20261129b (photos+website) от SQL до витрины.
// 0 запросов к базе: читает файлы миграции, снимок витрины, архив и исходники.
// Гейты считаются, а не описываются. exit 1 при любом провале.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const NEW = 'supabase/migrations/20261129b_list_active_event_cards_photos.sql';
const OLD = 'supabase/migrations/20261109_list_active_event_cards_description.sql';

let pass = 0, fail = 0;
const gates = [];
function gate(name, ok, detail = '') {
  gates.push({ name, ok, detail });
  ok ? pass++ : fail++;
}

// --- разбор returns table(...) и select-списка ---
function parseSql(sql) {
  const rt = sql.match(/returns table\s*\(([\s\S]*?)\)\s*language/i);
  const sel = sql.match(/\bas \$function\$\s*select([\s\S]*?)\bfrom public\.events/i);
  if (!rt || !sel) return null;
  const cols = rt[1].split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => s.split(/\s+/)[0].toLowerCase());
  const body = sel[1];
  // верхний уровень select: режем по запятым вне скобок
  const exprs = []; let depth = 0, cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { exprs.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) exprs.push(cur.trim());
  return { cols, exprs };
}

const sqlNew = read(NEW);
const pNew = parseSql(sqlNew);
const pOld = parseSql(read(OLD));
gate('A1 миграция разбирается (returns table + select)', !!pNew && !!pOld,
  pNew ? `новых колонок ${pNew.cols.length}, выражений ${pNew.exprs.length}` : 'парсинг не удался');

if (pNew) {
  gate('A2 OUT-колонок == выражений select', pNew.cols.length === pNew.exprs.length,
    `${pNew.cols.length} vs ${pNew.exprs.length}`);
  gate('A3 photos в OUT-колонках ровно один раз', pNew.cols.filter((c) => c === 'photos').length === 1);
  gate('A4 website в OUT-колонках ровно один раз', pNew.cols.filter((c) => c === 'website').length === 1);
  const ph = pNew.exprs[pNew.cols.indexOf('photos')] || '';
  gate('A5 photos = первый элемент массива (e.photos[1:1])', /e\.photos\[1:1\]/.test(ph), ph.slice(0, 80));
  gate('A6 photos: null и при NULL, и при пустом массиве', /is null then null/.test(ph) && /array_length/.test(ph));
  const w = pNew.exprs[pNew.cols.indexOf('website')] || '';
  gate('A7 website: пустая строка → null', /nullif\(btrim\(coalesce\(e\.website/.test(w), w.slice(0, 80));
  // ничего не потеряно относительно прошлой прод-версии
  const lost = pOld.cols.filter((c) => !pNew.cols.includes(c)).sort();
  const added = pNew.cols.filter((c) => !pOld.cols.includes(c)).sort();
  gate('A8 от 20261109 не потеряно НИ одной колонки', lost.length === 0, `потеряно: ${lost.join(',') || 'нет'}`);
  gate('A9 добавлены ровно website+photos', added.join(',') === 'photos,website' || added.join(',') === 'website,photos',
    `добавлено: ${added.join(',')}`);
  gate('A10 DROP перед CREATE (OUT-колонки меняются)', /^drop function if exists public\.list_active_event_cards/m.test(sqlNew.trim()));
  gate('A11 фильтр статуса и повторов сохранён', /status = 'active'/.test(sqlNew) && /recurrence is not null/.test(sqlNew));
  gate('A12 файл самодостаточен (website включён)', /website text,/.test(sqlNew));
}

// --- контракт до витрины ---
const snap = read('scripts/build-events-snapshot.mjs');
gate('B1 снимок перечисляет photos в колонках', /'photos'/.test(snap));
gate('B2 снимок режет photos до обложки', /photos\]\s*=\s*o\.photos\.slice\(0,\s*1\)|photos.*slice\(0, ?1\)/.test(snap));
const pre = read('scripts/seo-prerender.mjs');
gate('B3 пререндер берёт обложку из ev.photos[0]', /ev\.photos\[0\]/.test(pre));
gate('B4 путь из bucket превращается в публичный URL', /storage\/v1\/object\/public\/photos/.test(pre));
const api = read('src/lib/api.ts');
const maps = (api.match(/photos:\s*(data|src)\.photos\s*\?\?\s*\[\]/g) || []).length;
gate('B5 SPA читает photos в обоих путях (RPC и снимок)', maps >= 2, `маппингов ${maps}`);

// --- ожидаемая доля фото в фиде после миграции ---
let expected = '';
try {
  const live = JSON.parse(read('public/data/events.json'));
  const archive = JSON.parse(read('public/data/archive.json'));
  const cards = live.cards || [];
  const byId = new Map((archive.events || archive.cards || []).map((e) => [e.id, e]));
  let overlap = 0, withPhoto = 0;
  for (const c of cards) {
    const a = byId.get(c.id);
    if (!a) continue;
    overlap++;
    if (Array.isArray(a.photos) && a.photos.length) withPhoto++;
  }
  expected = `активных ${cards.length}, из них в архиве ${overlap}, с фото ${withPhoto}`;
  gate('C1 снимок живой и без photos (ожидание 1149 подтверждено)', cards.length > 0 && !('photos' in (cards[0] || {})),
    `карточек ${cards.length}`);
} catch (e) {
  gate('C1 снимок читается', false, String(e.message).slice(0, 60));
}

console.log(gates.map((g) => `${g.ok ? 'OK  ' : 'FAIL'} ${g.name}${g.detail ? ' — ' + g.detail : ''}`).join('\n'));
if (expected) console.log('ПРОГНОЗ: ' + expected);
console.log(`ИТОГО: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
