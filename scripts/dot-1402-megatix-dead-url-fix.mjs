#!/usr/bin/env node
// Ремонт класса «живая карточка ведёт на СНЯТУЮ страницу источника» (run 1402).
// Полная перепроверка всех 692 уникальных ссылок живых карточек (снимок прода
// 2026-12-09, 703 живых): non-200 17, из них 16 — анти-бот хосты (t.me ×15,
// facebook ×1), реально мёртвая ровно одна:
//   2624ba7f Smoke & Spice Christmas (Убуд, 24.12 17:00) —
//     https://megatix.co.id/events/smoke-spice-christmas-ORYn → 404 (HEAD и GET,
//     напрямую и через прокси). Арбитр: https://megatix.co.id/events/smoke-spice-christmas
//     → 200, 17 311 Б, <link rel="canonical" href="https://megatix.co.id/events/smoke-spice-christmas" />,
//     на странице «Monkey Forest» и «ORYn» ⇒ это та же площадка, слаг источника
//     с суффиксом «-ORYn» битый. Карточку не архивируем — событие живое.
//
// Режимы:
//   (по умолчанию) DRY — печатает план, ничего не пишет
//   APPLY=1        — PATCH events.website для живых карточек (status=eq.active, приёмка по строке)
//   SNAPSHOT=file  — план по локальному снимку events-full.json без запросов к базе
//   CONTROL=1      — подмешивает цель с НЕ тем старым адресом; она должна быть отклонена
import { readFileSync } from 'node:fs';

const SNAP = process.env.SNAPSHOT || '';
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const today = new Date().toISOString().slice(0, 10);

const TARGETS = [
  {
    id: '2624ba7f-ee45-4bd0-b02a-542f071870f4',
    old: 'https://megatix.co.id/events/smoke-spice-christmas-ORYn',
    next: 'https://megatix.co.id/events/smoke-spice-christmas',
    why: 'битый слаг -ORYn (404) → каноническая страница 200, canonical self',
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
  targets = targets.concat([{ ...TARGETS[0], old: 'https://example.com/not-the-old-page', why: 'CONTROL' }]);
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

console.log(`[dead-url] целей: ${targets.length}, к правке: ${plan.length}`);
console.log(`[dead-url] отклонено: нет в снимке ${rejected.notInSnapshot}, не живая ${rejected.notLive}, старый адрес не совпал ${rejected.websiteMismatch}, тот же адрес ${rejected.sameUrl}`);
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
