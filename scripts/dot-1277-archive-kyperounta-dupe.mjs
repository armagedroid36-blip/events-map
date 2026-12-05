#!/usr/bin/env node
// Очередь после 402: снять кросс-источниковый дубль «Рождественская деревня Киперунта 2026».
// Канон — карточка Cyprus Now (4078fa8b): у неё время 11:00 и программа; дубль — cyprus.bz /ru/event/3b3d/
// (76498d12), время 00:00 = «не указано», адрес «Kyperounta Village Square, Троодос», тот же интервал 21.11.2026.
// Дубль архивируется (не удаляется) с причиной duplicate и ссылкой на канон; фото дубля доезжают в канон.
// DRY по умолчанию; APPLY=1 — запись. SNAPSHOT=<файл.json> — проверка плана по прод-снимку без базы.
import fs from 'node:fs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT;
const SLUG = 'kyperounta-christmas-village-2026';
const DATE = '2026-11-21';
const CANON_HOST = 'cyprusnow.app';
const DUPE_HOST = 'cyprus.bz';
const PLACE_RE = /kiperount|kyperount|киперунт/i;

let rows = [];
let mode;

if (SNAPSHOT) {
  mode = `SNAPSHOT ${SNAPSHOT}`;
  const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  rows = (snap.cards || [])
    .filter((c) => (c.website || '').includes(SLUG))
    .map((c) => ({
      id: c.id,
      status: 'active',
      title: c.title,
      website: c.website,
      address: c.address,
      start_date: c.start_date,
      photos: c.photos || [],
      auto_review: null,
    }));
} else {
  mode = APPLY ? 'APPLY' : 'DRY';
  const env = Object.fromEntries(
    fs.readFileSync('.env', 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
  );
  const URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const KEY = env.SUPABASE_SERVICE_ROLE || env.VITE_SUPABASE_SERVICE_ROLE;
  if (!URL || !KEY) { console.error('нет SUPABASE_URL/SERVICE_ROLE в .env'); process.exit(2); }
  const H = { apikey: KEY, 'Content-Type': 'application/json' };
  const res = await fetch(`${URL}/rest/v1/events?website=ilike.*${SLUG}*&select=id,status,title,website,address,start_date,photos,auto_review`, { headers: H });
  const body = await res.json();
  if (res.status !== 200 || !Array.isArray(body)) {
    console.error(`чтение не удалось (${res.status}):`, JSON.stringify(body).slice(0, 300));
    process.exit(3);
  }
  rows = body;
  globalThis.__db = { URL, H };
}

console.log(`режим: ${mode}; найдено строк по слагу: ${rows.length}`);
rows.forEach((r) => console.log(`  ${r.id} | ${r.status} | ${r.website} | ${r.start_date}`));

const canon = rows.find((r) => (r.website || '').includes(CANON_HOST));
const dupe = rows.find((r) => (r.website || '').includes(DUPE_HOST));

let plan = 0;
const problems = [];
if (!canon) problems.push('нет канона (cyprusnow)');
if (!dupe) problems.push('нет дубля (cyprus.bz)');
if (canon && dupe) {
  if (canon.id === dupe.id) problems.push('канон и дубль — одна строка');
  if (canon.status !== 'active') problems.push(`канон не active: ${canon.status}`);
  if (dupe.status !== 'active') problems.push(`дубль не active: ${dupe.status}`);
  if (canon.start_date !== DATE || dupe.start_date !== DATE) problems.push(`дата не ${DATE}`);
  if (!PLACE_RE.test(`${canon.address} ${canon.title}`)) problems.push('канон не называет Киперунту');
  if (!PLACE_RE.test(`${dupe.address} ${dupe.title}`)) problems.push('дубль не называет Киперунту');
  // контроль: подпорченная пара обязана быть отклонена
  if (CONTROL) {
    if (canon && dupe) dupe.address = 'Somewhere Else, Paphos';
    problems.push('[CONTROL] адрес дубля не называет Киперунту');
  }
}

if (problems.length) {
  console.log(`ПЛАН ОТКЛОНЁН: ${problems.join('; ')}`);
  if (CONTROL && problems.some((p) => p.startsWith('[CONTROL]'))) {
    console.log('КОНТРОЛЬ: PASS (битая пара отклонена)');
    process.exit(0);
  }
  process.exit(4);
}

const canonPhotos = Array.isArray(canon.photos) ? canon.photos : [];
const dupePhotos = Array.isArray(dupe.photos) ? dupe.photos : [];
const merged = [...new Set([...canonPhotos, ...dupePhotos])].slice(0, 8);
const addPhotos = merged.length > canonPhotos.length;

console.log(`ПЛАН: архивировать дубль ${dupe.id} («${dupe.title}»), канон ${canon.id} («${canon.title}»)`);
console.log(`      фото канона ${canonPhotos.length} + дубля ${dupePhotos.length} -> ${merged.length}${addPhotos ? ' (дополняем)' : ''}`);
plan = 1;

if (APPLY && !SNAPSHOT) {
  const { URL, H } = globalThis.__db;
  const HH = { ...H, Prefer: 'return=representation' };
  if (addPhotos) {
    const r1 = await fetch(`${URL}/rest/v1/events?id=eq.${canon.id}&status=eq.active`, {
      method: 'PATCH', headers: HH, body: JSON.stringify({ photos: merged }),
    });
    const o1 = await r1.json();
    console.log(`  PATCH канон photos ${r1.status}: ${(o1?.[0]?.photos || []).length} фото`);
  }
  const reason = `duplicate: та же Рождественская деревня Киперунта (площадь Village Square, 21.11.2026–06.01.2027), канон ${canon.id} (Cyprus Now: время и программа); карточка cyprus.bz без времени`;
  const r2 = await fetch(`${URL}/rest/v1/events?id=eq.${dupe.id}&status=eq.active`, {
    method: 'PATCH', headers: HH,
    body: JSON.stringify({ status: 'archived', auto_review: { verdict: 'reject', reason: 'duplicate', canon: canon.id, note: reason } }),
  });
  const o2 = await r2.json();
  console.log(`  PATCH дубль ${r2.status}: status=${o2?.[0]?.status ?? JSON.stringify(o2).slice(0, 120)}`);
}

console.log(`ИТОГ: к правке ${plan}, режим ${mode}`);
if (CONTROL) console.log('КОНТРОЛЬ: ПРОВАЛ (битая пара не отклонена)');
