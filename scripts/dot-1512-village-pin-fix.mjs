#!/usr/bin/env node
/**
 * dot-1512: пин на центровой константе города, а событие — в ДЕРЕВНЕ из названия.
 * Разбор 1511: 6 живых карточек с деревней в названии стояли ровно на центре города.
 * Арбитр — Nominatim (UA hermes-dot-events/1.0, countrycodes=cy), привязка к округу метки.
 *
 * Режимы:
 *   (по умолчанию) DRY-разбор по снимку public/data/events-full.json — печатает план.
 *   APPLY=1 — PATCH lat/lng в базе (только гео, статус/город/адрес не трогаются).
 *   CONTROL=1 — портит ожидаемую точку целиком: план обязан отклонить ВСЕ цели.
 */
import fs from 'node:fs';
import path from 'node:path';
import { selectAll } from './db-rows.mjs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT
  || path.join(process.cwd(), 'public', 'data', 'events-full.json');

const CITY_CENTERS = {
  'Лимасол, Кипр': [34.7071, 33.0226],
  'Ларнака, Кипр': [34.9182, 33.6194],
};
const FALLBACK_TOL_KM = 0.13;   // «стоит на центровой константе»
const MIN_SHIFT_KM = 3;         // меньше — не наш класс
const MAX_FROM_CENTER_KM = 45;  // деревни округа Лимасола/Ларнаки лежат в этом радиусе
const DISTRICT_OK = /(limassol|lemesos|larnaca|larnaka)/i;

// id → { token (в названии), city, point [lat,lng], district, quote }
const TARGETS = {
  b8838ec8: { token: 'Kantou', city: 'Лимасол, Кипр', point: [34.6897525, 32.9066357], district: 'limassol',
    quote: 'Nominatim «Kantou, Kourio Municipality, Limassol District» 34.6897525,32.9066357' },
  '0f350d28': { token: 'Episkopi', city: 'Лимасол, Кипр', point: [34.6704337, 32.9018553], district: 'limassol',
    quote: 'Nominatim «Episkopi, Kourio Municipality, Limassol District» 34.6704337,32.9018553 (вторая Episkopi — Пафос, отклонена)' },
  '5243b840': { token: 'Kolossi', city: 'Лимасол, Кипр', point: [34.6781921, 32.9388117], district: 'limassol',
    quote: 'Nominatim «Kolossi, Kourio Municipality, Limassol District» 34.6781921,32.9388117' },
  f81519c8: { token: 'Kolossi', city: 'Лимасол, Кипр', point: [34.6781921, 32.9388117], district: 'limassol',
    quote: 'Nominatim «Kolossi, Kourio Municipality, Limassol District» 34.6781921,32.9388117' },
  e60b2293: { token: 'Lofou', city: 'Лимасол, Кипр', point: [34.8159027, 32.8754162], district: 'limassol',
    quote: 'Nominatim «Lofou, Σύμπλεγμα Κοινοτήτων Κρασοχωρίων, Limassol District» 34.8159027,32.8754162' },
  '7d2b6b23': { token: 'Oroklini', city: 'Ларнака, Кипр', point: [34.9822755, 33.6558552], district: 'larnaca',
    quote: 'Nominatim «Oroklini, Δήμος Λάρνακας, Larnaca District» 34.9822755,33.6558552' },
  // 1518: греческий топоним в названии — «Χριστούγεννα στο Δήμο Κουρίου» / RU «Рождество в муниципалитете Курион 2026»,
  // пин ровно на центровой константе Лимассола. Арбитр — тот же «Kourio Municipality» = Episkopi (1512), сдвиг ~16 км.
  '5dfa88e3': { token: 'Κουρίου', city: 'Лимасол, Кипр', point: [34.6704337, 32.9018553], district: 'limassol',
    quote: 'Nominatim «Episkopi, Kourio Municipality, Limassol District» 34.6704337,32.9018553 (Kourio Municipality = Episkopi, 1512)' },
};

