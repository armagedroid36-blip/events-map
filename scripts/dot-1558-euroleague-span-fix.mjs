#!/usr/bin/env node
/**
 * dot-1558: «Games In Cyprus: Евролига с Maccabi Rapyd Tel Aviv» (d2fb6776) — серия из ДВУХ матчей
 * сведена в один месячный интервал: карточка стоит «12.11 → 15.12, 21:05, Лимасол» (33 дня),
 * то есть печатает событие на месяц вперёд.
 *
 * Арбитр — запись ленты Cyprus Now (замер 1558, GET /api/events?q=Games In Cyprus):
 *   slug maccabi-rapyd-tel-aviv-euroleague-games-in-cyprus-2026-2026-11-12-2026-12-15
 *   start_at 2026-12-15T18:55Z (= 20:55 местного, UTC+2), end_at null,
 *   series_count 2, series_first 2026-11-12T19:05Z (= 21:05 местного), series_last 2026-12-15T18:55Z,
 *   multiDay: null, venue «Spyros Kyprianou Sports Centre» 34.714629,32.998579 (пин карточки
 *   34.7138602,32.999103 — в 100 м, не трогаем).
 * То есть матчей два, а не 33 дня: 12.11 21:05 и 15.12 20:55. Первый уже прошёл, живой остаток —
 * матч 15.12 20:55. Лечение: start_date = end_date = 2026-12-15, start_time 20:55.
 * Город/адрес/пин не трогаем (адрес входит в ключ дедупа).
 *
 * Режимы:
 *   (по умолчанию) DRY по снимку public/data/events.json — печатает план;
 *   APPLY=1 — PATCH; CONTROL=1 — портит ожидаемые даты, план обязан отклонить цель.
 */
import fs from 'node:fs';
import path from 'node:path';
import { selectAll } from './db-rows.mjs';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT || path.join(process.cwd(), 'public', 'data', 'events.json');

const TARGET = {
  prefix: 'd2fb6776',
  expectTitle: 'Games In Cyprus',
  expectCity: 'Лимасол',
  expectAddress: 'Spyros Kyprianou',
  from: { start_date: '2026-11-12', end_date: '2026-12-15', start_time: '21:05:00' },
  to: { start_date: '2026-12-15', end_date: '2026-12-15', start_time: '20:55:00' },
  why: 'запись CN maccabi-rapyd-tel-aviv-euroleague-games-in-cyprus-2026-…: series_count 2, series_first 12.11T19:05Z, series_last 15.12T18:55Z, end_at null, multiDay null => два матча, живой — 15.12 20:55 местного',
};

async function loadCards() {
  if (APPLY) {
    const rows = await selectAll('events', 'id,status,title,title_ru,city,address,start_date,end_date,start_time,website');
    return rows.filter((r) => r.status === 'active' || String(r.id).startsWith(TARGET.prefix));
  }
  const raw = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  return raw.cards || raw;
}

const cards = await loadCards();
let planned = 0, skipped = 0, applied = 0;

function check(card, withStatus) {
  const from = CONTROL ? { ...TARGET.from, start_date: '2026-12-31' } : TARGET.from;
  const problems = [];
  if (withStatus && card.status !== 'active') problems.push('status=' + card.status);
  if (!String(card.title || '').includes(TARGET.expectTitle)) problems.push('title=' + card.title);
  if (!String(card.city || '').startsWith(TARGET.expectCity)) problems.push('city=' + card.city);
  if (!String(card.address || '').includes(TARGET.expectAddress)) problems.push('address=' + card.address);
  if (String(card.start_date) !== from.start_date) problems.push('start_date=' + card.start_date);
  if (String(card.end_date) !== from.end_date) problems.push('end_date=' + card.end_date);
  if (String(card.start_time) !== from.start_time) problems.push('start_time=' + card.start_time);
  return problems;
}

{
  const card = cards.find((c) => String(c.id).startsWith(TARGET.prefix));
  if (!card) { skipped++; console.log(`SKIP ${TARGET.prefix} — карточки нет в наборе`); }
  else {
    const problems = check(card, APPLY);
    if (problems.length) { skipped++; console.log(`SKIP ${TARGET.prefix} — ${problems.join('; ')}`); }
    else {
      planned++;
      const to = TARGET.to;
      console.log(`ПЛАН ${TARGET.prefix} ${card.city} | ${card.start_date}→${card.end_date} ${card.start_time} => ${to.start_date} ${to.start_time} | ${TARGET.why}`);
      if (APPLY && !CONTROL) {
        const { error } = await (await import('@supabase/supabase-js')).createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE)
          .from('events').update({ start_date: to.start_date, end_date: to.end_date, start_time: to.start_time }).eq('id', card.id);
        if (error) { skipped++; console.log(`ОШИБКА записи ${TARGET.prefix} — ${error.message}`); }
        else { applied++; console.log(`ЗАПИСАНО ${TARGET.prefix} — проверь перечитыванием`); }
      }
    }
  }
}

console.log(`ИТОГО: план ${planned}, пропущено ${skipped}${APPLY ? `, применено ${applied}` : ' (DRY)'}${CONTROL ? ' [CONTROL]' : ''}`);
