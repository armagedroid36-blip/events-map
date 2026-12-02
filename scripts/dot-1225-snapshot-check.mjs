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

// ДОПУСК на задержку GitHub (замер 02.12.2026 по 13 расписным прогонам rebuild-pages):
// слот приходит позже расписания на 7.4 ч в медиане, 7.7 ч в среднем, максимум 11.6 ч.
// Поэтому «снимок старше слота» в первые 12 ч — НЕ дефект, а штатная доставка слота;
// дефект — только если слот ждёт дольше 12 ч и снимок его так и не покрыл.
let SLOT_GRACE_H = 12;
function slotState(nowTs, slotTs, genTs) {
  const served = Number.isFinite(genTs) && genTs >= slotTs;
  const lagH = Number.isFinite(genTs) ? (slotTs - genTs) / 36e5 : NaN;   // насколько снимок старше слота
  const waitH = (nowTs - slotTs) / 36e5;                                 // сколько слот уже ждёт
  return { served, lagH, waitH, pending: !served && waitH <= SLOT_GRACE_H };
}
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
  // Контроль допуска: слот ждёт 3 ч / 11 ч — это доставка GitHub (не дефект);
  // 13 ч — уже дефект; снимок новее слота — обслужен. CONTROL=1 обнуляет допуск,
  // и тогда случаи «в пределах допуска» обязаны покраснеть (иначе контроль слепой).
  if (process.env.CONTROL === '1') SLOT_GRACE_H = 0;
  const S = Date.UTC(2026, 11, 2, 17, 50, 0);
  const graceCases = [
    ['ждал 3 ч, снимок старше слота на 3 ч', S + 3 * 36e5, S - 3 * 36e5, true],
    ['ждал 11 ч, снимок старше на 1 ч', S + 11 * 36e5, S - 1 * 36e5, true],
    ['ждал 13 ч, снимок старше на 1 ч', S + 13 * 36e5, S - 1 * 36e5, false],
    ['снимок новее слота на 1 ч', S + 13 * 36e5, S + 1 * 36e5, 'served'],
    ['generated_at не читается', S + 3 * 36e5, NaN, true],
  ];
  for (const [name, nowTs, genTs, exp] of graceCases) {
    const st = slotState(nowTs, S, genTs);
    const got = st.served ? 'served' : st.pending;
    // Ожидание НЕ подстраивается под режим: с обнулённым допуском случаи
    // «в пределах допуска» обязаны упасть — это и есть проверка, что тест не слепой.
    const ok = got === exp;
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} допуск: ${name} → ${got}${ok ? '' : ' (ожидалось ' + exp + ')'}`);
  }
  console.log(`SLOT_TEST: ${cases.length + graceCases.length - bad}/${cases.length + graceCases.length}${process.env.CONTROL === '1' ? ' (CONTROL: допуск обнулён, «в допуске» краснеют — контроль не слепой)' : ''}`);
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
    // Дрейф снимка: карточки, чья дата уже прошла, а карточка живёт в снимке как предстоящая.
    // Серии (recurrence) не в счёт — у них прошедшая стартовая дата законна.
    const today = new Date(now + 3 * 36e5).toISOString().slice(0, 10); // МСК
    const hasRec = (c) => c.recurrence && typeof c.recurrence === 'object' && Object.keys(c.recurrence).length > 0;
    const drift = cards.filter((c) => c.start_date && c.start_date < today && !hasRec(c)).length;
    console.log(`  дрейф: ${drift} карточек с прошедшей датой без повтора (фронт отсеивает завершённые сам, так что это мера возраста снимка, а не список того, что видит пользователь)`);
    const genTs = gen ? Date.parse(gen) : NaN;
    const st = slotState(now, slot.getTime(), genTs);
    console.log(`  слот ${st.served ? 'обслужен снимком'
      : st.pending ? `ждёт доставки GitHub (${st.waitH.toFixed(1)} ч из допуска ${SLOT_GRACE_H} ч; снимок старше слота на ${Number.isFinite(st.lagH) ? st.lagH.toFixed(1) : '—'} ч)`
      : `НЕ обслужен (ждёт ${st.waitH.toFixed(1)} ч > допуска ${SLOT_GRACE_H} ч${Number.isFinite(st.lagH) ? `, снимок старше на ${st.lagH.toFixed(1)} ч` : ''})`}`);
    if (meta.degraded === true) { console.log(`  ВЕРДИКТ ${f}: ДЕГРАДИРОВАН (нет части полей — снимок собран из fallback)`); if (code === 0) code = 3; }
    else if (Number.isFinite(ageH) && ageH > maxAgeH) { console.log(`  ВЕРДИКТ ${f}: УСТАРЕЛ (${ageH.toFixed(1)} ч > ${maxAgeH} ч) — нужен dispatch rebuild-pages.yml`); if (code === 0) code = 4; }
    else if (!st.served && !st.pending) { console.log(`  ВЕРДИКТ ${f}: слот не обслужен ДОЛЬШЕ ДОПУСКА — ждать нечего, диспатчить rebuild-pages.yml`); if (code === 0) code = 6; }
    else if (st.pending) console.log(`  ВЕРДИКТ ${f}: OK (полный; слот в пределах наблюдённой задержки GitHub — до 11.6 ч, дефекта нет)`);
    else console.log(`  ВЕРДИКТ ${f}: OK (полный, свежий, слот обслужен)`);
  } catch (e) {
    console.log(`${f}: ОШИБКА ${e.message}`);
    if (code === 0) code = 5;
  }
}

console.log(`\nИтог: ${code === 0 ? 'снимки полные и свежие' : 'есть проблемы (код ' + code + ')'}`);
process.exit(code);
