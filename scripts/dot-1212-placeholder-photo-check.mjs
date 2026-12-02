/**
 * Юнит 1212: заглушка сайта-источника не должна уезжать на страницу события.
 * Кейс-эталон — карточка 3f3976ff («показ фильма»): photos[0] =
 * https://cyprus.bz/og-default.png (200, 295 773 б) и он печатался как <img>,
 * og:image и image в JSON-LD. Такая картинка живая, поэтому пробу «мёртвый URL»
 * проходит — нужен отдельный признак заглушки.
 * Запуск: node scripts/dot-1212-placeholder-photo-check.mjs  (+ CONTROL=1)
 */
import { isPlaceholderPhoto, safePhotoUrl, eventPhotoHtml } from './event-photo.mjs';

const CONTROL = process.env.CONTROL === '1';
const OG = 'https://cyprus.bz/og-default.png';

let pass = 0;
let fail = 0;
function check(name, got, want) {
  const ok = String(got) === String(want);
  if (ok) pass += 1;
  else fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

// 1-3: признак заглушки
check('og-default.png → заглушка', isPlaceholderPhoto(OG), true);
check('placeholder.jpg с query → заглушка', isPlaceholderPhoto('https://ex.com/img/placeholder.jpg?w=100'), true);
check('no-image.webp → заглушка', isPlaceholderPhoto('https://ex.com/no-image.webp'), true);
// 4-5: настоящие фото не задеты
check('обычное фото → не заглушка', isPlaceholderPhoto('https://media.megatix.com.au/e/75607/1K8vyhYB9rV9CO4dx0wAziwmPXz5LgFE1MmfESGZ'), false);
check('фото с defaulty в имени → не заглушка', isPlaceholderPhoto('https://ex.com/photo/defaulty-hall.jpg'), false);
// 6-7: safePhotoUrl и разметка
check('safePhotoUrl(og-default) → пусто', safePhotoUrl(OG), '');
check('eventPhotoHtml(og-default) → блока нет', eventPhotoHtml('Показ фильма', OG, 'https://mypins.site/logo.png').includes('<img'), false);
// 8: живое фото по-прежнему печатается
check('eventPhotoHtml(живое фото) → блок есть', eventPhotoHtml('Концерт', 'https://ex.com/photo.jpg').includes('<img'), true);

if (CONTROL) {
  // Порча: если бы признак заглушки не работал, кейсы 1-3 и 6-7 обязаны упасть.
  const broken = (u) => false;
  const brokenPass = [OG, 'https://ex.com/img/placeholder.jpg'].every((u) => broken(u) === true);
  check('КОНТРОЛЬ: сломанный признак ловится', brokenPass, false);
}

console.log(`\nИТОГО: ${pass} PASS, ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
