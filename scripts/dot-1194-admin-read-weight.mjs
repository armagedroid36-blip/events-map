#!/usr/bin/env node
// dot-1194 — вес ОДНОГО чтения админки (RPC list_all_events) против серверной пагинации.
// 0 запросов к базе: читает локальные снимки public/data/archive.json (полная форма строки,
// 45 колонок, status=archived) и public/data/events.json (активные карточки, узкая форма).
//
// Мотив: 1193 показал, что cron-пайплайн даёт максимум ~0.74 ГБ/мес из 5 ГБ квоты,
// значит квоту жжёт НЕ сбор, а ручные чтения полными строками. Главный такой читатель —
// listAllEvents() (src/lib/api.ts:635 -> rpc list_all_events): он тянет ВСЕ события ВСЕХ
// статусов, а экран показывает 20 строк (PAGE_SIZE=20, src/pages/admin/EventsTab.tsx:15).
//
// Запуск: node scripts/dot-1194-admin-read-weight.mjs [--ctl]
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const ROOT = path.resolve(process.cwd());
const ARCH = path.join(ROOT, 'public/data/archive.json');
const ACTIVE = path.join(ROOT, 'public/data/events.json');
const CTL = process.argv.includes('--ctl');

const readRows = (file, pick) => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = pick(raw);
  if (!Array.isArray(rows) || !rows.length) throw new Error(`${file}: строк не найдено`);
  return rows;
};

const archived = readRows(ARCH, (r) => r.events || r.rows || r.data);
const active = readRows(ACTIVE, (r) => r.cards || r.events || r.data);

const bytes = (rows) => rows.reduce((s, r) => s + Buffer.byteLength(JSON.stringify(r), 'utf8'), 0);
const avg = (rows) => bytes(rows) / rows.length;

// Форма строки events при select * одинакова у всех статусов => оценку активных
// берём по средней полной строке архива (у активных не хватает description/photos-веса).
let perRow = avg(archived);
let perRowActive = perRow;

if (CTL) {
  // КОНТРОЛЬ: раздуваем описание первой строки в 10 раз — средний вес обязан вырасти.
  const probe = JSON.parse(JSON.stringify(archived.slice(0, 50)));
  // Описание раздуваем у ВСЕХ строк среза: у первой строки текст короткий, и рост
  // одной строки тонет в среднем (питфол: CTL дал ×1.02 при пороге 1.2).
  for (const r of probe) r.description = 'x'.repeat((r.description || '').length * 10 + 500);
  const before = avg(archived.slice(0, 50));
  const after = avg(probe);
  perRow = after;
  console.log(`КОНТРОЛЬ: avg(50 строк) ${Math.round(before)} -> ${Math.round(after)} б, рост ×${(after / before).toFixed(2)} (ожидаем >1.2)`);
  if (!(after > before * 1.2)) { console.log('КОНТРОЛЬ: FAIL — сенсор слеп'); process.exit(2); }
}

const totalRows = archived.length + active.length;
const rawAll = perRow * archived.length + perRowActive * active.length;

// Коэффициент сжатия меряем на срезе 400 строк (gzip level 6, как у Supabase/браузера).
const sample = archived.slice(0, 400);
const sampleBuf = Buffer.from(JSON.stringify(sample), 'utf8');
const ratio = sampleBuf.length / zlib.gzipSync(sampleBuf, { level: 6 }).length;

// Пагинированный вариант: 20 строк тех же полей, что реально рисует таблица.
const GRID_COLS = ['id', 'title', 'title_ru', 'title_en', 'city', 'country', 'start_date', 'end_date',
  'start_time', 'end_time', 'status', 'category_id', 'price', 'currency', 'source_type', 'owner_id', 'recurrence'];
const gridRows = archived.slice(0, 400).map((r) => {
  const o = {};
  for (const k of GRID_COLS) if (r[k] !== undefined) o[k] = r[k];
  return o;
});
const pageRaw = avg(gridRows) * 20;

const mb = (b) => (b / 1048576).toFixed(2);
console.log(`\n=== ВЕС ОДНОГО ЧТЕНИЯ АДМИНКИ (dot-1194) ===`);
console.log(`строк в снимке: archived ${archived.length} + active ${active.length} = ${totalRows}`);
console.log(`средняя ПОЛНАЯ строка (45 колонок): ${Math.round(perRow)} б; сжатие ${ratio.toFixed(2)}×`);
console.log(`list_all_events (вызов): ${mb(rawAll)} МБ распаковано ≈ ${mb(rawAll / ratio)} МБ трафика (gzip)`);
console.log(`серверная страница 20 строк × ${GRID_COLS.length} колонок: ${(pageRaw / 1024).toFixed(1)} КБ распаковано ≈ ${(pageRaw / ratio / 1024).toFixed(1)} КБ трафика`);
console.log(`экономия на открытие вкладки: ×${(rawAll / pageRaw).toFixed(0)}`);
console.log(`\nквота 5120 МБ. Полных чтений до квоты: ${Math.floor(5120 / (rawAll / ratio / 1048576))}`);
for (const n of [10, 30, 100]) console.log(`  ${n} открытий вкладки/мес => ${((rawAll / ratio / 1048576) * n).toFixed(0)} МБ (${(((rawAll / ratio) * n / 5368709120) * 100).toFixed(0)}% квоты)`);
console.log(`Тот же объём серверной пагинацией: ${((pageRaw / ratio / 1048576) * 100).toFixed(0)} МБ/мес при 100 открытиях`);
