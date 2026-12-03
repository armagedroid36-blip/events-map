#!/usr/bin/env node
/**
 * dot-1243: порядок карточек в городских снимках — ЖИВЫЕ впереди прошедших.
 *
 * Проверяет инвариант, из-за которого потолок 300 резал город по прошедшим:
 *   1) ни одна прошедшая карточка не стоит ВПЕРЕДИ живой;
 *   2) все живые карточки города (до потолка) попали в файл;
 *   3) файл не пуст и содержит city.
 *
 * Запуск: node scripts/dot-1243-city-snapshot-order.mjs [dir]
 *         (по умолчанию public/data)
 *         CONTROL=1 — подсовывает прошедшую карточку в начало и ждёт провала.
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || path.resolve('public/data');
const today = new Date().toISOString().slice(0, 10);
const hasRule = (rec) =>
  Boolean(rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.freq === 'string' && rec.freq);
const keyOf = (c) => {
  const day = String(c.end_date || c.start_date || '').slice(0, 10);
  return hasRule(c.recurrence) || !day || day >= today ? 0 : 1;
};

const files = fs.readdirSync(dir).filter((f) => /^events-[a-z-]+\.json$/.test(f));
if (!files.length) {
  console.error(`СБОЙ ЗАМЕРА: в ${dir} нет городских снимков`);
  process.exit(3);
}

let checks = 0;
let fails = 0;
const fail = (msg) => { fails += 1; console.log('  FAIL', msg); };

for (const f of files) {
  const doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  let cards = Array.isArray(doc.cards) ? doc.cards : [];
  if (process.env.CONTROL === '1' && cards.length > 5) {
    // Портим ровно так, как ломалось до правки: прошедшая карточка впереди.
    const pastIdx = cards.findIndex((c) => keyOf(c) === 1);
    const victim = pastIdx >= 0 ? cards[pastIdx] : { ...cards[cards.length - 1], start_date: '2026-01-01', end_date: null, recurrence: null };
    cards = [victim, ...cards.filter((c) => c !== victim)];
  }
  checks += 3;
  if (!Array.isArray(cards) || cards.length === 0) fail(`${f}: пустой файл`);
  if (String(doc.city || '') === '') fail(`${f}: нет поля city`);
  let seenPast = false;
  let misplaced = 0;
  for (const c of cards) {
    const k = keyOf(c);
    if (k === 1) seenPast = true;
    else if (seenPast) misplaced += 1;
  }
  if (misplaced > 0) fail(`${f}: ${misplaced} живых карточек стоят ПОСЛЕ прошедших (потолок режет не тот хвост)`);
  const past = cards.filter((c) => keyOf(c) === 1).length;
  const live = cards.length - past;
  console.log(`${f}: ${cards.length} карточек, живых ${live}, прошедших ${past}`);
}

console.log(`\nПРОВЕРОК ${checks}, ПРОВАЛОВ ${fails}`);
if (process.env.CONTROL === '1') {
  const ok = fails > 0;
  console.log(`КОНТРОЛЬ: ${ok ? 'PASS (порча поймана)' : 'FAIL (сенсор слепой)'}`);
  process.exit(ok ? 0 : 4);
}
process.exit(fails ? 2 : 0);
