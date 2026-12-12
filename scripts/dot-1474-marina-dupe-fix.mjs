#!/usr/bin/env node
// Сведение настоящего дубля двух источников (run 1472/1474).
// «Christmas Village in Ayia Napa Marina» — две живые карточки на ОДНУ точку
// (34.9792332, 33.9430015), старт 28.11.2026, категория festival:
//   018d7128 (Cyprus Now): 10:00, конец 23.12, city «Фамагуста, Кипр»
//   89c55c3a (cyprus.bz):  11:00, конец 06.01, city «Ая-Напа, Кипр»
//
// Арбитр — запись ленты Cyprus Now (GET /api/events?q=christmas+village, проверено 12.12.2026):
//   слаг christmas-village-at-ayia-napa-marina-2026-2026-11-28,
//   start_at 2026-11-28T10:00Z -> end_at 2027-01-06T15:00Z,
//   venue: «Ayia Napa Marina», city «Ayia Napa», series_count 4, series_last 2027-01-02,
//   описание: «from 28 November to 6 January. Weekdays: 16:00–20:00; Weekends: 10:00–21:00;
//   Closed: 24–26 December & 1 January».
// ⇒ верный конец сезона — 06.01.2027 (как у bz-карточки), а не 23.12; площадка — марина
//   в Ая-Напе (округа Фамагуста), т.е. метка «Ая-Напа» верна, «Фамагуста» — метка-округ.
// Каноном оставляем bz-карточку (верный период и метка), CN-карточку архивируем как duplicate.
// Время начала не правим: источники расходятся (CN 10:00 / bz 11:00 при афише «weekends 10:00»),
// это отдельный вопрос, дубль его не решает.
//
// Режимы:
//   (по умолчанию) DRY — план, ничего не пишет
//   APPLY=1        — PATCH: канон остаётся active, дубль → archived + auto_review reject/duplicate
//   SNAPSHOT=file  — план по локальному снимку events-full.json без запросов к базе
//   CONTROL=1      — подмешивает контрольную цель с чужим адресом; она должна быть отклонена
import { readFileSync } from 'node:fs';

const SNAP = process.env.SNAPSHOT || '';
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const today = new Date().toISOString().slice(0, 10);

const PAIRS = [
  {
    dup: '018d7128-5bef-416d-86ab-391b099805bf',
    dupWebsite: 'https://cyprusnow.app/event/christmas-village-at-ayia-napa-marina-2026-2026-11-28-2',
    keep: '89c55c3a-fcd5-4381-8df3-45576a335560',
    keepWebsite: 'https://cyprus.bz/ru/event/3d72/christmas-village-at-ayia-napa-marina-2026',
    address: 'ayia napa marina',
    dupCity: 'фамагуста',
    keepEnd: '2027-01-06',
    start: '2026-11-28',
    why: 'одна точка, одна дата старта, тот же фестиваль; арбитр CN: 28.11–06.01, venue Ayia Napa Marina (Ая-Напа)',
  },
].map((t) => ({ ...t, dupPrefix: t.dup.slice(0, 8), keepPrefix: t.keep.slice(0, 8) }));

const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
const low = (s) => String(s || '').toLowerCase();

function isLive(c) {
  if (!c) return false;
  if (c.recurrence && typeof c.recurrence === 'object' && Object.keys(c.recurrence).length) return true;
  const d = c.end_date || c.start_date;
  return typeof d === 'string' && d.slice(0, 10) >= today;
}

function dist(a, b) {
  const dx = (Number(a.lat) - Number(b.lat)) * 111;
  const dy = (Number(a.lng) - Number(b.lng)) * 111 * Math.cos((Number(a.lat) * Math.PI) / 180);
  return Math.sqrt(dx * dx + dy * dy);
}

let cards = null;
if (SNAP) {
  const snap = JSON.parse(readFileSync(SNAP, 'utf8'));
  cards = new Map((snap.cards || snap.events || []).map((c) => [c.id, c]));
}

const find = (id, prefix) => cards.get(id) || [...cards.values()].find((x) => String(x.id).startsWith(prefix));

