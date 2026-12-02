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
    if (meta.degraded === true) { console.log(`  ВЕРДИКТ ${f}: ДЕГРАДИРОВАН (нет части полей — снимок собран из fallback)`); if (code === 0) code = 3; }
    else if (Number.isFinite(ageH) && ageH > maxAgeH) { console.log(`  ВЕРДИКТ ${f}: УСТАРЕЛ (${ageH.toFixed(1)} ч > ${maxAgeH} ч) — нужен dispatch rebuild-pages.yml`); if (code === 0) code = 4; }
    else console.log(`  ВЕРДИКТ ${f}: OK (полный, свежий)`);
  } catch (e) {
    console.log(`${f}: ОШИБКА ${e.message}`);
    if (code === 0) code = 5;
  }
}

console.log(`\nИтог: ${code === 0 ? 'снимки полные и свежие' : 'есть проблемы (код ' + code + ')'}`);
process.exit(code);
