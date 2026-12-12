// Юнит 1464: addressCountry у Place.address в JSON-LD страниц событий.
// Дефект: у 129 живых карточек (Бали 103, Нячанг 14, Дананг 12) поле `country`
// в данных пустое, и Place.address печатался без addressCountry — неполный
// PostalAddress. Пояс города однозначно задаёт страну (Бали → ID, Вьетнам → VN).
//
// Запуск: SEO_NO_RUN=1 node scripts/dot-1464-country-code-check.mjs
import { eventJsonLd, isoCountryCode } from './seo-prerender.mjs';

let ok = 0, fail = 0;
const chk = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const node = (ld) => {
  const g = Array.isArray(ld?.['@graph']) ? ld['@graph'] : [ld];
  return g.find((n) => n && n['@type'] === 'Event') || null;
};

// 1. функция: страна по поясу, когда поле пустое
chk('Бали, country пусто → ID', isoCountryCode('Печату (Улувату), Bali', '') === 'ID', isoCountryCode('Печату (Улувату), Bali', ''));
chk('Убуд, country пусто → ID', isoCountryCode('Убуд, Bali', '') === 'ID');
chk('Нячанг, country пусто → VN', isoCountryCode('Нячанг', '') === 'VN', isoCountryCode('Нячанг', ''));
chk('Дананг, country пусто → VN', isoCountryCode('Дананг', '') === 'VN');
chk('Кипр текстом «cyprus» → CY', isoCountryCode('Никосия, Кипр', 'cyprus') === 'CY', isoCountryCode('Никосия, Кипр', 'cyprus'));
// 2. готовый ISO-код из данных имеет приоритет
chk('country=id строчными → ID', isoCountryCode('Убуд, Bali', 'id') === 'ID');
chk('country=de у неизвестного города → DE', isoCountryCode('Berlin', 'de') === 'DE', isoCountryCode('Berlin', 'de'));
// 3. CONTROL: неизвестный город без кода — пусто (не выдумываем страну)
chk('CONTROL Берлин без country → пусто', isoCountryCode('Berlin', '') === '', isoCountryCode('Berlin', ''));
chk('CONTROL «Indonesia» (не ISO) у Берлина → пусто', isoCountryCode('Berlin', 'Indonesia') === '', isoCountryCode('Berlin', 'Indonesia'));
chk('CONTROL null/undefined не падает', isoCountryCode(undefined, undefined) === '');

// 4. приёмка в собранном узле: балійская карточка без country
const bali = {
  title: 'Рампа в Savaya', description: 'Описание.', start_date: '2027-01-20',
  start_time: '22:00:00', city: 'Печату (Улувату), Bali', address: 'Jl. Belimbing Sari',
  lat: -8.81, lng: 115.11, country: '', website: 'https://baliforum.ru/events/x',
};
const ev = node(eventJsonLd(bali, 'https://mypins.site/event/x/', 'ru'));
chk('Бали без country: addressCountry=ID', ev?.location?.address?.addressCountry === 'ID', JSON.stringify(ev?.location?.address));
chk('Бали без country: locality сохранён', !!ev?.location?.address?.addressLocality, JSON.stringify(ev?.location?.address));

// 5. Кипр не сломан: страна CY, из locality хвост убран
const cy = {
  title: 'Концерт', description: 'Описание.', start_date: '2027-01-20', start_time: '20:00:00',
  city: 'Лимасол, Кипр', address: 'Rialto Theatre, Limassol, Cyprus', lat: 34.67, lng: 33.04,
  country: 'cyprus', website: 'https://cyprusnow.app/event/x',
};
const evc = node(eventJsonLd(cy, 'https://mypins.site/event/y/', 'ru'));
chk('Кипр: addressCountry=CY', evc?.location?.address?.addressCountry === 'CY', JSON.stringify(evc?.location?.address));
chk('Кипр: locality без «, Кипр»', !/, *Кипр/i.test(evc?.location?.address?.addressLocality || ''), evc?.location?.address?.addressLocality);

// 6. EN-страница даёт ту же страну
const evEn = node(eventJsonLd({ ...bali, title_en: 'Rampa at Savaya' }, 'https://mypins.site/en/event/x/', 'en'));
chk('EN Бали: addressCountry=ID', evEn?.location?.address?.addressCountry === 'ID');

console.log(`\nИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
