// dot-1342: пин карточки «Bali 1928: Live Score Cinema» (Megatix), стоящей на ЦЕНТРЕ Семиньяка,
// тогда как адрес называет площадку Desa Potato Head (Petitenget). city и address НЕ трогаются
// (входят в ключ дедупа). Корень закрыт словарём: MEGATIX_VENUE_PINS["desa potato head bali …"].
// DRY по умолчанию; APPLY=1 пишет lat/lng; SNAPSHOT=<events-full.json>; CONTROL=1.
import fs from 'node:fs';
import { selectAll } from './db-rows.mjs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAP = process.env.SNAPSHOT || '';
const SEMINYAK = [-8.6911, 115.1605]; // центр района из scripts/bali-districts.mjs

// Арбитр: Nominatim «Desa Potato Head, 51B, Jalan Petitenget, Kerobokan Kelod, North Kuta»
// -> -8.6789206,115.1498690; «Potato Head Beach Club, No. 51B, Jalan Petitenget» -> -8.6794068,115.1499595.
// Берём точку Potato Head Beach Club — там же прецедент 1178 (карточка edf2d277, тот же адрес).
const TARGETS = [
  { id: '1c592f20', frag: 'potato head', lat: -8.6794068, lng: 115.1499595, cite: 'адрес: «Desa Potato Head Bali, Seminyak, Klymax»' },
];

const near = (a, b) => Math.abs(a[0] - b[0]) < 0.0012 && Math.abs(a[1] - b[1]) < 0.0012;
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 92);

async function load() {
  if (SNAP) {
    const j = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
    return j.cards || j;
  }
  return await selectAll('events', 'id,title,city,address,description,lat,lng,start_date,end_date,recurrence,status');
}

const rows = await load();
const byId = new Map();
for (const r of rows) byId.set(String(r.id).replace(/-/g, '').slice(0, 8), r);
if (CONTROL) {
  const c = byId.get('1c592f20');
  if (c) c.address = 'Red Ruby Bali, Petitenget'; // испорченная цель: адрес больше не называет площадку
}

const today = new Date().toISOString().slice(0, 10);
const plan = [];
for (const t of TARGETS) {
  const r = byId.get(t.id);
  if (!r) { console.log(`SKIP ${t.id}: нет в наборе`); continue; }
  const liveOk = r.recurrence ? true : (r.end_date || r.start_date || '') >= today;
  if (!liveOk) { console.log(`SKIP ${t.id}: не живая`); continue; }
  if (r.status && r.status !== 'active') { console.log(`SKIP ${t.id}: status ${r.status}`); continue; }
  const pin = [Number(r.lat), Number(r.lng)];
  if (!near(pin, SEMINYAK)) { console.log(`SKIP ${t.id}: пин не на центре Семиньяка (${pin})`); continue; }
  if (!String(r.address || '').toLowerCase().includes(t.frag)) { console.log(`SKIP ${t.id}: адрес не называет площадку (${r.address})`); continue; }
  if (!/семиньяк|seminyak/i.test(r.city || '')) { console.log(`SKIP ${t.id}: city ${r.city}`); continue; }
  const shift = km(pin, [t.lat, t.lng]);
  if (shift < 1) { console.log(`SKIP ${t.id}: сдвиг < 1 км`); continue; }
  plan.push({ ...t, pin, shiftKm: shift.toFixed(1) });
}
console.log(`ПЛАН: к правке ${plan.length} из ${TARGETS.length}`);
for (const p of plan) console.log(`  ${p.id} [${p.pin}] -> ${p.lat},${p.lng} (+${p.shiftKm} км) | ${p.cite}`);

if (APPLY) {
  if (SNAP) { console.log('APPLY в режиме SNAPSHOT не пишется'); process.exit(0); }
  for (const p of plan) {
    const uuid = byId.get(p.id).id;
    const res = await fetch(`${process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL}/rest/v1/events?id=eq.${uuid}&status=eq.active`, {
      method: 'PATCH',
      headers: {
        apikey: process.env.SUPABASE_SERVICE_ROLE,
        Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({ lat: p.lat, lng: p.lng }),
    });
    const body = await res.text();
    console.log(`APPLY ${p.id}: ${res.status} ${body.slice(0, 120)}`);
    if (res.status !== 200) process.exitCode = 1;
  }
}
