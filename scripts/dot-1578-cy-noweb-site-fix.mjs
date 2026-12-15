#!/usr/bin/env node
// Запуск 1578 (16.12.2026): 20 живых кипрских карточек без website (снимок прода 15.12).
// У 8 из них в ленте Cyprus Now есть СВОЯ запись на ту же дату и ту же площадку
// (сверено запросом ?q=<название>, локальная дата = start_at + 2 ч, площадка совпала):
//   382f32b4 Golden Boy|NT Live 22.01.2027 20:00 Rialto        -> golden-boy-nt-live-2027-01-22
//   0cd541eb Οικογένεια Άνταμς 02.02.2027 20:30 Pattihio        -> οικογένεια-άνταμς-2027-02-02
//   7ef56cc0 Ο Τζάκ και η Φασολιά 06.02.2027 11:00 Pattihio     -> ο-τζάκ-και-η-φασολιά-2027-02-06
//   ca7b6d87 Μια Νύχτα στον παράδεισο 06.02.2027 20:30 Pattihio -> μια-νύκτα-στον-παράδεισο-…-2027-02-06
//   9681be3f Μια Νύχτα στον παράδεισο 07.02.2027 20:30 Pattihio -> μια-νύκτα-στον-παράδεισο-…-2027-02-07
//   9df476c2 Ο Τζάκ και η Φασολιά 07.02.2027 11:00 Pattihio     -> ο-τζάκ-και-η-φασολιά-2027-02-07
//   35b31167 Μια Νύκτα στον παράδεισο 08.02.2027 20:30 Pattihio -> μια-νύκτα-στον-παράδεισο-…-2027-02-08
//   a8458395 Rock opera “1984” 10.02.2027 19:30 Pattihio        -> rock-opera-1984-2027-02-10
// Правило (skill, 25.10): «один url — две карточки» тут не грозит: у каждой карточки своя
// дневная запись ленты (своя дата). Остальные 12 карточек без website (ноябрь–декабрь 2026,
// прошедшие) в ленте CN по названию не нашлись — их не трогаем.
// Использование: node --env-file=.env scripts/dot-1578-cy-noweb-site-fix.mjs        (DRY по снапшоту)
//                APPLY=1 node --env-file=.env scripts/dot-1578-cy-noweb-site-fix.mjs (PATCH в базу)
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const URL_ = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;
const BASE = 'https://cyprusnow.app/event/';

export const TARGETS = [
  { prefix: '382f32b4', date: '2027-01-22', time: '20:00:00', token: 'golden boy', slug: 'golden-boy-nt-live-2027-01-22' },
  { prefix: '0cd541eb', date: '2027-02-02', time: '20:30:00', token: 'άνταμς', slug: 'οικογένεια-άνταμς-2027-02-02' },
  { prefix: '7ef56cc0', date: '2027-02-06', time: '11:00:00', token: 'φασολιά', slug: 'ο-τζάκ-και-η-φασολιά-2027-02-06' },
  { prefix: 'ca7b6d87', date: '2027-02-06', time: '20:30:00', token: 'παράδεισο', slug: 'μια-νύκτα-στον-παράδεισο-χειμερινή-περιοδεία-στη-λεμεσό-2027-02-06' },
  { prefix: '9681be3f', date: '2027-02-07', time: '20:30:00', token: 'παράδεισο', slug: 'μια-νύκτα-στον-παράδεισο-χειμερινή-περιοδεία-στη-λεμεσό-2027-02-07' },
  { prefix: '9df476c2', date: '2027-02-07', time: '11:00:00', token: 'φασολιά', slug: 'ο-τζάκ-και-η-φασολιά-2027-02-07' },
  { prefix: '35b31167', date: '2027-02-08', time: '20:30:00', token: 'παράδεισο', slug: 'μια-νύκτα-στον-παράδεισο-χειμερινή-περιοδεία-στη-λεμεσό-2027-02-08' },
  { prefix: 'a8458395', date: '2027-02-10', time: '19:30:00', token: '1984', slug: 'rock-opera-1984-2027-02-10' },
];

const low = (s) => String(s || '').toLowerCase();

export function planFor(cards) {
  const plan = []; const skip = [];
  for (const t of TARGETS) {
    const c = cards.find((x) => String(x.id || '').startsWith(t.prefix));
    if (!c) { skip.push(`${t.prefix}: карточка не найдена`); continue; }
    const why = [];
    if ((c.website || '').trim()) why.push(`website уже есть: ${c.website}`);
    if (c.start_date !== t.date) why.push(`start_date ${c.start_date} != ${t.date}`);
    if (c.start_time && c.start_time !== t.time) why.push(`start_time ${c.start_time} != ${t.time}`);
    const ttl = `${c.title || ''} ${c.title_ru || ''} ${c.title_en || ''}`;
    if (!low(ttl).includes(low(t.token))) why.push(`название не содержит «${t.token}»: ${c.title}`);
    if (!String(c.city || '').startsWith('Лимасол')) why.push(`city ${c.city}`);
    if (why.length) { skip.push(`${t.prefix}: ${why.join('; ')}`); continue; }
    plan.push({ id: c.id, prefix: t.prefix, slug: t.slug, website: BASE + t.slug, title: c.title });
  }
  return { plan, skip };
}

async function main() {
  let cards;
  if (!APPLY) {
    const snap = process.env.SNAP || 'public/data/events-full.json';
    const j = JSON.parse(fs.readFileSync(snap, 'utf8'));
    cards = (j.cards || j.events || j).filter((c) => !((c.website || '').trim()));
  } else {
    if (!URL_ || !KEY) { console.error('нет SUPABASE_URL/SUPABASE_SERVICE_ROLE'); process.exit(2); }
    const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
    const r = await fetch(`${URL_}/rest/v1/events?status=eq.active&or=(website.is.null,website.eq.)&select=id,title,title_ru,title_en,website,city,start_date,start_time,status`, { headers: H });
    const rows = await r.json();
    if (r.status !== 200 || !Array.isArray(rows)) { console.error(`чтение не удалось (${r.status}):`, JSON.stringify(rows).slice(0, 300)); process.exit(3); }
    cards = rows;
  }
  if (CONTROL) { const c = cards.find((x) => String(x.id || '').startsWith('382f32b4')); if (c) c.start_date = '2027-01-23'; }
  const { plan, skip } = planFor(cards);
  console.log(`DRY=${!APPLY} план ${plan.length}/${TARGETS.length}`);
  for (const p of plan) console.log(`  + ${p.prefix} «${p.title}» → ${p.website}`);
  for (const s of skip) console.log(`  - SKIP ${s}`);
  if (!APPLY) process.exit(CONTROL ? 0 : (plan.length ? 0 : 1));
  if (!plan.length) { console.log('нечего применять'); process.exit(0); }
  const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  let ok = 0;
  for (const p of plan) {
    const r = await fetch(`${URL_}/rest/v1/events?id=eq.${p.id}&status=eq.active&or=(website.is.null,website.eq.)`, {
      method: 'PATCH', headers: H, body: JSON.stringify({ website: p.website }),
    });
    const j = await r.json();
    if (r.ok && Array.isArray(j) && j.length === 1 && j[0].website === p.website) { ok++; console.log(`  PATCH ok ${p.prefix}`); }
    else console.error(`  PATCH FAIL ${p.prefix}: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  }
  console.log(`Готово: ${ok}/${plan.length}`);
  process.exit(ok === plan.length ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
