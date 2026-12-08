#!/usr/bin/env node
// Ремонт класса «живая карточка ведёт на ГЛАВНУЮ сайта вместо страницы события»
// (замер 1371: у 708 живых таких ссылок 4).
//
// Арбитры (проверены живыми запросами 08.12.2026):
//   d87e2814 Life Puppets  — dotheatre.vn/en/home → https://www.lifepuppets.show/
//       (200, 259 775 Б, <title> «RỐI MƠ - LIFE PUPPETS SHOW», сайт посвящён одному шоу)
//   4df7da34 Chum Show     — dotheatre.vn/en/home#chum-show → https://dotheatre.vn/en/about-chum-show
//       (200, 137 828 Б, слово «chum» на странице 12 раз, отдельная страница шоу)
//   978dbee2 Bank of Cyprus Nicosia Marathon — elevenblueevents.com (сайт агентства, упоминаний
//       марафона 0, ссылок на событие 0) → https://nicosiamarathon.com
//       (200, <title> «Bank of Cyprus Nicosia Marathon», баннер «NM-web-banner_2027_», 2027 на странице)
//   60aed6ec Devdan Show — devdanshow.com — НЕ дефект: у сайта одно шоу, главная и есть его страница.
//
// Режимы:
//   (по умолчанию) DRY — печатает план, ничего не пишет
//   APPLY=1        — PATCH events.website для живых карточек (status=eq.active, приёмка по строке)
//   SNAPSHOT=file  — план по локальному снимку events-full.json без запросов к базе
//   CONTROL=1      — подмешивает запись с НЕ тем старым адресом; она должна быть отклонена
import { readFileSync } from 'node:fs';

const SNAP = process.env.SNAPSHOT || '';
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const today = new Date().toISOString().slice(0, 10);

// id (полный), старый адрес (как в карточке), новый адрес
const TARGETS = [
  {
    id: 'd87e2814-7362-4047-8ae6-0566ebe06320',
    old: 'https://dotheatre.vn/en/home',
    next: 'https://www.lifepuppets.show/',
    why: 'сайт самого шоу вместо главной театра',
  },
  {
    id: '4df7da34-c18c-48ef-962d-db2f7f041a07',
    old: 'https://dotheatre.vn/en/home#chum-show',
    next: 'https://dotheatre.vn/en/about-chum-show',
    why: 'отдельная страница шоу «about-chum-show»',
  },
  {
    id: '978dbee2-9329-431f-8151-553ea3a08267',
    old: 'https://www.elevenblueevents.com',
    next: 'https://nicosiamarathon.com/',
    why: 'официальный сайт марафона вместо сайта агентства',
  },
].map((t) => ({ ...t, prefix: t.id.slice(0, 8) }));

function norm(u) {
  return String(u || '').trim().replace(/\/+$/, '').toLowerCase();
}

function isLive(c) {
  if (!c) return false;
  if (c.recurrence && typeof c.recurrence === 'object' && Object.keys(c.recurrence).length) return true;
  const d = c.end_date || c.start_date;
  return typeof d === 'string' && d.slice(0, 10) >= today;
}

let cards = null;
if (SNAP) {
  const snap = JSON.parse(readFileSync(SNAP, 'utf8'));
  cards = new Map((snap.cards || snap.events || []).map((c) => [c.id, c]));
}

let targets = TARGETS;
if (CONTROL) {
  // контроль: тот же id, но «старый» адрес подменён — цель обязана отклониться
  targets = targets.concat([{
    ...TARGETS[0],
    old: 'https://example.com/not-the-old-page',
    why: 'CONTROL',
  }]);
}

const plan = [];
const rejected = { notInSnapshot: 0, notLive: 0, websiteMismatch: 0, sameUrl: 0 };

for (const t of targets) {
  if (cards) {
    const c = cards.get(t.id) || [...cards.values()].find((x) => String(x.id).startsWith(t.prefix));
    if (!c) { rejected.notInSnapshot++; continue; }
    if (!isLive(c)) { rejected.notLive++; continue; }
    if (norm(c.website) !== norm(t.old)) { rejected.websiteMismatch++; continue; }
  }
  if (norm(t.old) === norm(t.next)) { rejected.sameUrl++; continue; }
  plan.push(t);
}

console.log(`[website] целей: ${targets.length}, к правке: ${plan.length}`);
console.log(`[website] отклонено: нет в снимке ${rejected.notInSnapshot}, не живая ${rejected.notLive}, старый адрес не совпал ${rejected.websiteMismatch}, тот же адрес ${rejected.sameUrl}`);
for (const p of plan) console.log(`  + ${p.prefix} ${p.old} → ${p.next}  (${p.why})`);

if (CONTROL) {
  const ctlIn = plan.some((p) => p.why === 'CONTROL');
  const ok = !ctlIn && rejected.websiteMismatch > 0;
  console.log(`[CONTROL] ${ok ? 'PASS' : 'FAIL'}: контрольная запись ${ctlIn ? 'ПРОШЛА (плохо)' : 'отклонена'}`);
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
  const res = await fetch(`${URL_}/rest/v1/events?id=eq.${p.id}&status=eq.active`, {
    method: 'PATCH',
    headers: HDR,
    body: JSON.stringify({ website: p.next }),
  });
  if (!res.ok) {
    failed++;
    console.error(`  ! ${p.prefix} HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    continue;
  }
  const rows = await res.json();
  if (rows.length === 1 && norm(rows[0].website) === norm(p.next)) done++;
  else { failed++; console.error(`  ! ${p.prefix} строка не вернулась (правка не применилась)`); }
}
console.log(`[APPLY] записано ${done}, ошибок ${failed}, план ${plan.length}`);
process.exit(failed ? 1 : 0);
