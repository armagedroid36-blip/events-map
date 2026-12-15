#!/usr/bin/env node
/**
 * dot-1557: агрегат гастрольного тура «Χίλια Χέρια / A Thousand Hands» (замер 1555).
 * Лента Cyprus Now держит ОДНУ запись на весь тур (multiDay 12.12→03.02, days:54, series_count 1,
 * venue = 4 города, venue_lat/lng = центроид Никосии), поэтому на сайте две карточки-агрегата:
 *   974bc37c «A Thousand Hands» — Пафос, адрес «THOC Building, Пафос», пин Markideio
 *            (34.7781598,32.4232334), даты 12.12→03.02 20:00 — печатает «событие на 53 дня в Пафосе»;
 *   a48be439 «Χίλια Χέρια: Θεατρική Παράσταση 2026» — Никосия, адрес «Λευκωσία, Λεμεσός, Αμμόχωστος, Πάφος»,
 *            пин = центроид Никосии 35.1855659,33.3822764, 12.12→03.02 20:00–20:30.
 * Арбитр — программа тура в HTML страницы записи Cyprus Now (снята в 1555, 456 КБ):
 *   Лимасол Rialto 08.01 20:30 (отдельная карточка уже есть), Αμμόχωστος/Сотира 13.01,
 *   Пафос Markideio 15.01 20:30, Ларнака Г. Лукуrgos 03.02.
 *
 * Лечение: 974bc37c → показ в Пафосе 15.01 20:30 (end_date = start_date; город/адрес/пин не трогать —
 * адрес входит в ключ дедупа, Markideio — подтверждённый пин). a48be439 → archived + auto_review
 * reject/duplicate: это агрегат-сводка тура без своей площадки (пин-центроид), канон по Лимасолу —
 * отдельная карточка, по Пафосу — 974bc37c.
 *
 * Режимы:
 *   (по умолчанию) DRY по снимку public/data/events.json — печатает план;
 *   APPLY=1 — PATCH (start_date/end_date/start_time и archived+auto_review);
 *   CONTROL=1 — портит ожидаемые даты: план обязан отклонить ВСЕ цели.
 */
import fs from 'node:fs';
import path from 'node:path';
import { selectAll } from './db-rows.mjs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT || path.join(process.cwd(), 'public', 'data', 'events.json');

const SHOW = {
  prefix: '974bc37c',
  expectTitle: 'Thousand Hands',
  expectCity: 'Пафос',
  expectAddress: 'THOC',
  from: { start_date: '2026-12-12', end_date: '2027-02-03', start_time: '20:00:00' },
  to: { start_date: '2027-01-15', end_date: '2027-01-15', start_time: '20:30:00' },
  why: 'программа тура на странице записи CN: Пафос, Markideio 15.01 20:30 (Лимасол Rialto 08.01, Сотира 13.01, Ларнака 03.02)',
};

const AGG = {
  prefix: 'a48be439',
  expectTitle: 'Χίλια Χέρια',
  expectCity: 'Никосия',
  expectAddress: 'Λεμεσός',
  from: { start_date: '2026-12-12', end_date: '2027-02-03' },
  note: 'агрегат-сводка тура «Χίλια Χέρια» (4 города в адресе, пин-центроид Никосии, окно 12.12→03.02); канон: показ Пафоса 15.01 — карточка 974bc37c, Лимасол 08.01 — отдельная карточка',
};

async function loadCards() {
  if (APPLY) {
    const rows = await selectAll('events', 'id,status,title,title_ru,city,address,start_date,end_date,start_time,website');
    return rows.filter((r) => r.status === 'active' || String(r.id).startsWith(AGG.prefix));
  }
  const raw = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  return raw.cards || raw;
}

const cards = await loadCards();
let planned = 0, skipped = 0, applied = 0;

function check(card, t, withStatus) {
  const from = CONTROL ? { ...t.from, start_date: '2026-12-31' } : t.from;
  const problems = [];
  if (withStatus && card.status !== 'active') problems.push('status=' + card.status);
  if (!String(card.title || '').includes(t.expectTitle)) problems.push('title=' + card.title);
  if (!String(card.city || '').startsWith(t.expectCity)) problems.push('city=' + card.city);
  if (!String(card.address || '').includes(t.expectAddress)) problems.push('address=' + card.address);
  if (String(card.start_date) !== from.start_date) problems.push('start_date=' + card.start_date);
  if (String(card.end_date) !== from.end_date) problems.push('end_date=' + card.end_date);
  if (from.start_time && String(card.start_time) !== from.start_time) problems.push('start_time=' + card.start_time);
  return problems;
}

// --- 1) показ в Пафосе: даты и время ---
{
  const card = cards.find((c) => String(c.id).startsWith(SHOW.prefix));
  if (!card) { skipped++; console.log(`SKIP ${SHOW.prefix} — карточки нет в наборе`); }
  else {
    const problems = check(card, SHOW, APPLY);
    if (problems.length) { skipped++; console.log(`SKIP ${SHOW.prefix} — ${problems.join('; ')}`); }
    else {
      planned++;
      const to = SHOW.to;
      console.log(`ПЛАН ${SHOW.prefix} ${card.city} | ${card.start_date}→${card.end_date} ${card.start_time} => ${to.start_date} ${to.start_time} | ${SHOW.why}`);
      if (APPLY) {
        const { error } = await (await import('@supabase/supabase-js')).createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE)
          .from('events').update({ start_date: to.start_date, end_date: to.end_date, start_time: to.start_time }).eq('id', card.id);
        if (error) { skipped++; console.log(`ОШИБКА записи ${SHOW.prefix} — ${error.message}`); }
        else { applied++; console.log(`ЗАПИСАНО ${SHOW.prefix} — проверь перечитыванием`); }
      }
    }
  }
}

// --- 2) агрегат тура: archived + auto_review reject/duplicate ---
{
  const card = cards.find((c) => String(c.id).startsWith(AGG.prefix));
  if (!card) { skipped++; console.log(`SKIP ${AGG.prefix} — карточки нет в наборе`); }
  else {
    const problems = check(card, AGG, APPLY);
    if (problems.length) { skipped++; console.log(`SKIP ${AGG.prefix} — ${problems.join('; ')}`); }
    else {
      planned++;
      console.log(`ПЛАН ${AGG.prefix} archived/duplicate | ${card.title} | ${card.city} ${card.start_date}→${card.end_date} | ${AGG.note}`);
      if (APPLY && !CONTROL) {
        const { error } = await (await import('@supabase/supabase-js')).createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE)
          .from('events').update({ status: 'archived', auto_review: { verdict: 'reject', reason: 'duplicate', reviewer: 'dot-1557', note: AGG.note } }).eq('id', card.id);
        if (error) { skipped++; console.log(`ОШИБКА записи ${AGG.prefix} — ${error.message}`); }
        else { applied++; console.log(`ЗАПИСАНО ${AGG.prefix} — archived, проверь перечитыванием`); }
      }
    }
  }
}

console.log(`ИТОГО: план ${planned}, пропущено ${skipped}${APPLY ? `, применено ${applied}` : ' (DRY)'}${CONTROL ? ' [CONTROL]' : ''}`);
