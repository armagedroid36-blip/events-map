// dot-1225: приёмка СВЕЖЕСТИ снимка витрины после снятия квоты.
// Зачем: сбор можно диспатчить в любой час, а rebuild-pages по расписанию только в 05:10Z/17:50Z —
// значит свежие данные из базы доедут до сайта лишь на следующем расписном rebuild (до 11 ч задержки).
// Этот скрипт читает ОБА снимка с прода и говорит, свежий ли он, полный ли (degraded), и есть ли описания/фото.
// Режимы: (по умолчанию) отчёт + exit 0 если полный и свежий, 3 если degraded, 4 если устарел.
//          MAX_AGE_H=12 — допустимый возраст снимка в часах.
const BASE = 'https://mypins.site/data/';
const FILES = ['events.json', 'events-full.json'];
const maxAgeH = Number(process.env.MAX_AGE_H || 12);
const now = Date.now();
let code = 0;

// Свежесть судить по СЛОТУ расписания rebuild-pages (.github/workflows/rebuild-pages.yml:
// cron '10 5 * * *' и '50 17 * * *'), а не только по возрасту: GitHub отдаёт пропущенный
// слот спустя часы, поэтому снимок 5 ч может быть штатным результатом отложенного слота,
// а снимок 3 ч — не обслуженным свежим слотом (урок сторожа 12.10).
const SLOTS_UTC = [[5, 10], [17, 50]];
function lastRebuildSlot(ts) {
  const d = new Date(ts);
  const cands = [];
  for (let back = 0; back <= 1; back++) {
    for (const [h, m] of SLOTS_UTC) {
      const s = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back, h, m, 0));
      if (s.getTime() <= ts) cands.push(s);
    }
  }
  return cands.sort((a, b) => b - a)[0];
}
const slot = lastRebuildSlot(now);
console.log(`последний слот rebuild-pages: ${slot.toISOString()} (05:10Z/17:50Z)`);
// Контроль арифметики слотов: SLOT_TEST=1 (иначе «слот обслужен» ничего не значит).
if (process.env.SLOT_TEST === '1') {
  const cases = [
    ['2026-12-02T03:00:00Z', '2026-12-01T17:50:00.000Z'],
    ['2026-12-02T05:09:00Z', '2026-12-01T17:50:00.000Z'],
    ['2026-12-02T05:10:00Z', '2026-12-02T05:10:00.000Z'],
    ['2026-12-02T14:38:00Z', '2026-12-02T05:10:00.000Z'],
    ['2026-12-02T17:50:00Z', '2026-12-02T17:50:00.000Z'],
    ['2026-12-02T23:59:00Z', '2026-12-02T17:50:00.000Z'],
    ['2026-12-01T00:05:00Z', '2026-11-30T17:50:00.000Z'],
  ];
  let bad = 0;
  for (const [ts, exp] of cases) {
    const got = lastRebuildSlot(Date.parse(ts)).toISOString();
    const ok = got === exp;
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${ts} → ${got}${ok ? '' : ' (ожидалось ' + exp + ')'}`);
  }
  console.log(`SLOT_TEST: ${cases.length - bad}/${cases.length}`);
  process.exit(bad ? 1 : 0);
}

const get = async (u) => {
  const r = await fetch(u, { headers: { 'cache-control': 'no-cache' } });
  if (!r.ok) throw new Error(`${u} → HTTP ${r.status}`);
  return r.json();
};

for (const f of FILES) {
  try {
    const d = await get(BASE + f);
    const cards = d.cards || d.events || d.items || [];
    const gen = d.generated_at || d.generatedAt || '';
    const ageH = gen ? (now - Date.parse(gen)) / 36e5 : NaN;
    const meta = d.meta || {};
    const withDesc = cards.filter((c) => (c.description || '').trim().length > 0).length;
    const withPhotos = cards.filter((c) => Array.isArray(c.photos) ? c.photos.length : !!(c.photo_url || c.image)).length;
      console.log(
      `${f}: карточек ${cards.length}, generated_at ${gen || '—'}, возраст ${Number.isFinite(ageH) ? ageH.toFixed(1) + ' ч' : '—'}, ` +
        `degraded=${meta.degraded ?? '—'}, with_description ${withDesc}, with_photos ${withPhotos}`
      );
    const genTs = gen ? Date.parse(gen) : NaN;
    const slotServed = Number.isFinite(genTs) && genTs >= slot.getTime();
    const slotLagH = Number.isFinite(genTs) ? (slot.getTime() - genTs) / 36e5 : NaN;
    console.log(`  слот ${slotServed ? 'обслужен снимком' : 'НЕ обслужен' + (Number.isFinite(slotLagH) ? ` (снимок старше слота на ${slotLagH.toFixed(1)} ч)` : '')}`);
    if (meta.degraded === true) { console.log(`  ВЕРДИКТ ${f}: ДЕГРАДИРОВАН (нет части полей — снимок собран из fallback)`); if (code === 0) code = 3; }
    else if (Number.isFinite(ageH) && ageH > maxAgeH) { console.log(`  ВЕРДИКТ ${f}: УСТАРЕЛ (${ageH.toFixed(1)} ч > ${maxAgeH} ч) — нужен dispatch rebuild-pages.yml`); if (code === 0) code = 4; }
    else if (!slotServed) { console.log(`  ВЕРДИКТ ${f}: слот не обслужен — сверить runs rebuild-pages.yml (GitHub задерживает schedule; дефект только если прогон слота уже завершился без нового generated_at)`); if (code === 0) code = 6; }
    else console.log(`  ВЕРДИКТ ${f}: OK (полный, свежий, слот обслужен)`);
  } catch (e) {
    console.log(`${f}: ОШИБКА ${e.message}`);
    if (code === 0) code = 5;
  }
}

console.log(`\nИтог: ${code === 0 ? 'снимки полные и свежие' : 'есть проблемы (код ' + code + ')'}`);
process.exit(code);
