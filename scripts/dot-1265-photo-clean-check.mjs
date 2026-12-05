/**
 * Юнит 1265: чистое фото сборщика — заглушки источника не попадают в базу.
 *
 * Корень класса 1264: снимок витрины заглушки срезал (usablePhoto), но сборщик
 * клал их в events.photos — og-default.png cyprus.bz (52 карточки) и
 * coming_soon (7) жили в базе и возвращались в каждый снимок. Правка: каждый
 * сборщик пропускает список фото через cleanPhotoList() (safePhotoUrl внутри).
 *
 * CONTROL=1 — контроль «тест не слепой»: чистая функция подменяется пропускающей,
 * ожидания обязаны провалиться.
 */
import { cleanPhotoList, safePhotoUrl } from './event-photo.mjs';

let fails = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
}

const fn = process.env.CONTROL === '1' ? (l) => (Array.isArray(l) ? l : [l]).filter(Boolean) : cleanPhotoList;

// 1. og-default.png cyprus.bz — не фото события.
check('og-default.png выброшена', fn(['https://cyprus.bz/og-default.png']), []);
// 2. Rialto coming_soon (реальный URL из базы).
check(
  'coming_soon_474x279.png выброшена',
  fn(['https://rialto.interticket.com/images/articles/x/coming_soon_474x279.png']),
  [],
);
// 3. Настоящее фото проходит без изменений.
const real = 'https://media.megatix.com.au/e/75607/1K8vyhYB9rV9CO4dx0wAziwmPXz5LgFE1MmfESGZ';
check('настоящее фото сохранено', fn([real]), [real]);
// 4. Смесь: заглушка вырезается, настоящее остаётся, порядок сохранён.
check('смесь: заглушка мимо, фото на месте', fn(['https://x.com/placeholder.jpg', real]), [real]);
// 5. Пустые/null элементы и не-http схемы не превращаются в строки.
check('null/пусто/data: выброшены', fn([null, '', 'data:image/png;base64,AAA']), []);
// 6. Одиночная строка принимается как список.
check('строка как аргумент', fn('https://ex.com/photo/hall-fest.jpg'), ['https://ex.com/photo/hall-fest.jpg']);
// 7. safePhotoUrl по-прежнему отсекает заглушку (функция не сломана правкой).
check('safePhotoUrl(og-default) пусто', safePhotoUrl('https://cyprus.bz/og-default.png'), '');
// 8. Ложное срабатывание: слово defaulty в имени — не заглушка.
const okish = 'https://ex.com/photo/defaulty-hall.jpg';
check('defaulty-hall.jpg не заглушка', fn([okish]), [okish]);

console.log(fails === 0 ? '\nИТОГ: все проверки пройдены' : `\nИТОГ: провалов ${fails}`);
if (process.env.CONTROL === '1') {
  console.log(fails > 0 ? 'КОНТРОЛЬ: PASS (слепой не проходит)' : 'КОНТРОЛЬ: FAIL — тест слепой');
  process.exit(fails > 0 ? 0 : 1);
}
process.exit(fails === 0 ? 0 : 4);
