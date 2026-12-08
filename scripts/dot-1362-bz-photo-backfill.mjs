#!/usr/bin/env node
// Бэкфилл фото у живых cyprus.bz-карточек без обложки.
// Источник списка: dots/events/bz-photo-map.json (id -> {url, status, image, ...}),
// собранный замером 1362: og:image РАВЕН настоящему файлу /img/images/events/…
// только у части карточек, у остальных это сайтовая заглушка og-default.png.
//
// Режимы:
//   (по умолчанию) DRY — печатает план, ничего не пишет
//   APPLY=1        — PATCH events.photos для живых карточек (status=eq.active)
//   SNAPSHOT=file  — план по локальному снимку events-full.json без запросов к базе
//   CONTROL=1      — подмешивает запись с заглушкой og-default.png; она должна быть отклонена
import { readFileSync } from 'node:fs';

const MAP = process.env.MAP || 'C:/Users/armag/AppData/Local/hermes/dots/events/bz-photo-map.json';
const SNAP = process.env.SNAPSHOT || '';
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const PHOTO_MARK = '/img/images/events/';
const STUB = 'og-default';

const today = new Date().toISOString().slice(0, 10);

function normalizeImage(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const url = raw.replace(/&amp;/g, '&').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  if (url.includes(STUB)) return null;
  if (!url.includes(PHOTO_MARK)) return null;
  return url.split('?')[0];
}

function isLive(c) {
  if (!c) return false;
  if (c.recurrence && typeof c.recurrence === 'object' && Object.keys(c.recurrence).length) return true;
  const d = c.end_date || c.start_date;
  return typeof d === 'string' && d.slice(0, 10) >= today;
}

function hasPhoto(c) {
  const p = c?.photos ?? c?.photos_json;
  if (Array.isArray(p)) return p.filter(Boolean).length > 0;
  return typeof p === 'string' && p.trim() !== '' && p !== '[]';
}

const map = JSON.parse(readFileSync(MAP, 'utf8'));
let cards = null;
if (SNAP) {
  const snap = JSON.parse(readFileSync(SNAP, 'utf8'));
  cards = new Map((snap.cards || snap.events || []).map((c) => [c.id, c]));
}

const entries = Object.entries(map).map(([id, v]) => ({ id, ...v }));
if (CONTROL) {
  entries.push({
    id: '0000control-0000-0000-0000-000000000000',
    title: 'КОНТРОЛЬ-ЗАГЛУШКА',
    url: 'https://cyprus.bz/ru/event/0000/control',
    image: 'https://cyprus.bz/og-default.png',
  });
}

const plan = [];
const rejected = { stubOrBadImage: 0, notLive: 0, alreadyHasPhoto: 0, notInSnapshot: 0 };

for (const e of entries) {
  const img = normalizeImage(e.image);
  if (!img) { rejected.stubOrBadImage++; continue; }
  if (cards) {
    const c = cards.get(e.id);
    if (!c) { rejected.notInSnapshot++; continue; }
    if (!isLive(c)) { rejected.notLive++; continue; }
    if (hasPhoto(c)) { rejected.alreadyHasPhoto++; continue; }
  }
  plan.push({ id: e.id, title: e.title, image: img, url: e.url });
}

console.log(`[bz-фото] записей в карте: ${entries.length}, к правке: ${plan.length}`);
console.log(`[bz-фото] отклонено: заглушка/не тот путь ${rejected.stubOrBadImage}, не живая ${rejected.notLive}, уже с фото ${rejected.alreadyHasPhoto}, нет в снимке ${rejected.notInSnapshot}`);
for (const p of plan.slice(0, 20)) console.log(`  + ${p.id.slice(0, 8)} ${p.title?.slice(0, 48)} → ${p.image.slice(-56)}`);

if (CONTROL) {
  const ctl = plan.find((p) => p.id.startsWith('0000control'));
  const ok = !ctl && rejected.stubOrBadImage > 0;
  console.log(`[CONTROL] ${ok ? 'PASS' : 'FAIL'}: заглушка ${ctl ? 'ПРОШЛА' : 'отклонена'}`);
  process.exit(ok ? 0 : 1);
}

if (!APPLY) {
  console.log('[DRY] ничего не записано. APPLY=1 для записи.');
  process.exit(0);
}

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE || process.env.SUPABASE_SERVICE_KEY;
if (!URL_ || !KEY) { console.error('Нет SUPABASE_URL / SUPABASE_SERVICE_ROLE (запускать с --env-file=.env)'); process.exit(1); }

let done = 0, failed = 0;
for (const p of plan) {
  const res = await fetch(`${URL_}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: {
      apikey: KEY, Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json', Prefer: 'return=representation',
    },
    body: JSON.stringify({ photos: [p.image] }),
  });
  if (!res.ok) {
    failed++;
    console.error(`  ! ${p.id.slice(0, 8)} HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    continue;
  }
  const rows = await res.json();
  if (rows.length === 1 && Array.isArray(rows[0].photos) && rows[0].photos[0] === p.image) done++;
  else { failed++; console.error(`  ! ${p.id.slice(0, 8)} строка не вернулась (правка не применилась)`); }
}
console.log(`[APPLY] записано ${done}, ошибок ${failed}, план ${plan.length}`);
process.exit(failed ? 1 : 0);
