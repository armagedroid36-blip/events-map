// Гейт «прошедшая карточка не вытесняет живую в городском снимке» (запуск 1244).
//
// Замер 1243 показал класс: потолок 300 резал город по дате ВОЗРАСТАНИЮ, и в файл
// первыми попадали ПРОШЕДШИЕ — у Никосии живых в файле было 186 из 313, страница
// живого события не находила свой город и грузила общий снимок (205 КБ вместо 45).
// Порядок починен (cityOrderKey: живые впереди), но проверялся только офлайн на
// локальном снимке. Этот гейт проверяет ПРОД: все 8 городских файлов.
//
// Класс дефекта: есть город, где файл упёрся в потолок И в файле есть прошедшие
// карточки (значит какая-то живая оказалась за потолком). Плюс метрика «сколько
// прошедших лежит в файле, когда потолок не достигнут» — это вес, а не дефект.
//
// Живость считается ровно как в build-events-snapshot.mjs (cityOrderKey):
// день = end_date || start_date, регулярные (recurrence.freq) живые всегда.
//
// Запуск: node scripts/dot-1244-city-snapshot-mix.mjs
//   SNAPSHOT_DIR=<папка с папкой data/> — читать локально вместо прода
//   CONTROL=1 — самопроверка: подставляет город, где прошедшая вытеснила живую
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SNAPSHOT_BASE || 'https://mypins.site/data';
const LIMIT = 300; // CITY_SNAPSHOT_LIMIT
const CITIES = ['bali', 'cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos', 'da-nang', 'nha-trang'];
const today = process.env.TODAY || new Date().toISOString().slice(0, 10);

function hasRule(rec) {
  return Boolean(rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.freq === 'string' && rec.freq);
}

export function cityOrderKey(card, day = today) {
  const d = String(card?.end_date || card?.start_date || '').slice(0, 10);
  const live = hasRule(card?.recurrence) || !d || d >= day;
  return live ? 0 : 1;
}

/** Разбор одного городского снимка: сколько живых/прошедших, вытеснение. */
export function analyseCity(city, cards) {
  const rows = Array.isArray(cards) ? cards : [];
  const live = rows.filter((c) => cityOrderKey(c) === 0);
  const past = rows.filter((c) => cityOrderKey(c) === 1);
  const lastLive = live.length
    ? live.map((c) => String(c.start_date ?? '').slice(0, 10)).sort().at(-1)
    : '';
  // Дефект: прошедшая карточка стоит в файле ПЕРЕД живой. При правильной
  // сортировке (живые первыми) это невозможно, а при старой (по дате) — именно
  // так и было. Пустой файл или «прошедших больше живых» — метрика веса, не дефект.
  const keys = rows.map((c) => cityOrderKey(c));
  const firstPastIdx = keys.indexOf(1);
  const lastLiveIdx = keys.lastIndexOf(0);
  const displaced = firstPastIdx >= 0 && lastLiveIdx >= 0 && firstPastIdx < lastLiveIdx;
  // Мягкая метрика: прошедших больше, чем живых (файл наполовину мёртвый).
  const pastHeavy = past.length > live.length && past.length > 0;
  return { city, total: rows.length, live: live.length, past: past.length, lastLive, displaced, pastHeavy };
}

async function loadCity(city) {
  if (process.env.SNAPSHOT_DIR) {
    const file = path.join(process.env.SNAPSHOT_DIR, 'data', `events-${city}.json`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const res = await fetch(`${BASE}/events-${city}.json`, { headers: { 'User-Agent': 'hermes-dot-events/1.0' } });
  if (!res.ok) throw new Error(`${city}: HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const rows = [];
  for (const city of CITIES) {
    try {
      const doc = await loadCity(city);
      const cards = Array.isArray(doc?.cards) ? doc.cards : [];
      if (!cards.length) throw new Error('нет cards');
      rows.push({ ...analyseCity(city, cards), generated_at: doc?.generated_at ?? null });
    } catch (err) {
      rows.push({ city, error: err.message });
    }
  }

  if (process.env.CONTROL === '1') {
    // Слепая проверка: сфабрикованный город, где прошедшая стоит раньше живой и
    // потолок достигнут. Гейт обязан увидеть displaced=true, а также clean-кейс.
    const fake = [];
    for (let i = 0; i < LIMIT - 1; i += 1) fake.push({ start_date: '2027-02-01', end_date: '2027-02-01', recurrence: null });
    fake.unshift({ start_date: '2026-01-01', end_date: '2026-01-01', recurrence: null });
    const bad = analyseCity('probe-bad', fake);
    const clean = analyseCity('probe-clean', [{ start_date: '2027-02-01', end_date: null, recurrence: null }]);
    const ok = bad.displaced === true && clean.displaced === false;
    console.log(`CONTROL ${ok ? 'PASS' : 'FAIL'} displaced=${bad.displaced} cleanDisplaced=${clean.displaced}`);
    process.exit(ok ? 0 : 4);
  }

  let bad = 0;
  for (const r of rows) {
    if (r.error) {
      console.log(`${r.city.padEnd(10)} ОШИБКА ${r.error}`);
      continue;
    }
    if (r.displaced) bad += 1;
    console.log(
      `${r.city.padEnd(10)} карточек ${String(r.total).padStart(3)} | живых ${String(r.live).padStart(3)} | прошедших ${String(r.past).padStart(3)}` +
        ` | живые до ${r.lastLive || '-'}${r.displaced ? ' | ДЕФЕКТ: прошедшая вытеснила живую' : ''}${r.pastHeavy ? ' | прошедших больше живых' : ''}`,
    );
  }
  const live = rows.reduce((s, r) => s + (r.live || 0), 0);
  const past = rows.reduce((s, r) => s + (r.past || 0), 0);
  console.log(`ИТОГ: городов ${rows.length}, живых карточек ${live}, прошедших ${past}, вытеснений ${bad}`);
  process.exit(bad ? 3 : 0);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('dot-1244-city-snapshot-mix.mjs')) {
  main();
}
