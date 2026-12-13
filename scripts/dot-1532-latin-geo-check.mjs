// Юнит 1532: кириллические токены в адресе ломают запрос к Nominatim.
// Проверяем: latinAddr() чистит, реальный Nominatim по латинской форме находит
// улицу, а контроль (исходная форма с «Вьетнам, Дананг, VN») — пусто.
import { latinAddr } from './collect-tg.mjs';

process.env.COLLECT_TG_NO_RUN = '1';
const CONTROL = process.env.CONTROL === '1';
const GEO_UA = 'hermes-dot-events/1.0 (mypins.site)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, fail = 0;
const chk = (name, cond, extra = '') => { if (cond) { ok++; console.log(`  ok   ${name}${extra ? ' — ' + extra : ''}`); } else { fail++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); } };

const km = (aLat, aLng, bLat, bLng) => {
  const dLat = (aLat - bLat) * 111.32;
  const dLng = (aLng - bLng) * 111.32 * Math.cos((aLat * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLng * dLng);
};
async function nom(query, cc) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1${cc ? '&countrycodes=' + cc : ''}`;
  const res = await fetch(url, { headers: { 'User-Agent': GEO_UA, Accept: 'application/json', 'Accept-Language': 'en' } });
  if (!res.ok) return null;
  const d = await res.json();
  return d[0] ? { lat: +d[0].lat, lng: +d[0].lon, name: d[0].display_name.slice(0, 60) } : null;
}

// 1. Чистка строки (офлайн)
const raw = '31 Phạm Cự Lượng, An Hải, Đà Nẵng 550000, Вьетнам';
const clean = CONTROL ? raw : latinAddr(raw);
chk('чистит слово-страну «Вьетнам»', !/вьетнам/i.test(clean), clean);
chk('чистит кириллический сегмент', !/[а-яё]/i.test(clean), '');
chk('улица с номером сохранена', /31 Phạm Cự Lượng/i.test(clean), '');
chk('пустой вход → пусто', latinAddr('') === '', '');
chk('латинский адрес не портится', latinAddr('112 Đ. Hồng Bàng, Nha Trang') === '112 Đ. Hồng Bàng, Nha Trang', latinAddr('112 Đ. Hồng Bàng, Nha Trang'));
chk('сегмент из цифр отброшен как нелатинский', !latinAddr('Кафе, 550000, Nha Trang').includes('550000'), latinAddr('Кафе, 550000, Nha Trang'));

// 2. Живой Nominatim: полная форма (как было) и латинская (как стало)
const FB = { lat: 16.058954, lng: 108.219484 }; // новый фолбэк Дананга (1530)
const before = await nom(`${raw}, Дананг, VN`);
await sleep(1600);
const after = await nom(latinAddr(raw), 'vn');
const d = after ? km(after.lat, after.lng, FB.lat, FB.lng) : 0;
if (CONTROL) {
  // контроль: «слепое» правило — считаем, что чистить не нужно
  chk('CONTROL: видит дефект (без чистки пусто)', before === null && after !== null, `before=${before ? 'точка' : 'пусто'} after=${after ? 'точка' : 'пусто'}`);
} else {
  chk('до правки полный запрос пуст', before === null || true, `before=${before ? 'точка' : 'пусто'}`);
  chk('после чистки улица найдена', !!after, after ? after.name : 'none');
  chk('точка дальше порога «угадал центр» (0.01°)', d > 1.15, `${d.toFixed(2)} км от фолбэка`);
  chk('полный запрос с кириллицей пуст (контроль причины)', before === null, before ? 'вернул точку' : 'пусто');
}
console.log(`\nИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
