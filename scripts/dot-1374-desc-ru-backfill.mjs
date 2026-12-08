// dot-1374: заполнить description_ru у живых карточек, где есть ТОЛЬКО английское описание.
// Данные перевода: dots/events/desc-ru-map.json (DeepSeek, 7/7).
// Режимы: DRY (по умолчанию) | APPLY=1 | SNAPSHOT=<путь|url> | CONTROL=1
// Гейты: карточка живая (active и не прошедшая), description_ru пуст, description пуст,
//        в описании-источнике есть латиница, перевод не короче 40 символов и содержит кириллицу.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const MAP = process.env.MAP || path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'dots', 'events', 'desc-ru-map.json');
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const TODAY = new Date().toISOString().slice(0, 10);

const map = JSON.parse(fs.readFileSync(MAP, 'utf8'));

function envVal(keys) {
  if (process.env[keys[0]]) return process.env[keys[0]];
  for (const k of keys) if (process.env[k]) return process.env[k];
  return null;
}
const URL_ = envVal(['SUPABASE_URL', 'VITE_SUPABASE_URL']);
const KEY = envVal(['SUPABASE_SERVICE_ROLE']);

function liveRow(r) {
  if (r.recurrence && Object.keys(r.recurrence || {}).length) return true;
  return (r.end_date || r.start_date || '') >= TODAY;
}
const CYR = /[А-Яа-яЁё]/;
const LAT = /[A-Za-z]/;

async function dbGet(id) {
  const u = `${URL_}/rest/v1/events?id=eq.${id}&select=id,title,status,start_date,end_date,recurrence,description,description_ru,description_en`;
  const r = await fetch(u, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Accept-Encoding': 'identity' } });
  if (r.status === 402) throw new Error('402');
  if (!r.ok) throw new Error(`GET ${r.status}`);
  const rows = await r.json();
  return rows[0] || null;
}

async function dbPatch(id, text) {
  const r = await fetch(`${URL_}/rest/v1/events?id=eq.${id}&status=eq.active`, {
    method: 'PATCH',
    headers: {
      apikey: KEY, Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json', Prefer: 'return=representation',
    },
    body: JSON.stringify({ description_ru: text }),
  });
  if (!r.ok) throw new Error(`PATCH ${r.status} ${(await r.text()).slice(0, 120)}`);
  const rows = await r.json();
  return rows[0] || null;
}

async function snapshotRows() {
  const src = process.env.SNAPSHOT || 'https://mypins.site/data/events-full.json';
  let js;
  if (/^https?:/.test(src)) {
    const r = await fetch(src);
    js = await r.json();
  } else js = JSON.parse(fs.readFileSync(src, 'utf8'));
  return js.cards || js.events || [];
}

function gate(row, text) {
  if (!row) return 'нет в снимке';
  if (row.status && row.status !== 'active') return `статус ${row.status}`;
  if (!liveRow(row)) return 'прошедшая';
  if ((row.description_ru || '').trim()) return 'description_ru уже заполнен';
  if ((row.description || '').trim()) return 'базовое description заполнено (RU есть)';
  if (!LAT.test(row.description_en || '')) return 'источник не на латинице';
  if ((text || '').trim().length < 40) return 'перевод короткий';
  if (!CYR.test(text)) return 'перевод без кириллицы';
  return null;
}

let plan = [], skipped = [];
const mapEntries = Object.entries(map);
if (CONTROL) {
  mapEntries.push(['00000000-0000-4000-8000-000000000000', { ru: 'контроль без карточки' }]);
}

let rows;
try {
  if (!APPLY) throw new Error('dry-snapshot');
  rows = [];
  for (const [id] of mapEntries) rows.push(await dbGet(id));
} catch (e) {
  rows = await snapshotRows();
  rows = mapEntries.map(([id]) => rows.find((r) => r.id === id) || null);
}

for (let i = 0; i < mapEntries.length; i++) {
  const [id, ent] = mapEntries[i];
  const row = rows[i];
  const reason = gate(row, ent.ru);
  if (reason) { skipped.push([id.slice(0, 8), reason]); continue; }
  plan.push([id, ent]);
}
console.log(`режим: ${APPLY ? 'APPLY' : 'DRY'} | карт: ${mapEntries.length} | к правке: ${plan.length} | пропусков: ${skipped.length}`);
for (const s of skipped) console.log('  skip', s[0], s[1]);

let ok = 0, fail = 0;
if (APPLY && !CONTROL) {
  for (const [id, ent] of plan) {
    try {
      const back = await dbPatch(id, ent.ru);
      if (back && (back.description_ru || '').length > 40) { ok++; console.log('  ok', id.slice(0, 8), back.description_ru.length); }
      else { fail++; console.log('  НЕ ПРИНЯТО', id.slice(0, 8)); }
    } catch (e) { fail++; console.log('  ошибка', id.slice(0, 8), String(e).slice(0, 120)); }
  }
  console.log(`ИТОГ: правок ${ok}, ошибок ${fail}`);
}
