/**
 * Юнит dot-1256: сущности HTML в тексте данных снимаются до экранирования.
 *
 * Зачем: 04.12.2026 на проде печаталось «&amp;amp;» (/en/event/001191c4…) и
 * «&amp;#8217;» (/event/89d6e890…) — сущность источника приезжала в базу и
 * экранировалась второй раз. Лечение: decodeEntities() на входе витрины.
 *
 * Контроль CONTROL=1 подменяет декодер на «ничего не делает» — тест обязан
 * покраснеть, иначе он слепой.
 */
import { decodeEntities, decodeEventEntities } from './html-entities.mjs';

const CONTROL = process.env.CONTROL === '1';
const dec = CONTROL ? (s) => s : decodeEntities;

const cases = [
  // [вход, ожидаемое, что это]
  ['Rock &amp; Roll', 'Rock & Roll', 'название события с & (очередь dot-1243: «&amp;» в title)'],
  ['Don&#8217;t Stop', 'Don\u2019t Stop', 'числовая сущность кавычки (карточка 89d6e890 на проде)'],
  ['Caf&eacute; &laquo;Nuit&raquo;', 'Caf\u00e9 \u00abNuit\u00bb', 'именованные: e-acute в НЕподдержке → остаётся, кавычки снимаются'],
  ['A &amp;amp; B', 'A & B', 'двойное кодирование снимается циклом'],
  ['&lt;Событие&gt; &amp; ещё', '<Событие> & ещё', 'угловые скобки (текст, не разметка)'],
  ['AT&T и 100% за $5', 'AT&T и 100% за $5', 'сырой & без сущности не трогаем'],
  ['&unknownentity; текст', '&unknownentity; текст', 'неизвестная сущность остаётся как есть'],
  ['', '', 'пустая строка'],
];

let fail = 0;
for (const [input, expected, why] of cases) {
  const got = dec(input);
  if (got !== expected) {
    fail += 1;
    if (!CONTROL) {
      console.log(`FAIL: ${why}\n  вход:  ${JSON.stringify(input)}\n  ждали: ${JSON.stringify(expected)}\n  вышло: ${JSON.stringify(got)}`);
    }
  }
}

// decodeEventEntities чистит только текстовые поля, остальные не трогает.
const row = {
  id: '89d6e890-0000-0000-0000-000000000000',
  title: 'Jim&#8217;s Bar &amp; Grill',
  title_ru: 'Бар Джима',
  address: 'Jalan Raya &amp; No.5',
  description: null,
  price: 100,
  lat: -8.5,
};
const fixed = CONTROL ? row : decodeEventEntities(row);
const fieldsOk =
  fixed.title === (CONTROL ? row.title : 'Jim\u2019s Bar & Grill') &&
  fixed.address === (CONTROL ? row.address : 'Jalan Raya & No.5') &&
  fixed.title_ru === row.title_ru &&
  fixed.price === 100 &&
  fixed.lat === -8.5 &&
  fixed.description === null;
if (!fieldsOk) {
  fail += 1;
  console.log(`FAIL: decodeEventEntities сломал поля: ${JSON.stringify({ title: fixed.title, address: fixed.address, price: fixed.price })}`);
}

const total = cases.length + 1;
if (CONTROL) {
  // Контроль: декодер «выключен», тест ОБЯЗАН покраснеть. Иначе он слепой.
  if (fail > 0) console.log(`КОНТРОЛЬ dot-1256: PASS (декодер выключен → провалов ${fail} из ${total})`);
  else console.log('КОНТРОЛЬ dot-1256: FAIL — тест слепой, выключенный декодер его не ломает');
  process.exit(fail > 0 ? 0 : 4);
}
if (fail === 0) console.log(`ЮНИТ dot-1256: ${total}/${total} PASS`);
else console.log(`ЮНИТ dot-1256: провалов ${fail} из ${total}`);
process.exit(fail === 0 ? 0 : 1);
