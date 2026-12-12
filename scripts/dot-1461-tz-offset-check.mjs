// Юнит 1461: JSON-LD startDate/endDate несут СМЕЩЕНИЕ часового пояса карточки.
// Без offset «2027-01-24T20:30» неоднозначен (UTC или местное?) — Google
// рекомендует ISO 8601 с offset; сайт мультипоясный (Бали +08, Кипр +02/+03,
// Вьетнам +07), поэтому offset считается по поясу города и дате вхождения.
// «Голая» дата (без времени) offset не получает — это дата, а не момент.
//
// Запуск: SEO_NO_RUN=1 node scripts/dot-1461-tz-offset-check.mjs
import { eventJsonLd } from './seo-prerender.mjs';

let ok = 0, fail = 0;
const chk = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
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
const URL = 'https://mypins.site/event/x/';

// 1. Кипр зимой — +02:00 (у startDate и endDate)
const cyW = node(eventJsonLd(base, URL, 'ru'));
chk('Кипр зима: startDate с +02:00', cyW?.startDate === '2027-01-15T19:00:00+02:00', cyW?.startDate);
chk('Кипр зима: endDate с +02:00', cyW?.endDate === '2027-01-15T21:00:00+02:00', cyW?.endDate);

// 2. Кипр летом — +03:00 (переход на летнее время учитывается)
const cyS = node(eventJsonLd({ ...base, start_date: '2027-07-15' }, URL, 'ru'));
chk('Кипр лето: startDate с +03:00', cyS?.startDate === '2027-07-15T19:00:00+03:00', cyS?.startDate);

// 3. Бали — +08:00
const bali = node(eventJsonLd({ ...base, city: 'Убуд, Bali', country: 'indonesia' }, URL, 'ru'));
chk('Бали: startDate с +08:00', bali?.startDate === '2027-01-15T19:00:00+08:00', bali?.startDate);

// 4. Вьетнам — +07:00
const vn = node(eventJsonLd({ ...base, city: 'Дананг, Вьетнам', country: 'vietnam' }, URL, 'ru'));
chk('Вьетнам: startDate с +07:00', vn?.startDate === '2027-01-15T19:00:00+07:00', vn?.startDate);

// 5. Нет end_time -> конец дня 23:59:59 (правка 1.69) И offset
const noEnd = node(eventJsonLd({ ...base, end_time: null }, URL, 'ru'));
chk('без end_time: endDate = конец дня с offset', noEnd?.endDate === '2027-01-15T23:59:59+02:00', noEnd?.endDate);
chk('без end_time: endDate позже startDate', Date.parse(noEnd.endDate) > Date.parse(noEnd.startDate));

// 6. Нет start_time -> «голая» дата без offset (дата, не момент)
const noStart = node(eventJsonLd({ ...base, start_time: null, end_time: null }, URL, 'ru'));
chk('без start_time: startDate = дата без offset', noStart?.startDate === '2027-01-15', noStart?.startDate);
chk('без start_time: endDate = дата без offset', noStart?.endDate === '2027-01-15', noStart?.endDate);

// 7. Многодневное разовое: endDate — последний день, без времени и offset
const multi = node(eventJsonLd({ ...base, end_date: '2027-01-18' }, URL, 'ru'));
chk('многодневное: endDate = последний день без offset', multi?.endDate === '2027-01-18', multi?.endDate);

// 8. Ночной переход (22:00 -> 04:00): endDate на следующий день, offset тот же
const night = node(eventJsonLd({ ...base, start_time: '22:00:00', end_time: '04:00:00' }, URL, 'ru'));
chk('ночной: endDate = следующий день 04:00 +02:00', night?.endDate === '2027-01-16T04:00:00+02:00', night?.endDate);

// 9. Неизвестный город -> фолбэк Europe/Moscow (+03:00), смещение всё равно есть
const unknown = node(eventJsonLd({ ...base, city: 'Атлантида' }, URL, 'ru'));
chk('неизвестный город: offset +03:00 (фолбэк МСК)', unknown?.startDate === '2027-01-15T19:00:00+03:00', unknown?.startDate);

// 10. EN-страница: те же offset (разметка не зависит от локали)
const en = node(eventJsonLd(base, URL, 'en'));
chk('EN: startDate с +02:00', en?.startDate === '2027-01-15T19:00:00+02:00', en?.startDate);

// CONTROL: прошедшее событие -> узла Event нет вовсе
const past = node(eventJsonLd({ ...base, start_date: '2020-01-15' }, URL, 'ru', null, 'past'));
chk('CONTROL прошедшее: Event-узла нет', past === null, JSON.stringify(past && past.startDate));

// CONTROL: все startDate со временем разбираются в валидный момент (offset не мусор)
let ctlOk = 0, ctlN = 0;
for (const [city, iso] of [['Лимасол, Кипр', '2027-01-15'], ['Убуд, Bali', '2027-07-15'], ['Нячанг', '2027-03-01'], ['Атлантида', '2027-05-05']]) {
  for (const st of ['00:30:00', '12:00:00', '23:59:00']) {
    const n = node(eventJsonLd({ ...base, city, start_date: iso, start_time: st }, URL, 'ru'));
    ctlN++;
    if (n && /T\d{2}:\d{2}(:\d{2})?[+-]\d{2}:\d{2}$/.test(n.startDate) && Number.isFinite(Date.parse(n.startDate))) ctlOk++;
  }
}
chk(`CONTROL формат+валидность: ${ctlOk}/${ctlN}`, ctlOk === ctlN && ctlN === 12);

console.log(`ИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
