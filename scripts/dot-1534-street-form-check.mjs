// Юнит 1534: короткая уличная форма запроса к Nominatim для TG-карточек.
// Запуск: COLLECT_TG_NO_RUN=1 node scripts/dot-1534-street-form-check.mjs
// CONTROL=1 — портит форму (убирает город), юнит обязан упасть.
process.env.COLLECT_TG_NO_RUN = '1';
const CONTROL = process.env.CONTROL === '1';
let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

const { streetQuery, latinAddr } = await import('./collect-tg.mjs');

// 1) чистые кейсы разбора
const cases = [
  ['CCCP COFFEE HỒNG BÀNG, 112 Đ. Hồng Bàng, Tân Tiến, Nha Trang', '112 Đ. Hồng Bàng, Нячанг'],
  ['Vandana gastropub, 11 Đặng Tất, Vĩnh Hải, Bắc Nha Trang, Khánh Hòa, Вьетнам', '11 Đặng Tất, Нячанг'],
  ['Dope Studio, 67 Bùi Thiện Ngộ, Khu Đô Thị VCN, Nam Nha Trang', '67 Bùi Thiện Ngộ, Нячанг'],
];
for (const [addr, expect] of cases) {
  const got = streetQuery(addr, 'Нячанг');
  const want = CONTROL ? expect.replace(', Нячанг', '') : expect;
  t(`streetQuery: ${addr.slice(0, 28)}…`, got === want, `"${got}"`);
}

// 2) отрицательные кейсы: без номера дома / без города форма не строится
t('нет номера дома → пусто', streetQuery('Кафе Prime, Центр', 'Нячанг') === '');
t('нет города → пусто', streetQuery('112 Đ. Hồng Bàng, Nha Trang', '') === '');
t('пустой адрес → пусто', streetQuery('', 'Нячанг') === '');
t('кириллица в адресе не мешает найти улицу', /^\d+\s/.test(streetQuery('Кафе, 27 Đ. Số 7, Нячанг', 'Нячанг')));

// 3) живой Nominatim: форма действительно находит улицу в нужном городе
const UA = 'hermes-dot-events/1.0 (mypins.site)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function nom(q) {
  const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=vn&q=${encodeURIComponent(q)}`;
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
  if (!r.ok) return null;
  const j = await r.json();
  return j.length ? { lat: +j[0].lat, lng: +j[0].lon, name: j[0].display_name } : null;
}
const NT = [12.2388, 109.1967];
const km = (a, b, c, d) => {
  const R = 6371, k = Math.PI / 180;
  const h = Math.sin(((c - a) * k) / 2) ** 2 + Math.cos(a * k) * Math.cos(c * k) * Math.sin(((d - b) * k) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
for (const addr of ['CCCP COFFEE HỒNG BÀNG, 112 Đ. Hồng Bàng, Tân Tiến, Nha Trang', 'Dope Studio, 67 Bùi Thiện Ngộ, Khu Đô Thị VCN, Nam Nha Trang']) {
  const q = streetQuery(addr, 'Нячанг');
  const r = CONTROL ? null : await nom(q);
  const d = r ? km(NT[0], NT[1], r.lat, r.lng) : -1;
  t(`живой Nominatim: ${q.slice(0, 22)}…`, !!r && d > 0.3 && d < 6, r ? `${r.lat},${r.lng} ${d.toFixed(2)} км — ${r.name.slice(0, 40)}` : 'нет ответа');
  await sleep(1600);
}

console.log(`\nИТОГ: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
process.exit(fail ? 1 : 0);
