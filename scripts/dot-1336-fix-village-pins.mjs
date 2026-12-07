// dot-1336: пин карточек, стоящих на ЦЕНТРОВОМ фолбэке города, когда ОПИСАНИЕ карточки
// называет конкретную деревню/площадь. Адрес и city НЕ трогаются (входят в ключ дедупа).
// DRY по умолчанию; APPLY=1 пишет lat/lng; SNAPSHOT=<events-full.json>; CONTROL=1.
import fs from 'node:fs';
import { selectAll } from './db-rows.mjs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAP = process.env.SNAPSHOT || '';
const LIMASSOL = [34.7071, 33.0226];

// цель: id, деревня в описании, точка деревни (Nominatim, округ Лимасол сверен), цитата описания
const TARGETS = [
  { id: 'b8838ec8', frag: 'Канту', lat: 34.6897525, lng: 32.9066357, cite: 'Место проведения: Церковная площадь, Канту' },
  { id: '0f350d28', frag: 'Episkopi', lat: 34.6704337, lng: 32.9018553, cite: 'Место проведения: площадь Eleftherias, Episkopi' },
  { id: '5243b840', frag: 'Колосси', lat: 34.6781921, lng: 32.9388117, cite: 'Место проведения: площадь Апостолу Андреа и Агиас Фотинис, Колосси' },
  { id: 'f81519c8', frag: 'Колосси', lat: 34.6781921, lng: 32.9388117, cite: 'Место проведения: площадь Апостолу Андреа и Агиас Фотинис, Колосси' },
];

const near = (a, b) => Math.abs(a[0] - b[0]) < 0.0012 && Math.abs(a[1] - b[1]) < 0.0012;
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 92);

async function load() {
  if (SNAP) return JSON.parse(fs.readFileSync(SNAP, 'utf8')).cards || JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  return await selectAll('events', 'id,title,city,address,description,lat,lng,start_date,end_date,recurrence,status');
}

const rows = await load();
const byId = new Map();
for (const r of rows) byId.set(String(r.id).replace(/-/g, '').slice(0, 8), r);
if (CONTROL) byId.get('b8838ec8').lat = 34.6897525; // испорченная цель: уже не на фолбэке

const today = new Date().toISOString().slice(0, 10);
const plan = [];
for (const t of TARGETS) {
  const r = byId.get(t.id);
  if (!r) { console.log(`SKIP ${t.id}: нет в наборе`); continue; }
  const desc = r.description || r.description_ru || r.description_en || '';
  const liveOk = r.recurrence ? true : (r.end_date || r.start_date || '') >= today;
  const pin = [Number(r.lat), Number(r.lng)];
  if (!liveOk) { console.log(`SKIP ${t.id}: не живая`); continue; }
  if (SNAP ? r.status && r.status !== 'active' : r.status !== 'active') { console.log(`SKIP ${t.id}: status ${r.status}`); continue; }
  if (!near(pin, LIMASSOL)) { console.log(`SKIP ${t.id}: пин не на центровом фолбэке (${pin})`); continue; }
  if (!desc.toLowerCase().includes(t.frag.toLowerCase())) { console.log(`SKIP ${t.id}: описание не называет ${t.frag}`); continue; }
  if (!/лимасол/i.test(r.city || '')) { console.log(`SKIP ${t.id}: city ${r.city}`); continue; }
  if (km(pin, [t.lat, t.lng]) < 3) { console.log(`SKIP ${t.id}: сдвиг < 3 км`); continue; }
  plan.push({ ...t, pin, shiftKm: km(pin, [t.lat, t.lng]).toFixed(1) });
}
console.log(`ПЛАН: к правке ${plan.length} из ${TARGETS.length}`);
for (const p of plan) console.log(`  ${p.id} ${p.pin} -> ${p.lat},${p.lng} (+${p.shiftKm} км) | ${p.cite}`);

if (APPLY) {
  if (SNAP) { console.log('APPLY в режиме SNAPSHOT не пишется'); process.exit(0); }
  for (const p of plan) {
    const uuid = p.id.length === 36 ? p.id : byId.get(p.id).id;
    const res = await fetch(`${process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL}/rest/v1/events?id=eq.${uuid}&status=eq.active`, {
      method: 'PATCH',
      headers: { apikey: process.env.SUPABASE_SERVICE_ROLE, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ lat: p.lat, lng: p.lng }),
    });
    const body = await res.text();
    console.log(`PATCH ${p.id}: ${res.status} ${body.slice(0, 160)}`);
  }
}
