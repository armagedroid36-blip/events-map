// Юнит 1536: уличная форма запроса не должна уводить пин в соседний город,
// и не должна принимать служебные «улицы» («1st floor»).
// Фикстуры — реальные ответы Nominatim, снятые 14.12.2026 на 22 адресах Дананга.
import assert from 'node:assert';
import { streetQuery, kmBetween, STREET_MAX_KM } from './collect-tg.mjs';

const DA_NANG = { lat: 16.058954, lng: 108.219484 };
let ok = 0, fail = 0;
const t = (name, fn) => { try { fn(); ok += 1; console.log(`  ok   ${name}`); } catch (e) { fail += 1; console.log(`  FAIL ${name}: ${e.message}`); } };

// --- streetQuery: разбор адреса
t('номер + улица + город разбирается', () => {
  assert.equal(streetQuery('CCCP COFFEE, 112 Đ. Hồng Bàng, Khu đô thị Hà Quang 2, Нячанг', 'Нячанг'), '112 Đ. Hồng Bàng, Нячанг');
});
t('служебная «1st floor» не считается улицей', () => {
  assert.equal(streetQuery('Prime Space, 1st floor, Дананг', 'Дананг'), '');
});
t('«2 bedrooms» не улица', () => {
  assert.equal(streetQuery('Апартаменты, 2 bedrooms, sea view, Дананг', 'Дананг'), '');
});
t('без номера дома пусто', () => {
  assert.equal(streetQuery('кафе SeaShell, An Hải, Дананг', 'Дананг'), '');
});
t('кириллица в адресе не мешает улице', () => {
  assert.equal(streetQuery('Отель, 30 Tran Phu, Дананг', 'Дананг'), '30 Tran Phu, Дананг');
});
t('без города пусто (город обязателен)', () => {
  assert.equal(streetQuery('112 Đ. Hồng Bàng', ''), '');
});

// --- гейт расстояния: реальные ответы геокодера (пары адрес → точка)
const FIXTURE = [
  ['30 Tran Phu', 16.06501, 108.22352, true],     // 0.80 км — внутри Дананга
  ['31 Phạm Cự Lượng', 16.05612, 108.23717, true], // 1.92 км
  ['128 Đ. Lê Văn Hiến', 16.02234, 108.25203, true], // 5.35 км
  ['35 Chế Lan Viên', 15.88996, 108.32255, false], // 21.8 км — та же улица в Хойане
  ['155 Phan Châu Trinh', 15.87848, 108.32727, false], // 23.1 км — Хойан
  ['82/3 Trần Khánh Dư', 15.58679, 108.47381, false],  // 59.1 км — Бантхач
  ['01 Mỹ An 3', 15.89222, 108.17577, false], // 19.1 км — мост в Дьенбане
];
for (const [addr, lat, lng, accept] of FIXTURE) {
  t(`гейт 12 км: «${addr}» ${accept ? 'принят' : 'отброшен'}`, () => {
    const d = kmBetween({ lat, lng }, DA_NANG);
    assert.equal(d <= STREET_MAX_KM, accept, `дистанция ${d.toFixed(1)} км`);
  });
}

// --- CONTROL: гейт не слепой — с порогом 60 км все «далёкие» проходят
t('CONTROL: широкий порог пропускает все фикстуры (гейт действительно режет)', () => {
  const far = FIXTURE.filter(([, lat, lng]) => kmBetween({ lat, lng }, DA_NANG) > STREET_MAX_KM);
  assert.equal(far.length, 4);
  assert.ok(far.every(([, lat, lng]) => kmBetween({ lat, lng }, DA_NANG) <= 60));
});

console.log(`ИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
