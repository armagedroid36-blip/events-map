// Юнит 1458: узел Offer в JSON-LD страницы события выводится ТОЛЬКО при
// известной валюте (без price/priceCurrency Offer неполный по правилам Google
// Rich Results -> предупреждение «Missing field price» и нет rich-результата).
// Отсутствие offers у Event допустимо: обязательные поля — name/startDate/location.
//
// Запуск: SEO_NO_RUN=1 node scripts/dot-1458-offer-currency-check.mjs
import { eventJsonLd } from './seo-prerender.mjs';

let ok = 0, fail = 0;
const chk = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
// eventJsonLd возвращает блок с @graph (Event + BreadcrumbList) — узел берём из графа
const node = (ld) => {
  const g = Array.isArray(ld?.['@graph']) ? ld['@graph'] : [ld];
  return g.find((n) => n && n['@type'] === 'Event') || null;
};

const base = {
  title: 'Тестовый концерт',
  title_ru: 'Тестовый концерт',
  description: 'Описание тестового события для проверки разметки.',
  start_date: '2027-01-15',
  start_time: '19:00:00',
  end_time: '21:00:00',
  city: 'Лимасол, Кипр',
  address: 'Markideio Theatre, Paphos',
  lat: 34.77,
  lng: 32.42,
  country: 'cyprus',
  website: 'https://example.com/event',
};

// 1. Известная валюта -> Offer с ценой и валютой
const withCur = node(eventJsonLd({ ...base, price: 15, currency: 'EUR' }, 'https://mypins.site/event/x/', 'ru'));
chk('EUR: Event-узел есть', !!withCur);
chk('EUR: offers есть', !!(withCur && withCur.offers));
chk('EUR: price = 15', withCur?.offers?.price === 15, JSON.stringify(withCur?.offers));
chk('EUR: priceCurrency = EUR', withCur?.offers?.priceCurrency === 'EUR');

// 2. Валюта строчными -> верхний регистр
const lower = node(eventJsonLd({ ...base, price: 0, currency: 'vnd' }, 'https://mypins.site/event/y/', 'ru'));
chk('vnd -> VND, price 0', lower?.offers?.price === 0 && lower?.offers?.priceCurrency === 'VND',
  JSON.stringify(lower?.offers));

// 3. Валюта неизвестна -> узла offers НЕТ (раньше был неполный Offer с availability)
const noCur = node(eventJsonLd({ ...base, price: 0, currency: '' }, 'https://mypins.site/event/z/', 'ru'));
chk('нет валюты: Event есть', !!noCur);
chk('нет валюты: offers отсутствует', !!noCur && !('offers' in noCur), JSON.stringify(noCur?.offers));

// 4. currency null -> тоже без offers
const nullCur = node(eventJsonLd({ ...base, price: 20, currency: null }, 'https://mypins.site/event/w/', 'ru'));
chk('currency null: offers отсутствует', !!nullCur && !('offers' in nullCur));

// 5. Архивная «снято с афиши» (removed) -> offers нет даже с валютой
const removed = node(eventJsonLd({ ...base, price: 15, currency: 'EUR' }, 'https://mypins.site/event/r/', 'ru', null, 'removed'));
chk('removed: Event есть', !!removed);
chk('removed: offers отсутствует', !!removed && !('offers' in removed));

// 6. Прошедшее (past) -> узла Event нет вовсе
const pastLd = eventJsonLd({ ...base, price: 15, currency: 'EUR' }, 'https://mypins.site/event/p/', 'ru', null, 'past');
chk('past: Event не выводится', node(pastLd) === null);
chk('past: граф не пуст', Array.isArray(pastLd?.['@graph']) && pastLd['@graph'].length >= 1);

// 7. Обязательные поля активной страницы на месте (правка их не сломала)
chk('active: name/startDate/location есть',
  !!withCur?.name && !!withCur?.startDate && !!withCur?.location);
chk('active: image из photos[0]', !!node(eventJsonLd(
  { ...base, photos: ['/data/photos/x/cover-800.webp'], price: 15, currency: 'EUR' },
  'https://mypins.site/event/x/', 'ru'))?.image);
chk('active: location.name и geo', !!withCur?.location?.name && !!withCur?.location?.geo);

// 8. CONTROL: EN-версия без валюты тоже без offers
const en = node(eventJsonLd({ ...base, price: 0, currency: '' }, 'https://mypins.site/en/event/z/', 'en'));
chk('CONTROL EN без валюты: offers отсутствует', !!en && !('offers' in en));

console.log(`\nИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
