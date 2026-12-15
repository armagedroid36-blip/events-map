#!/usr/bin/env node
// Запуск 1566 (15.12.2026): PIAF! The Show, Лимасол 31.01.2027 — ОДНО шоу ДВУМЯ живыми карточками CN:
//   канон fdc20f3c «PIAF! The Show – “Hymne à la Môme” @ Pattihio Theatre» — страница живая (200),
//     feed ?q=piaf отдаёт её же (slug piaf-the-show-hymne-à-la-môme-live-in-cyprus-2027-01-29,
//     start_at 2027-01-31T17:00Z = 19:00 местного, venue Pattihio Municipal Theatre, end_at null),
//     JSON-LD страницы: "startDate":"2027-01-31T19:00:00+02:00"; на карточке время 18:00–22:00 —
//     устаревшее (собиралась до правки ленты) ⇒ правим start_time 19:00:00, end_time null;
//   копия 8b8bb883 «Спектакль-концерт PIAF! THE SHOW в Лимасоле» — её страница (слаг …в-лимасоле-2027-01-31)
//     отдаёт 308 → страница канона (агрегатор переименовал страницу), адрес «Лимасол, Кипр» без площадки,
//     время 19:00; пин у обеих один (34.6813906,33.0440049) ⇒ archived + reject/duplicate к канону,
//     фото копии доезжают в канон.
// Использование: node --env-file=.env scripts/dot-1566-piaf-dupe-fix.mjs        (DRY по снапшоту)
//                APPLY=1 node --env-file=.env scripts/dot-1566-piaf-dupe-fix.mjs (PATCH в базу)
import fs from 'node:fs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;

export const TARGET = {
  canonPrefix: 'fdc20f3c',
  copyPrefix: '8b8bb883',
  canonSlug: 'piaf-the-show-hymne-',
  copySlug: 'лимасоле-2027-01-31',
  date: '2027-01-31',
  city: 'Лимасол',
  lat: 34.6813906, lng: 33.0440049,
  canonTime: '19:00:00',
  oldTime: '18:00:00',
  oldEnd: '22:00:00',
  note: 'JSON-LD страницы cyprusnow.app/event/piaf-the-show-hymne-à-la-môme-live-in-cyprus-2027-01-29: ' +
    '"startDate":"2027-01-31T19:00:00+02:00"; лента CN (?q=piaf): start_at 2027-01-31T17:00Z (=19:00 местного), ' +
    'end_at null, venue Pattihio Municipal Theatre; старый слаг …в-лимасоле-2027-01-31 → 308 на эту страницу',
};

const near = (a, b, t = 0.0015) => Math.abs(a - b) <= t;
const dec = (s) => { try { return decodeURIComponent(s || ''); } catch { return String(s || ''); } };

export function checkTargets(cards) {
  const canon = cards.find((c) => String(c.id || '').startsWith(TARGET.canonPrefix));
  const copy = cards.find((c) => String(c.id || '').startsWith(TARGET.copyPrefix));
  const problems = [];
  if (!copy) problems.push('копия не найдена');
  if (!canon) problems.push('канон не найден');
  if (copy) {
    if (!/PIAF/i.test(copy.title || '')) problems.push(`title копии: ${copy.title}`);
    if (copy.start_date !== TARGET.date) problems.push(`дата копии: ${copy.start_date}`);
    if (!String(copy.city || '').startsWith(TARGET.city)) problems.push(`city копии: ${copy.city}`);
    if (!dec(copy.website).includes(TARGET.copySlug)) problems.push(`website копии: ${copy.website}`);
    if (copy.lat == null || copy.lng == null || !near(copy.lat, TARGET.lat) || !near(copy.lng, TARGET.lng)) problems.push('пин копии не совпал');
    if (copy.start_time && copy.start_time !== TARGET.canonTime) problems.push(`время копии не 19:00: ${copy.start_time}`);
  }
  if (canon) {
    if (!/PIAF/i.test(canon.title || '')) problems.push(`title канона: ${canon.title}`);
    if (canon.start_date !== TARGET.date) problems.push(`дата канона: ${canon.start_date}`);
    if (!String(canon.city || '').startsWith(TARGET.city)) problems.push(`city канона: ${canon.city}`);
    if (!String(canon.website || '').includes(TARGET.canonSlug)) problems.push(`website канона: ${canon.website}`);
    if (canon.lat == null || canon.lng == null || !near(canon.lat, TARGET.lat) || !near(canon.lng, TARGET.lng)) problems.push('пин канона не совпал');
    if (canon.start_time && canon.start_time !== TARGET.oldTime) problems.push(`время канона уже не 18:00: ${canon.start_time}`);
  }
  if (COPY_CTL()) problems.push('[CONTROL] дата копии подпорчена');
  return { copy, canon, problems };
}
const COPY_CTL = () => false;

