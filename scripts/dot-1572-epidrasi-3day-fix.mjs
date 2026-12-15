#!/usr/bin/env node
// Запуск 1572 (15.12.2026): EpiDrasi Christmas Village (Эпископи, Лимасол) — карточка 0f350d28
// печатала ОДИН день «Opening Day 18.12 18:00–21:00», хотя источник (лента Cyprus Now ?q=epidrasi,
// единственная запись, slug χριστουγεννιάτικο-χωριό-επιδραση-2026-2026-12-18):
//   start_at 2026-12-18T15:00Z (=18:00 местного), end_at 2026-12-20T20:00Z (=22:00 местного),
//   multiDay {start 18.12T15:00Z, end 20.12T20:00Z, days: 3}, series_count 1, series_first=series_last=18.12,
//   venue Πλατεία Ελευθερίας (Эпископи); описание «18–20 Δεκεμβρίου — τρεις μέρες».
// Отдельных записей на 19 и 20.12 в ленте НЕТ (q=epidrasi → 1 запись) ⇒ карточка одна, но 3-дневная.
// website карточки — английский слаг …final-day-episkopi-20-december-2026-2026-12-20, он отдаёт 308 →
// греческая канон-страница (её же держит лента) ⇒ website ведём на канон.
// Пин — отдельный класс 1512 (Эпископи, центровая константа Лимасола); здесь его не трогаем:
// гейт принимает и центровую точку, и точку Эпископи (34.6704337,32.9018553), чтобы порядок шагов не ломал.
// Использование: node --env-file=.env scripts/dot-1572-epidrasi-3day-fix.mjs        (DRY по снапшоту)
//                APPLY=1 node --env-file=.env scripts/dot-1572-epidrasi-3day-fix.mjs (PATCH в базу)
import fs from 'node:fs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;

export const TARGET = {
  prefix: '0f350d28',
  date: '2026-12-18',
  newEndDate: '2026-12-20',
  startTime: '18:00:00',
  newEndTime: '22:00:00',
  oldEndTimes: ['21:00:00', '22:00:00', null, ''],
  city: 'Лимасол',
  center: [34.7071, 33.0226],
  episkopi: [34.6704337, 32.9018553],
  canonSlug: 'χριστουγεννιάτικο-χωριό-επιδραση-2026-2026-12-18',
  oldSlug: 'final-day-episkopi-20-december-2026-2026-12-20',
  note: 'лента CN ?q=epidrasi: одна запись start_at 2026-12-18T15:00Z (=18:00), end_at 2026-12-20T20:00Z (=22:00), ' +
    'multiDay days:3, series_count 1, «18–20 Δεκεμβρίου — τρεις μέρες»; англ. слаг …final-day-episkopi-20-december-2026-2026-12-20 → 308 на греческий канон',
};

const near = (a, b, t = 0.0015) => Math.abs(a - b) <= t;
const dec = (s) => { try { return decodeURIComponent(s || ''); } catch { return String(s || ''); } };

export function checkTargets(cards) {
  const c = cards.find((x) => String(x.id || '').startsWith(TARGET.prefix));
  const problems = [];
  if (!c) return { card: null, problems: ['карточка не найдена'] };
  const t = `${c.title || ''} ${c.title_ru || ''}`;
  if (!/epidrasi/i.test(t)) problems.push(`title не про EpiDrasi: ${c.title}`);
  if (!/episkopi|эпископи/i.test(t)) problems.push(`title не про Эпископи: ${c.title}`);
  if (c.start_date !== TARGET.date) problems.push(`start_date: ${c.start_date}`);
  if (!(c.end_date === TARGET.date || c.end_date === TARGET.newEndDate || !c.end_date)) problems.push(`end_date неожиданный: ${c.end_date}`);
  if (c.start_time && c.start_time !== TARGET.startTime) problems.push(`start_time: ${c.start_time}`);
  if (!TARGET.oldEndTimes.includes(c.end_time ?? null)) problems.push(`end_time неожиданный: ${c.end_time}`);
  if (!String(c.city || '').startsWith(TARGET.city)) problems.push(`city: ${c.city}`);
  const w = dec(c.website).toLowerCase();
  if (!w.includes(TARGET.oldSlug.toLowerCase()) && !w.includes(encodeURIComponent(TARGET.canonSlug).toLowerCase()) && !w.includes(TARGET.canonSlug.toLowerCase()))
    problems.push(`website не тот: ${c.website}`);
  const onCenter = c.lat != null && c.lng != null && near(c.lat, TARGET.center[0]) && near(c.lng, TARGET.center[1]);
  const onEpiskopi = c.lat != null && c.lng != null && near(c.lat, TARGET.episkopi[0]) && near(c.lng, TARGET.episkopi[1]);
  if (!onCenter && !onEpiskopi) problems.push(`пин не на центровой точке Лимасола и не в Эпископи: ${c.lat},${c.lng}`);
  return { card: c, problems };
}

