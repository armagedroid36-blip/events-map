#!/usr/bin/env node
// Запуск 1562 (15.12.2026): одна NYE-вечеринка Desa Potato Head (31.12.2026 16:00 → 01.01 02:00)
// держится на карте ДВУМЯ карточками:
//   канон de27138f «Новый год с The Avalanches и Danilo Plessow» 31.12 16:00 (совпадает с описанием
//     записи ленты 11240: «Время: 16:00–02:00 (1 января)»);
//   копия d38c9595 «Новогодняя ночь в Desa Potato Head» 30.12 18:00 — дата на день раньше, хотя
//     описание ТОЙ ЖЕ записи ленты (11153) говорит «📅 31 декабря 2026 года — 1 января 2027 года 🕓 16:00–02:00».
// Обе записи ленты (11153, 11240) и третья 11310 «Новый Год 2026 в Potato Head Beach Club» —
// один лайнап: The Avalanches, Danilo Plessow, Dita, Dea, Kiwed, Gero, Klymax; точка у обеих
// карточек в 27 м (Jl. Petitenget No.51B). Канон остаётся, копия → archived + reject/duplicate.
// Использование: node --env-file=.env scripts/dot-1562-nye-twin-fix.mjs        (DRY по снапшоту)
//                APPLY=1 node --env-file=.env scripts/dot-1562-nye-twin-fix.mjs (PATCH в базу)
import fs from 'node:fs';

const APPLY = process.env.APPLY === '1';
const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;

export const TARGET = {
  copyPrefix: 'd38c9595',
  canonPrefix: 'de27138f',
  copyTitle: 'Новогодняя ночь в Desa Potato Head',
  canonTitle: 'Новый год с The Avalanches и Danilo Plessow',
  copyDate: '2026-12-30',
  canonDate: '2026-12-31',
  lat: -8.6792173, lng: 115.1500396,
  note: 'описание записи ленты Балифорума 11153: «📅 31 декабря 2026 года — 1 января 2027 года 🕓 16:00–02:00»; ' +
    'запись 11240 (канон): «Время: 16:00–02:00 (1 января)»; лайнап у обеих один — The Avalanches, Danilo Plessow, Dita, Dea, Kiwed, Gero, Klymax',
};

const near = (a, b, t = 0.0015) => Math.abs(a - b) <= t;

export function checkTargets(cards) {
  const copy = cards.find((c) => String(c.id || '').startsWith(TARGET.copyPrefix));
  const canon = cards.find((c) => String(c.id || '').startsWith(TARGET.canonPrefix));
  const problems = [];
  if (!copy) problems.push('копия не найдена');
  if (!canon) problems.push('канон не найден');
  if (copy) {
    if (copy.title !== TARGET.copyTitle) problems.push(`title копии: ${copy.title}`);
    if (copy.start_date !== TARGET.copyDate) problems.push(`дата копии: ${copy.start_date}`);
    if (copy.lat == null || copy.lng == null || !near(copy.lat, TARGET.lat) || !near(copy.lng, TARGET.lng)) problems.push('пин копии не совпал');
  }
  if (canon) {
    if (canon.title !== TARGET.canonTitle) problems.push(`title канона: ${canon.title}`);
    if (canon.start_date !== TARGET.canonDate) problems.push(`дата канона: ${canon.start_date}`);
  }
  return { copy, canon, problems };
}

async function main() {
  // DRY: по прод-снапшоту (под 402 база недоступна). APPLY: читаем живые строки из REST.
  let cards = null;
  if (!APPLY) {
    const snap = process.env.SNAP || 'public/data/events-full.json';
    const j = JSON.parse(fs.readFileSync(snap, 'utf8'));
    cards = j.cards || j.events || j;
  } else {
    if (!URL_ || !KEY) { console.error('нет SUPABASE_URL/SUPABASE_SERVICE_ROLE в окружении'); process.exit(2); }
    const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
    const r = await fetch(`${URL_}/rest/v1/events?id=eq.${(await liveId('d38c9595', H))}&select=id,title,start_date,lat,lng,status,city`, { headers: H });
    const row = await r.json();
    const idc = await liveId('de27138f', H);
    const r2 = await fetch(`${URL_}/rest/v1/events?id=eq.${idc}&select=id,title,start_date,lat,lng,status,city`, { headers: H });
    cards = [...(Array.isArray(row) ? row : []), ...(Array.isArray(await r2.json()) ? await r2.json() : [])];
  }
  const { copy, canon, problems } = checkTargets(cards);
  console.log(`DRY=${!APPLY} план: копия ${copy ? copy.id + ' «' + copy.title + '» ' + copy.start_date : 'MISS'}; канон ${canon ? canon.id + ' «' + canon.title + '» ' + canon.start_date : 'MISS'}`);
  if (problems.length) { console.log('ГЕЙТЫ НЕ ПРОШЛИ:', problems.join('; ')); process.exit(1); }
  if (!APPLY) { console.log('DRY: будет archived + auto_review reject/duplicate к канону', canon.id); return; }
  const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  const body = { status: 'archived', auto_review: { engine: 'dot-manual', verdict: 'reject', reason: 'duplicate', note: TARGET.note, canon: canon.id, at: new Date().toISOString() } };
  const res = await fetch(`${URL_}/rest/v1/events?id=eq.${copy.id}&status=eq.active`, { method: 'PATCH', headers: H, body: JSON.stringify(body) });
  const out = await res.json();
  console.log('PATCH', res.status, Array.isArray(out) && out[0] ? `→ ${out[0].id.slice(0, 8)} status=${out[0].status}` : JSON.stringify(out).slice(0, 200));
}

async function liveId(prefix, H) {
  const r = await fetch(`${URL_}/rest/v1/events?status=eq.active&select=id&limit=1000`, { headers: H });
  const rows = await r.json();
  const hit = Array.isArray(rows) ? rows.find((x) => String(x.id).startsWith(prefix)) : null;
  return hit ? hit.id : '';
}

main().catch((e) => { console.error(e.message); process.exit(1); });