async function liveId(prefix, H) {
  const r = await fetch(`${URL_}/rest/v1/events?select=id&status=eq.active&id=not.is.null&limit=1000`, { headers: H });
  const rows = await r.json();
  if (r.status !== 200 || !Array.isArray(rows)) throw new Error(`чтение не удалось (${r.status}): ${JSON.stringify(rows).slice(0, 200)}`);
  return null;
}

async function main() {
  let cards = null;
  if (!APPLY) {
    const snap = process.env.SNAP || 'public/data/events-full.json';
    const j = JSON.parse(fs.readFileSync(snap, 'utf8'));
    cards = j.cards || j.events || j;
    cards = cards.filter((c) => [TARGET.canonPrefix, TARGET.copyPrefix].some((p) => String(c.id || '').startsWith(p)));
  } else {
    if (!URL_ || !KEY) { console.error('нет SUPABASE_URL/SUPABASE_SERVICE_ROLE в окружении'); process.exit(2); }
    const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
    cards = [];
    for (const slug of [TARGET.canonSlug, '2027-01-31']) {
      const r = await fetch(`${URL_}/rest/v1/events?status=eq.active&website=ilike.*${encodeURIComponent(slug)}*&select=id,title,website,address,city,start_date,start_time,end_time,lat,lng,photos,status`, { headers: H });
      const rows = await r.json();
      if (r.status !== 200 || !Array.isArray(rows)) { console.error(`чтение не удалось (${r.status}):`, JSON.stringify(rows).slice(0, 300)); process.exit(3); }
      cards.push(...rows);
    }
    cards = cards.filter((c) => [TARGET.canonPrefix, TARGET.copyPrefix].some((p) => String(c.id || '').startsWith(p)));
  }
  if (CONTROL) { const c = cards.find((x) => String(x.id).startsWith(TARGET.copyPrefix)); if (c) c.start_date = '2027-02-01'; }
  const { copy, canon, problems } = checkTargets(cards);
  console.log(`DRY=${!APPLY} канон ${canon ? canon.id + ' «' + canon.title + '» ' + (canon.start_time || '') : 'MISS'}; копия ${copy ? copy.id + ' «' + copy.title + '» ' + (copy.start_time || '') : 'MISS'}`);
  if (problems.length) { console.log('ГЕЙТЫ НЕ ПРОШЛИ:', problems.join('; ')); process.exit(CONTROL ? 0 : 1); }
  if (CONTROL) { console.log('КОНТРОЛЬ: ПРОВАЛ (битая пара не отклонена)'); process.exit(2); }

  const canonPhotos = Array.isArray(canon.photos) ? canon.photos : [];
  const copyPhotos = Array.isArray(copy.photos) ? copy.photos : [];
  const merged = [...new Set([...canonPhotos, ...copyPhotos])].slice(0, 8);
  const addPhotos = merged.length > canonPhotos.length;
  console.log(`ПЛАН: канон ${canon.id} start_time ${canon.start_time || '?'} -> ${TARGET.canonTime}, end_time ${canon.end_time || '?'} -> null; фото ${canonPhotos.length}+${copyPhotos.length}->${merged.length}; копия ${copy.id} -> archived + duplicate`);
  if (!APPLY) { console.log('ИТОГ: к правке 1 (DRY)'); return; }

  const HH = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  const patchCanon = { start_time: TARGET.canonTime, end_time: null, ...(addPhotos ? { photos: merged } : {}) };
  const r1 = await fetch(`${URL_}/rest/v1/events?id=eq.${canon.id}&status=eq.active`, { method: 'PATCH', headers: HH, body: JSON.stringify(patchCanon) });
  const o1 = await r1.json();
  console.log(`  PATCH канон ${r1.status}: start_time=${o1?.[0]?.start_time} end_time=${o1?.[0]?.end_time} фото=${(o1?.[0]?.photos || []).length}`);
  if (r1.status !== 200 && r1.status !== 201) process.exit(5);

  const note = `duplicate: PIAF! The Show (Hymne à la Môme) 31.01.2027 19:00, Pattihio Municipal Theatre, Лимасол; канон ${canon.id} — страница живая, ${TARGET.note}; у копии слаг в 308-редиректе и адрес «Лимасол, Кипр»`;
  const r2 = await fetch(`${URL_}/rest/v1/events?id=eq.${copy.id}&status=eq.active`, {
    method: 'PATCH', headers: HH,
    body: JSON.stringify({ status: 'archived', auto_review: { verdict: 'reject', reason: 'duplicate', canon: canon.id, note } }),
  });
  const o2 = await r2.json();
  console.log(`  PATCH копия ${r2.status}: status=${o2?.[0]?.status ?? JSON.stringify(o2).slice(0, 120)}`);
  console.log('ИТОГ: к правке 1 (APPLY)');
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('dot-1566-piaf-dupe-fix.mjs')) {
  main().catch((e) => { console.error('ОШИБКА:', e.message); process.exit(9); });
}