async function main() {
  let cards;
  if (!APPLY) {
    const snap = process.env.SNAP || 'public/data/events-full.json';
    const j = JSON.parse(fs.readFileSync(snap, 'utf8'));
    cards = j.cards || j.events || j;
    cards = cards.filter((c) => String(c.id || '').startsWith(TARGET.prefix));
  } else {
    if (!URL_ || !KEY) { console.error('нет SUPABASE_URL/SUPABASE_SERVICE_ROLE в окружении'); process.exit(2); }
    const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
    const r = await fetch(`${URL_}/rest/v1/events?status=eq.active&website=ilike.*epidrasi*&select=id,title,title_ru,website,address,city,start_date,end_date,start_time,end_time,lat,lng,status`, { headers: H });
    const rows = await r.json();
    if (r.status !== 200 || !Array.isArray(rows)) { console.error(`чтение не удалось (${r.status}):`, JSON.stringify(rows).slice(0, 300)); process.exit(3); }
    cards = rows.filter((c) => String(c.id || '').startsWith(TARGET.prefix));
  }
  if (CONTROL) { const c = cards.find((x) => String(x.id).startsWith(TARGET.prefix)); if (c) c.start_date = '2026-12-19'; }
  const { card, problems } = checkTargets(cards);
  console.log(`DRY=${!APPLY} карточка ${card ? card.id + ' «' + card.title + '» ' + card.start_date + ' ' + (card.start_time || '') + '→' + (card.end_date || '') + ' ' + (card.end_time || '') : 'MISS'}`);
  if (problems.length) { console.log('ГЕЙТЫ НЕ ПРОШЛИ:', problems.join('; ')); process.exit(CONTROL ? 0 : 1); }
  if (CONTROL) { console.log('КОНТРОЛЬ: ПРОВАЛ (битая дата не отклонена)'); process.exit(2); }

  const canonUrl = `https://cyprusnow.app/event/${TARGET.canonSlug}`;
  const already = card.end_date === TARGET.newEndDate && card.end_time === TARGET.newEndTime && dec(card.website).includes(TARGET.canonSlug);
  if (already) { console.log('ИТОГ: уже исправлено, к правке 0'); return; }
  console.log(`ПЛАН: ${card.id} end_date ${card.end_date || '?'} -> ${TARGET.newEndDate}, end_time ${card.end_time || 'null'} -> ${TARGET.newEndTime}, website -> канон CN (${TARGET.canonSlug})`);
  if (!APPLY) { console.log('ИТОГ: к правке 1 (DRY)'); return; }

  const HH = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  const patch = { end_date: TARGET.newEndDate, end_time: TARGET.newEndTime, website: canonUrl };
  const r = await fetch(`${URL_}/rest/v1/events?id=eq.${card.id}&status=eq.active`, { method: 'PATCH', headers: HH, body: JSON.stringify(patch) });
  const o = await r.json();
  console.log(`  PATCH ${r.status}: end_date=${o?.[0]?.end_date} end_time=${o?.[0]?.end_time} website=${o?.[0]?.website}`);
  if (r.status !== 200 && r.status !== 201) process.exit(5);
  console.log('ИТОГ: к правке 1 (APPLY)');
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('dot-1572-epidrasi-3day-fix.mjs')) {
  main().catch((e) => { console.error('ОШИБКА:', e.message); process.exit(9); });
}