let pairs = PAIRS;
if (CONTROL) pairs = pairs.concat([{ ...PAIRS[0], dupWebsite: 'https://example.com/not-the-card-page', why: 'CONTROL' }]);

const plan = [];
const rej = { notInSnapshot: 0, dupNotLive: 0, dupSiteMismatch: 0, addressMismatch: 0, cityMismatch: 0, keepMissing: 0, keepNotLive: 0, keepSiteMismatch: 0, keepEndMismatch: 0, startMismatch: 0, farApart: 0 };

for (const p of pairs) {
  if (cards) {
    const dup = find(p.dup, p.dupPrefix);
    const keep = find(p.keep, p.keepPrefix);
    if (!dup) { rej.notInSnapshot++; continue; }
    if (!isLive(dup)) { rej.dupNotLive++; continue; }
    if (norm(dup.website) !== norm(p.dupWebsite)) { rej.dupSiteMismatch++; continue; }
    if (!low(dup.address).includes(p.address)) { rej.addressMismatch++; continue; }
    if (!low(dup.city).includes(p.dupCity)) { rej.cityMismatch++; continue; }
    if (String(dup.start_date).slice(0, 10) !== p.start) { rej.startMismatch++; continue; }
    if (!keep) { rej.keepMissing++; continue; }
    if (!isLive(keep)) { rej.keepNotLive++; continue; }
    if (norm(keep.website) !== norm(p.keepWebsite)) { rej.keepSiteMismatch++; continue; }
    if (String(keep.end_date || '').slice(0, 10) !== p.keepEnd) { rej.keepEndMismatch++; continue; }
    if (dist(dup, keep) > 0.05) { rej.farApart++; continue; }
  }
  plan.push(p);
}

console.log(`[marina-dupe] пар: ${pairs.length}, к правке: ${plan.length}`);
console.log(`[marina-dupe] отклонено: ${Object.entries(rej).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'нет'}`);
for (const p of plan) console.log(`  + дубль ${p.dupPrefix} → archived, канон ${p.keepPrefix} остаётся (${p.why})`);

if (CONTROL) {
  const ctlIn = plan.some((p) => p.why === 'CONTROL');
  const ok = !ctlIn && rej.dupSiteMismatch > 0;
  console.log(`[CONTROL] ${ok ? 'PASS' : 'FAIL'}: контрольная пара ${ctlIn ? 'ПРОШЛА (плохо)' : 'отклонена'}`);
  process.exit(ok ? 0 : 1);
}

if (!APPLY) {
  console.log('[DRY] ничего не записано. APPLY=1 для записи.');
  process.exit(0);
}

const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE || process.env.SUPABASE_SERVICE_KEY;
if (!URL_ || !KEY) {
  console.error('Нет SUPABASE_URL / SUPABASE_SERVICE_ROLE (запускать с --env-file=.env)');
  process.exit(1);
}
const HDR = { 'Content-Type': 'application/json', Prefer: 'return=representation' };
HDR.apikey = KEY;
HDR.Authorization = `Bearer ${KEY}`;

let done = 0;
let failed = 0;
for (const p of plan) {
  const body = {
    status: 'archived',
    auto_review: {
      verdict: 'reject',
      reason: `дубль двух источников: канон ${p.keepPrefix} (${p.keepWebsite}); ${p.why}`,
      rule: 'dot-1474-marina-dupe',
      at: new Date().toISOString(),
    },
  };
  const res = await fetch(`${URL_}/rest/v1/events?id=eq.${p.dup}&status=eq.active`, {
    method: 'PATCH',
    headers: HDR,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    failed++;
    console.error(`  ! ${p.dupPrefix} HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    continue;
  }
  const rows = await res.json();
  if (rows.length === 1 && rows[0].status === 'archived') done++;
  else { failed++; console.error(`  ! ${p.dupPrefix} строка не вернулась (правка не применилась)`); }
}
console.log(`[APPLY] заархивировано ${done}, ошибок ${failed}, план ${plan.length}`);
process.exit(failed ? 1 : 0);