function km(a, b, c, d) {
  const R = 6371, r = Math.PI / 180;
  const dp = (c - a) * r, dl = (d - b) * r;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function loadCards() {
  if (APPLY) {
    const rows = await selectAll('events', 'id,title,city,address,lat,lng,start_date,end_date,status,recurrence');
    return rows.filter((r) => r.status === 'active');
  }
  const raw = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  return raw.cards || raw;
}

const cards = await loadCards();
const today = new Date().toISOString().slice(0, 10);
let applied = 0, skipped = 0;

for (const [prefix, t] of Object.entries(TARGETS)) {
  const card = cards.find((c) => String(c.id).startsWith(prefix));
  const fail = (why) => { skipped++; console.log(`SKIP ${prefix} — ${why}`); };
  if (!card) { fail('карточки нет в наборе'); continue; }
  const center = CITY_CENTERS[t.city];
  if (!center) { fail('нет центровой константы города'); continue; }
  if (!String(card.city || '').includes(t.city.split(',')[0])) { fail(`city «${card.city}» не ${t.city}`); continue; }
  if (!(String(card.title || '') + ' ' + String(card.title_ru || '') + ' ' + String(card.address || '')).toLowerCase().includes(t.token.toLowerCase())) { fail('ни в названии, ни в адресе нет топонима'); continue; }
  const distCenter = km(card.lat, card.lng, center[0], center[1]);
  if (distCenter > FALLBACK_TOL_KM) { fail(`пин не на центровой константе (${distCenter.toFixed(2)} км)`); continue; }
  const [lat, lng] = CONTROL ? [center[0] + 0.9, center[1] + 0.9] : t.point;
  if (!DISTRICT_OK.test(t.district)) { fail('округ арбитра не лимасольский/ларнакский'); continue; }
  const shift = km(card.lat, card.lng, lat, lng);
  if (shift < MIN_SHIFT_KM) { fail(`сдвиг ${shift.toFixed(2)} км < ${MIN_SHIFT_KM}`); continue; }
  // арбитр обязан лежать в СВОЁМ округе: не дальше 45 км от центра города и не в другом округе
  const fromCenter = km(center[0], center[1], lat, lng);
  if (fromCenter > MAX_FROM_CENTER_KM) { fail(`точка арбитра в ${fromCenter.toFixed(1)} км от центра — не этот округ`); continue; }
  // не живая (прошла и не повторяется) — не трогаем. ИДУЩЕЕ многодневное (старт в прошлом, конец в будущем)
  // живое: гейт «start_date >= today» отбрасывал именно наш класс (5dfa88e3 старт 27.11, программа до января) — 1520.
  const endIso = card.end_date || card.start_date;
  const finished = endIso && endIso < today;
  const live = !finished;
  if (!live) { fail(`не живая (start ${card.start_date})`); continue; }
  console.log(`PLAN ${prefix} «${card.title}»: ${card.lat},${card.lng} → ${lat},${lng} (сдвиг ${shift.toFixed(1)} км; ${t.quote})`);
  if (APPLY) {
    const { createClient } = await import('@supabase/supabase-js');
    const db = createClient(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE);
    const { data, error } = await db.from('events')
      .update({ lat, lng }).eq('id', card.id).eq('status', 'active').select('id,lat,lng');
    if (error) { console.log(`  ОШИБКА ${prefix}: ${error.message}`); skipped++; continue; }
    if (!data || !data.length) { console.log(`  не применено ${prefix} (0 строк)`); skipped++; continue; }
    applied++;
    console.log(`  OK ${prefix} → ${data[0].lat},${data[0].lng}`);
  }
}
console.log(`ИТОГО: план ${Object.keys(TARGETS).length - skipped}, пропущено ${skipped}${APPLY ? `, применено ${applied}` : ' (DRY)'}${CONTROL ? ' [CONTROL]' : ''}`);
