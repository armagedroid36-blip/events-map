// Юнит фильтра «товар-бронь — не событие» (isBookingProduct, collect-megatix.mjs). Класс 1761.
// Запуск: DRY_RUN=1 node --env-file=.env scripts/dot-megatix-booking-check.mjs
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const mod = await import(pathToFileURL(path.resolve('scripts/collect-megatix.mjs')).href);
const isBookingProduct = mod.isBookingProduct;
if (typeof isBookingProduct !== 'function') { console.error('нет экспорта isBookingProduct'); process.exit(1); }

const cases = [
  // [описание, вход, ожидание]
  ['Ku De Ta daybed (реальный кейс 1757)', {
    title: 'Ku De Ta', venueName: 'Ku De Ta', startDate: '2026-12-24', endDate: '2028-01-01',
    hasDescription: false, url: 'https://megatix.co.id/events/ku-de-ta-daybed',
  }, true],
  ['Та же бронь без слова в слаге (окно >60 дн + название=площадка)', {
    title: 'Ku De Ta', venueName: 'Ku De Ta', startDate: '2026-12-24', endDate: '2028-01-01',
    hasDescription: false, url: 'https://megatix.co.id/events/ku-de-ta',
  }, true],
  ['Лежак с текстом на странице — всё равно бронь (слаг)', {
    title: 'Sunset Lounger', venueName: 'Beach Club', startDate: '2026-12-24', endDate: '2028-01-01',
    hasDescription: true, url: 'https://megatix.co.id/events/sunset-day-bed',
  }, true],
  ['Ночное событие KYO (название=площадка, окно 0 дней)', {
    title: 'KYO', venueName: 'KYO', startDate: '2027-01-10', endDate: '2027-01-10',
    hasDescription: false, url: 'https://megatix.co.id/events/kyo',
  }, false],
  ['Событие с описанием и длинным окном (фестиваль)', {
    title: 'Bali Yoga Festival', venueName: 'Bali Yoga Festival', startDate: '2027-01-10', endDate: '2027-01-12',
    hasDescription: true, url: 'https://megatix.co.id/events/bali-yoga-festival',
  }, false],
  ['Нормальное событие «Shady Pig» с текстом', {
    title: 'Shady Pig Thu', venueName: 'The Shady Pig', startDate: '2026-12-24', endDate: '2026-12-24',
    hasDescription: true, url: 'https://megatix.co.id/events/shady-pig-thu',
  }, false],
  ['Название != площадка, без описания, окно 100 дней — не бронь по имени', {
    title: 'Secret Event', venueName: 'Some Club', startDate: '2027-01-10', endDate: '2027-04-20',
    hasDescription: false, url: 'https://megatix.co.id/events/secret-event',
  }, false],
  ['Слаг «day pass» без описания', {
    title: 'Adventure Park', venueName: 'Adventure Park', startDate: '2027-01-10', endDate: '2027-01-10',
    hasDescription: false, url: 'https://megatix.co.id/events/adventure-day-pass',
  }, true],
];

let ok = 0;
for (const [name, input, want] of cases) {
  const got = isBookingProduct(input);
  const pass = got === want;
  if (pass) ok++;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name} → ${got} (ждали ${want})`);
}

// Живая приёмка на сохранённой странице брони (если файл на месте): parseEventLd + pageDescription.
const saved = path.join(process.env.LOCALAPPDATA || '', 'Temp', 'dot1757', 'ku-de-ta-daybed.html');
try {
  const html = readFileSync(saved, 'utf8');
  const name = (html.match(/"name":\s*"([^"]+)"/) || [])[1];
  const endDate = (html.match(/"endDate":\s*"([^"]+)"/) || [])[1];
  const startDate = (html.match(/"startDate":\s*"([^"]+)"/) || [])[1];
  const locName = (html.match(/"location":[\s\S]{0,200}?"name":\s*"([^"]+)"/) || [])[1];
  const page = mod.pageDescription(html);
  const got = isBookingProduct({
    title: name, venueName: locName, startDate: String(startDate || '').slice(0, 10),
    endDate: String(endDate || '').slice(0, 10), hasDescription: Boolean(page),
    url: 'https://megatix.co.id/events/ku-de-ta-daybed',
  });
  const pass = got === true;
  if (pass) ok++;
  console.log(`${pass ? 'OK  ' : 'FAIL'} живые данные ku-de-ta-daybed: name=${name}, loc=${locName}, ${startDate}→${endDate}, pageDesc=${page ? page.length : 0} → ${got}`);
} catch (e) {
  console.log(`SKIP живая приёмка (нет файла): ${e.message}`);
}

const total = cases.length + 1;
console.log(`ИТОГ: ${ok}/${total}`);
process.exit(0);
