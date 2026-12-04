// Юнит: текст-заглушка «Venue: … Address: … Start: …» не должна становиться
// meta description страницы события (1263). Запуск: node scripts/dot-1263-stub-text-check.mjs
// CONTROL=1 — заглушка «разрешена» (предикат выключен), тест обязан провалиться.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { isFactsPlaceholder, eventDescriptionRu } from './seo-prerender.mjs';

const CONTROL = process.env.CONTROL === '1';
const isStub = (t) => (CONTROL ? false : isFactsPlaceholder(t));

let fail = 0;
const cases = [
  ['Venue: The Yoga Barn. Address: Ubud. Start: 15:00', true],
  ['Место проведения: The Yoga Barn. Адрес: Убуд. Начало: 15:00', true],
  ['Venue: Samadi Yoga. Address: Jalan Padang Linjong 39, Canggu. Organizer: Samadi', true],
  ['Venue: Wild Art Bali. Address: Jl. Munduk Catu, Canggu. Organizer: Wild Art. Start: 11:00', true],
  ['Место проведения: Pangolin Kids Club. Адрес: Jl. Labuansait Jl. Pantai Cemongkak, Pecatu', true],
  ['Приходите на утреннюю йогу у бассейна, ведущая Аня. Коврики есть.', false],
  ['A night of live jazz with the Bali Quartet, doors at 19:00.', false],
  ['', false],
  ['Venue: The Yoga Barn', false],
];
for (const [text, want] of cases) {
  const got = isStub(text);
  if (got !== want) {
    fail += 1;
    console.log(`FAIL: «${text.slice(0, 50)}» ждали ${want}, получили ${got}`);
  }
}

// Реальные данные: все заглушки кэша обязаны опознаваться, реальный текст — нет.
const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync('scripts/data/event-texts.json.gz')).toString('utf8'));
const recs = Object.values(raw);
let stubs = 0;
let missed = 0;
let realChecked = 0;
let falsePos = 0;
for (const r of recs) {
  for (const d of [r.d_ru, r.d_en]) {
    if (!d) continue;
    const looksStub = /^(venue|место проведения)\s*:/i.test(d.trim());
    if (looksStub) {
      stubs += 1;
      if (!isStub(d)) {
        missed += 1;
        if (missed <= 3) console.log(`MISS: «${d.slice(0, 70)}»`);
      }
    } else {
      realChecked += 1;
      if (isStub(d)) {
        falsePos += 1;
        if (falsePos <= 3) console.log(`FALSE-POS: «${d.slice(0, 70)}»`);
      }
    }
  }
}

// Приёмка описания RU-страницы: у заглушки meta description не начинается с «Место проведения».
const ev = {
  id: '001191c4', title_ru: 'Настрой своё тело и спину', title_en: 'Adjust Your Body & Spine',
  city: 'Убуд, Бали', start_date: '2026-12-15', start_time: '15:00', address: 'The Yoga Barn',
  currency: 'idr', price: 150000,
};
const res = eventDescriptionRu(ev, 'Место проведения: The Yoga Barn. Адрес: Убуд. Начало: 15:00', 'йога');
if (/^(Venue|Место проведения)\s*:/i.test(res.description)) {
  fail += 1;
  console.log(`FAIL: meta description всё ещё заглушка: «${res.description.slice(0, 60)}»`);
} else {
  console.log(`OK description: «${res.description.slice(0, 90)}…» (${res.description.length})`);
}

console.log(`ЗАГЛУШКИ: ${stubs}, пропущено ${missed}; реальных текстов ${realChecked}, ложных ${falsePos}`);
console.log(fail === 0 && missed === 0 && falsePos === 0 ? 'КОНТРОЛЬ: PASS' : `ПРОВАЛОВ: ${fail + missed + falsePos}`);
process.exit(fail === 0 && missed === 0 && falsePos === 0 ? 0 : 4);
