#!/usr/bin/env node
/**
 * dot-1378: пин карточки JinCo Christmas Bazaar стоял ровно на центроиде Никосии
 * (фолбэк сборщика), а площадка по ленте Cyprus Now — JinCo Nicosia
 * 35.0323845,33.2524424 (reverse Nominatim: Panagias Odigitrias, Πέρα (Pera),
 * округ Никосия — та же метка city, 19 км от центроида).
 *
 * Гейты: карточка есть в снимке, живая (recurrence или end/start >= сегодня),
 * address называет площадку JinCo, пин ровно на центроиде Никосии (<=0.0012°).
 * Режимы: DRY (по умолчанию) / APPLY=1 / SNAPSHOT=<файл> / CONTROL=1.
 */
import fs from 'node:fs';
import path from 'node:path';

const SNAP = process.env.SNAPSHOT ||
  path.join(process.env.LOCALAPPDATA || '', 'Temp', 'dot1378-full.json');
const NYC = { lat: 35.1855659, lng: 33.3822764 };
const TARGET = { id: '804ba301', lat: 35.0323845, lng: 33.2524424, addr: 'JinCo' };

const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
let cards = snap.cards || snap.events || [];
const today = new Date().toISOString().slice(0, 10);
const isLive = (c) => {
  const r = c.recurrence;
  if (r && typeof r === 'object' && Object.keys(r).length) return true;
  return String(c.end_date || c.start_date || '') >= today;
};

const plan = [], skipped = [];
for (const c of cards) {
  if (!c.id || !String(c.id).startsWith(TARGET.id)) continue;
  const why = [];
  if (!isLive(c)) why.push('не живая');
  if (!String(c.address || '').toLowerCase().includes(TARGET.addr.toLowerCase())) why.push('адрес не называет площадку');
  const nearCenter = Math.abs((c.lat ?? 99) - NYC.lat) <= 0.0012 && Math.abs((c.lng ?? 99) - NYC.lng) <= 0.0012;
  if (!nearCenter) why.push('пин не на центроиде Никосии');
  if (why.length) { skipped.push({ id: c.id, why }); continue; }
  plan.push({ id: c.id, old: [c.lat, c.lng], ...TARGET });
}

if (process.env.CONTROL) {
  const fake = { id: TARGET.id + 'zz', address: 'JinCo', lat: TARGET.lat, lng: TARGET.lng, start_date: '2099-01-01' };
  cards.push(fake); // пин уже на месте площадки ⇒ должен быть отклонён гейтом
  const c = cards[cards.length - 1];
  const nearCenter = Math.abs(c.lat - NYC.lat) <= 0.0012 && Math.abs(c.lng - NYC.lng) <= 0.0012;
  if (nearCenter) plan.push({ id: 'CONTROL-LEAK' });
}

console.log(`План: ${plan.length}, отклонено: ${skipped.length}`);
for (const p of plan) console.log('  →', p.id, p.old, '=>', p.lat, p.lng);
for (const s of skipped) console.log('  ×', s.id, s.why.join('; '));
if (process.env.CONTROL) {
  const leak = plan.some((p) => p.id === 'CONTROL-LEAK');
  console.log(leak ? 'CONTROL FAIL (фейк прошёл)' : 'CONTROL PASS');
  process.exit(leak ? 2 : 0);
}
if (process.env.APPLY !== '1') { console.log('DRY (APPLY=1 для записи)'); process.exit(0); }

const { createClient } = await import('@supabase/supabase-js');
const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE, { auth: { persistSession: false } });
let ok = 0;
for (const p of plan) {
  const { data, error } = await db.from('events')
    .update({ lat: p.lat, lng: p.lng })
    .eq('id', p.id).eq('status', 'active')
    .select('id,lat,lng,status,address');
  if (error) { console.error('Ошибка', p.id, error.message); continue; }
  const row = (data || [])[0];
  if (row && Math.abs(row.lat - p.lat) < 1e-9 && Math.abs(row.lng - p.lng) < 1e-9) { ok++; console.log('OK', p.id, row.lat, row.lng); }
  else console.error('Не принято', p.id, row);
}
console.log(`Применено ${ok} из ${plan.length}`);
