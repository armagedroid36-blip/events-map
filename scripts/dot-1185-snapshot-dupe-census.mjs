// dot-1185: перепись дублей В ТОМ, ЧТО ВИДИТ ПОЛЬЗОВАТЕЛЬ (прод-снимок active-карточек).
// 0 запросов к базе. Строгие критерии: одна дата, расстояние <=400 м,
// время совпадает (или у одной пусто), >=2 общих СОДЕРЖАТЕЛЬНЫХ слова в названиях.
import { readFileSync } from 'node:fs';
import { words, STOP, FUNC, GENERIC, PLACE_STOP, distanceM, norm } from './live-dupe-key.mjs';

const argPath = process.argv.slice(2).find((x) => !x.startsWith('--'));
const SNAP = argPath || 'public/data/events.json';
const snap = JSON.parse(readFileSync(SNAP, 'utf8'));
const cards = snap.cards || [];

const isTypeOnly = (w) => STOP.has(w) || FUNC.has(w) || GENERIC.has(w) || PLACE_STOP.has(w);
// Питфол: токен города в названии склоняется/пишется латиницей («в Нячанге», «Nha Trang»),
// а city карточки — «Нячанг» ⇒ прямое сравнение промахивается и город даёт «2 общих слова».
const GEO = new Set(['nha', 'trang', 'nang', 'da', 'hoi', 'an', 'ubud', 'bali', 'canggu', 'seminyak',
  'legian', 'kuta', 'sanur', 'denpasar', 'tabanan', 'jimbaran', 'amed', 'lovina', 'sidemen',
  'limassol', 'nicosia', 'paphos', 'larnaca', 'cyprus', 'famagusta', 'protaras', 'paralimni', 'ayia', 'napa']);
const nearCity = (w, cityToks) => [...cityToks].some((c) => c.length >= 5 && (w.startsWith(c) || c.startsWith(w)));
// Тип занятия тоже не доказывает «одно событие» (йога 09:30 vs йога 11:00 в одном городе).
const TYPES = new Set(['йога', 'yoga', 'цигун', 'qigong', 'бачата', 'bachata', 'сальса', 'salsa', 'квиз', 'quiz',
  'караоке', 'karaoke', 'кинопоказ', 'лекция', 'семинар', 'тренировка', 'забег', 'турнир', 'марафон', 'класс', 'мастер']);
const hm = (t) => (t ? String(t).slice(0, 5) : null);

function commonWords(a, b) {
  const cityTok = new Set(norm(a.city).split(' ').concat(norm(b.city).split(' ')).filter(Boolean));
  const addrTok = new Set([...norm(a.address).split(' '), ...norm(b.address).split(' ')]);
  const pick = (c) => {
    const out = new Set();
    for (const al of [c.title, c.title_ru, c.title_en]) {
      if (!al) continue;
      for (const w of norm(al).split(' ')) {
        if (w.length < 4) continue;
        if (isTypeOnly(w) || TYPES.has(w) || GEO.has(w) || nearCity(w, cityTok) || addrTok.has(w)) continue;
        if (/^\d+$/.test(w)) continue;
        out.add(w);
      }
    }
    return out;
  };
  const A = pick(a), B = pick(b);
  return [...A].filter((w) => B.has(w));
}

function timeState(a, b) {
  const ta = hm(a.start_time), tb = hm(b.start_time);
  if (!ta || !tb) return 'unknown';
  return ta === tb ? 'same' : 'show';
}

function findDupes(list) {
  const byDay = new Map();
  for (const c of list) {
    if (typeof c.lat !== 'number' || typeof c.lng !== 'number' || !c.start_date) continue;
    const k = c.start_date.slice(0, 10);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(c);
  }
  const dupes = [], shows = [];
  for (const [day, arr] of byDay) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i], b = arr[j];
        const d = distanceM(a, b);
        if (d > 400) continue;
        const cw = commonWords(a, b);
        if (cw.length < 2) continue;
        const ts = timeState(a, b);
        if (ts === 'show') { shows.push({ day, a, b, d, cw }); continue; }
        dupes.push({ day, a, b, d, cw, ts });
      }
    }
  }
  return { dupes, shows };
}

// ---- КОНТРОЛЬ ----
function ctl() {
  const base = { city: 'Убуд, Бали', address: 'Jl. Raya Ubud 8', lat: -8.507, lng: 115.262, start_date: '2026-12-05', start_time: '19:30:00' };
  const cases = [
    ['копия: то же название', { ...base, id: 'c1', title: 'Кечак танец в храме Улувату' }, { ...base, id: 'c2', title: 'Кечак танец в храме Улувату' }, true],
    ['общие только типовые слова', { ...base, id: 'c3', title: 'Танцевальные представления в храме' }, { ...base, id: 'c4', title: 'Танцевальные представления в храме' }, false],
    ['разное время = два сеанса', { ...base, id: 'c5', title: 'Цирк дю Солей шоу' }, { ...base, id: 'c6', title: 'Цирк дю Солей шоу', start_time: '13:00:00' }, false],
    ['далеко: 3 км', { ...base, id: 'c7', title: 'Йога на рассвете' }, { ...base, id: 'c8', title: 'Йога на рассвете', lat: -8.534 }, false],
    ['одно общее слово', { ...base, id: 'c9', title: 'Кечак вечерний' }, { ...base, id: 'c10', title: 'Кечак огненный' }, false],
  ];
  let ok = 0;
  for (const [name, a, b, expect] of cases) {
    const { dupes } = findDupes([a, b]);
    const got = dupes.length > 0;
    const pass = got === expect;
    if (pass) ok++;
    console.log(`CTL ${pass ? 'PASS' : 'FAIL'} | ${name} | ожидали ${expect} получили ${got}`);
  }
  console.log(`КОНТРОЛЬ: ${ok}/${cases.length}`);
  return ok === cases.length;
}

if (process.argv.includes('--ctl')) {
  const ok = ctl();
  process.exit(ok ? 0 : 2);
}

console.log(`снимок ${snap.generated_at} | карточек ${cards.length}`);
const { dupes, shows } = findDupes(cards);
dupes.sort((x, y) => y.cw.length - x.cw.length);
console.log(`\nДУБЛЬ-КАНДИДАТЫ (дата+<=400м+время совпало/пусто+>=2 слова): ${dupes.length}`);
for (const p of dupes) {
  console.log(`\n[${p.cw.length} слов: ${p.cw.join(',')}] ${p.day} ${p.a.start_time || '—'} ${Math.round(p.d)}м ts=${p.ts}`);
  console.log(`  A ${p.a.id.slice(0, 8)} «${p.a.title_ru || p.a.title}» | ${p.a.city} | ${p.a.address}`);
  console.log(`  B ${p.b.id.slice(0, 8)} «${p.b.title_ru || p.b.title}» | ${p.b.city} | ${p.b.address}`);
}
console.log(`\nПОКАЗЫ ОДНОГО ДНЯ (разное время, НЕ дубль по умолчанию): ${shows.length}`);
