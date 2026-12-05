#!/usr/bin/env node
// Очередь после 402: свести категории трёх карточек одной программы мэрии Лимассола.
// Канон — festival (это программа рождественских мероприятий, не один спектакль).
// DRY по умолчанию; APPLY=1 — запись. Требует живую базу (при 402 упадёт на чтении с явной причиной).
import fs from 'node:fs';

const env = Object.fromEntries(
  fs.readFileSync('.env', 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE || env.VITE_SUPABASE_SERVICE_ROLE;
if (!URL || !KEY) { console.error('нет SUPABASE_URL/SERVICE_ROLE в .env'); process.exit(2); }
const APPLY = process.env.APPLY === '1';
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

const TARGETS = [
  { id: '1f8dcacb', cat: 'festival' },
  { id: 'a91e8f7c', cat: 'festival' },
  { id: '3ababfa0', cat: 'festival' },
];

const rows = await (await fetch(`${URL}/rest/v1/events?slug_ru=eq.programma-rozhdestvenskikh-meropriyatiy-munitsipaliteta-limassola&select=id,status,category_id,slug_ru,title`, { headers: H })).json();
if (!Array.isArray(rows)) { console.error('чтение не удалось:', JSON.stringify(rows).slice(0, 300)); process.exit(3); }
console.log(`найдено по слагу: ${rows.length}`);
const byPrefix = new Map(rows.map((r) => [String(r.id).slice(0, 8), r]));
let plan = 0;
for (const t of TARGETS) {
  const r = byPrefix.get(t.id);
  if (!r) { console.log(`SKIP ${t.id}: нет строки`); continue; }
  if (r.status !== 'active') { console.log(`SKIP ${t.id}: status=${r.status}`); continue; }
  if (r.category_id === t.cat) { console.log(`уже ${t.cat}: ${t.id}`); continue; }
  console.log(`ПЛАН ${t.id}: ${r.category_id} -> ${t.cat}`);
  plan += 1;
  if (APPLY) {
    const res = await fetch(`${URL}/rest/v1/events?id=eq.${r.id}&status=eq.active`, {
      method: 'PATCH', headers: { ...H, Prefer: 'return=representation' },
      body: JSON.stringify({ category_id: t.cat }),
    });
    const out = await res.json();
    console.log(`  PATCH ${res.status}: ${JSON.stringify(out?.[0]?.category_id ?? out).slice(0, 120)}`);
  }
}
console.log(`ИТОГ: к правке ${plan}, режим ${APPLY ? 'APPLY' : 'DRY'}`);
