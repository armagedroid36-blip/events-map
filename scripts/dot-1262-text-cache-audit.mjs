#!/usr/bin/env node
// Сенсор качества durable-кэша текстов events (scripts/data/event-texts.json.gz).
// 0 запросов к базе и сети: читает локальный кэш.
// Зачем: при 402 витрина берёт описания/фото из этого кэша, и meta.with_description
// показывает «1411 из 1430», хотя часть записей — не текст события, а сгенерированная
// заглушка «Место проведения: X. Адрес: Y. Начало: Z».
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const FILE = process.argv[2] || path.join(process.cwd(), 'scripts/data/event-texts.json.gz');
const CONTROL = process.env.CONTROL === '1';

const STUB_RE = /^(Место проведения|Venue)\s*:/i;
const SHORT = 120;

function load(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return JSON.parse(text);
}

function audit(data) {
  const ids = Object.keys(data || {});
  let empty = 0, stub = 0, short = 0, real = 0, noWebsite = 0, noPhotoPlan = 0;
  const lens = [];
  const seen = new Map();
  for (const id of ids) {
    const v = data[id] || {};
    const ru = (v.d_ru || '').trim();
    const en = (v.d_en || '').trim();
    const t = ru || en;
    if (!v.w) noWebsite++;
    if (!(v.d_ru || v.d_en)) { empty++; continue; }
    lens.push(t.length);
    if (STUB_RE.test(t) && t.length < 200) stub++;
    else if (t.length < SHORT) short++;
    else real++;
    seen.set(t.slice(0, 80).toLowerCase(), (seen.get(t.slice(0, 80).toLowerCase()) || 0) + 1);
  }
  lens.sort((a, b) => a - b);
  const q = (p) => (lens.length ? lens[Math.floor(lens.length * p)] : 0);
  const dupKeys = [...seen.values()].filter((c) => c > 1);
  return {
    entries: ids.length, empty, stub, short, real, noWebsite,
    median: q(0.5), p25: q(0.25), p75: q(0.75), max: lens[lens.length - 1] || 0,
    dupeKeys: dupKeys.length, dupeCards: dupKeys.reduce((a, c) => a + c, 0),
  };
}

const data = load(FILE);
if (!data) {
  console.log(`СБОЙ ЗАМЕРА: файла кэша нет (${FILE})`);
  process.exit(3);
}

let stats = audit(data);
console.log(`кэш: ${FILE}`);
console.log(`записей ${stats.entries}: пусто ${stats.empty}, заглушка «Место проведения/Venue» ${stats.stub}, короткое <${SHORT} ${stats.short}, реальный текст ${stats.real}`);
console.log(`длина: p25 ${stats.p25}, медиана ${stats.median}, p75 ${stats.p75}, max ${stats.max}`);
console.log(`без website ${stats.noWebsite}; повторяющихся по первым 80 симв. ключей ${stats.dupeKeys} (карточек ${stats.dupeCards})`);

if (CONTROL) {
  const fake = JSON.parse(JSON.stringify(data));
  fake['ctl-stub'] = { d_ru: 'Место проведения: Test Venue. Адрес: Test. Начало: 12:00', d_en: '', w: 'x' };
  fake['ctl-empty'] = { d_ru: '', d_en: '', w: '' };
  fake['ctl-real'] = { d_ru: 'Настоящий текст события. '.repeat(20), d_en: '', w: 'y' };
  const c = audit(fake);
  const dStub = c.stub - stats.stub, dEmpty = c.empty - stats.empty, dReal = c.real - stats.real;
  const ok = dStub === 1 && dEmpty === 1 && dReal === 1;
  console.log(`КОНТРОЛЬ: Δstub ${dStub}, Δempty ${dEmpty}, Δreal ${dReal} -> ${ok ? 'PASS' : 'FAIL'}`);
  if (!ok) process.exit(4);
}

const shareStub = stats.entries ? Math.round((stats.stub / stats.entries) * 1000) / 10 : 0;
process.exit(stats.stub > 0 || stats.empty > 0 ? 2 : 0);
