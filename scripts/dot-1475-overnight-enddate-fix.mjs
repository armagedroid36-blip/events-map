#!/usr/bin/env node
// Ремонт единственной живой карточки с «ночным» концом, у которой не проставлен
// end_date (run 1475, замер по снимку прода 12.12.2026: живых 585).
//
// Класс: start_time 23:00, end_time 04:00, end_date = NULL. Источник (Cyprus Now,
// запись delerium…-2026-12-26) даёт время окончания 04:00, то есть вечер ПЕРЕХОДИТ
// на следующие сутки. Пустой end_date заставляет карточку/JSON-LD считать конец
// этим же днём (occurrenceEnd не знает, к какому дню относится 04:00 без даты,
// а endDate-фолбэк печатает sd T23:59:59) — фактический конец 27.12 04:00 теряется.
//
// Замер по всей витрине: end_time без start_time 0; end_date < start_date 0;
// end_time < start_time при end_date в тот же день / пустом — РОВНО 1 карточка.
//
// Арбитр: поля самой записи источника (start_time 23:00:00, end_time 04:00:00,
// website cyprusnow.app/event/delirium-chamber-x-maze-pres-caravel-xmas-special-2026-12-26).
//
// Режимы: DRY (по умолчанию) / APPLY=1 / SNAPSHOT=file / CONTROL=1
import { readFileSync } from 'node:fs';

const SNAP = process.env.SNAPSHOT || '';
const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';

const TARGETS = [
  {
    id: '40453f4f-96fb-48e5-bbfb-aec6fd6e6edd',
    prefix: '40453f4f',
    title: 'Delirium Chamber x Maze pres. Caravel',
    website: 'https://cyprusnow.app/event/delirium-chamber-x-maze-pres-caravel-xmas-special-2026-12-26',
    start: '2026-12-26',
    startTime: '23:00:00',
    endTime: '04:00:00',
    endDate: '2026-12-27',
    why: 'концерт 23:00–04:00 переходит на следующее утро; конец 27.12',
  },
];
const CONTROL_TARGET = {
  id: '00000000-dead-beef-0000-000000000000',
  prefix: '00000000',
  title: 'CONTROL: ночной конец без совпадения времени',
  website: 'https://example.invalid/control',
  start: '2026-12-26',
  startTime: '10:00:00',
  endTime: '12:00:00',
  endDate: '2026-12-27',
  why: 'контроль',
};

const norm = (t) => (t ? String(t).trim().slice(0, 8) : '');

function gate(card, t) {
  if (!card) return 'нет карточки в снимке';
  if (card.status && card.status !== 'active') return `status=${card.status}`;
  if (norm(card.start_time) !== norm(t.startTime)) return `start_time=${card.start_time}`;
  if (norm(card.end_time) !== norm(t.endTime)) return `end_time=${card.end_time}`;
  if ((card.end_date || null) !== null) return `end_date уже ${card.end_date}`;
  if ((card.start_date || '') !== t.start) return `start_date=${card.start_date}`;
  if (t.website && (card.website || '') !== t.website) return `website=${card.website}`;
  if (!String(card.title || '').includes(t.title)) return `title=${card.title}`;
  return null;
}

const targets = CONTROL ? [...TARGETS, CONTROL_TARGET] : [...TARGETS];

let cards;
if (SNAP) {
  const d = JSON.parse(readFileSync(SNAP, 'utf8'));
  cards = Array.isArray(d) ? d : d.cards;
} else {
  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE;
  if (!url || !key) { console.error('нет ключей (SUPABASE_URL / SUPABASE_SERVICE_ROLE)'); process.exit(1); }
  const db = createClient(url, key, { auth: { persistSession: false } });
  cards = [];
  for (let off = 0; off < 6000; off += 60) {
    const { data, error } = await db.from('events').select('id,status,title,website,start_date,start_time,end_time,end_date').eq('status', 'active').order('start_date', { ascending: true }).order('id', { ascending: true }).range(off, off + 59);
    if (error) { console.error('ошибка чтения:', error.message); process.exit(1); }
    cards.push(...data);
    if (data.length < 60) break;
  }
}

const byPrefix = new Map();
for (const c of cards) byPrefix.set(String(c.id).slice(0, 8), c);

const plan = [];
let skipped = 0;
for (const t of targets) {
  const card = byPrefix.get(t.prefix) || cards.find((c) => c.id === t.id);
  const why = gate(card, t);
  if (why) { console.log(`SKIP ${t.prefix} — ${why}`); skipped++; continue; }
  plan.push({ t, card });
}
console.log(`Снимок: ${cards.length} карточек, цели: ${targets.length}, в плане: ${plan.length}, пропущено: ${skipped}`);
for (const p of plan) console.log(`  ${p.t.prefix} end_date ${p.card.end_date || 'NULL'} -> ${p.t.endDate} (${p.t.why})`);

if (CONTROL) {
  const ok = plan.every((p) => p.t.prefix !== CONTROL_TARGET.prefix);
  console.log(ok && skipped >= 1 ? 'CONTROL PASS' : 'CONTROL FAIL');
  if (!ok) process.exit(2);
}

if (!APPLY) { console.log('DRY: правок не делала (APPLY=1 для записи)'); process.exit(0); }
if (!plan.length) { console.log('APPLY: план пуст'); process.exit(0); }

const { createClient } = await import('@supabase/supabase-js');
const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE;
const db = createClient(url, key, { auth: { persistSession: false } });
let done = 0;
for (const p of plan) {
  const { data, error } = await db.from('events').update({ end_date: p.t.endDate }).eq('id', p.t.id).eq('status', 'active').select('id,end_date');
  if (error) { console.log(`ОШИБКА ${p.t.prefix}: ${error.message}`); continue; }
  if (!data || !data.length) { console.log(`ОШИБКА ${p.t.prefix}: 0 строк`); continue; }
  console.log(`OK ${p.t.prefix} end_date=${data[0].end_date}`);
  done++;
}
console.log(`Готово: применено ${done} из ${plan.length}`);
if (done !== plan.length) process.exit(3);
