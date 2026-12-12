// Юнит 1462: inLanguage узла Event = язык ТЕКСТА страницы, а не source_lang.
// Дефект: у балійских/вьетнамских карточек, собранных из РУССКИХ лент, поле
// source_lang='en' (данные источника англоязычные), и RU-страница объявляла
// inLanguage='en' при русском названии — 3 из 60 живых RU-страниц.
// Правило после правки: EN-страница → 'en'; русское название → 'ru';
// Кипр (кириллический город/текст) → 'ru'; иначе langField; пусто → 'ru'
// (поле выводится ВСЕГДА, «пропуска» быть не может).
//
// Запуск: SEO_NO_RUN=1 node scripts/dot-1462-inlanguage-check.mjs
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
  title: 'СРЕДА В RED RUBY | БЕСПЛАТНЫЙ ВХОД 23:00',
  title_ru: 'СРЕДА В RED RUBY | БЕСПЛАТНЫЙ ВХОД 23:00',
  description: 'Описание события для проверки разметки.',
  start_date: '2027-01-15',
  start_time: '23:00:00',
  city: 'Семиньяк, Bali',
  address: 'Red Ruby, Jl. Kayu Aya',
  lat: -8.68,
  lng: 115.16,
  country: 'indonesia',
  website: 'https://baliforum.ru/events/x',
  source_lang: 'en',
};
const U = 'https://mypins.site/event/x/';

// 1. ДЕФЕКТ: RU-страница балійской карточки с source_lang='en', название русское
const ru = node(eventJsonLd(base, U, 'ru'));
chk('RU Бали source_lang=en, русское название → ru', ru?.inLanguage === 'ru', ru?.inLanguage);

// 2. EN-страница той же карточки → 'en'
const en = node(eventJsonLd({ ...base, title_en: 'Wednesday at Red Ruby' }, U, 'en'));
chk('EN-страница → en', en?.inLanguage === 'en', en?.inLanguage);

// 3. Вьетнам, русский TG-пост, source_lang=en → 'ru'
const vn = node(eventJsonLd({ ...base, city: 'Нячанг, Вьетнам', source_lang: 'en' }, U, 'ru'));
chk('RU Нячанг source_lang=en → ru', vn?.inLanguage === 'ru', vn?.inLanguage);

// 4. Кипр (латинское название, source_lang=en) → 'ru' — прежнее правило цело
const cy = node(eventJsonLd({ ...base, title: 'Jazz Trio Live', title_ru: 'Jazz Trio Live',
  city: 'Никосия, Кипр', address: 'Sarah\'s Jazz Club, Nicosia', country: 'cyprus' }, U, 'ru'));
chk('RU Кипр, латинское название → ru', cy?.inLanguage === 'ru', cy?.inLanguage);

// 5. Не Кипр, латинское название, languages=['en'] → 'en' (честный сигнал источника)
const lat = node(eventJsonLd({ ...base, title: 'Beach Party', title_ru: 'Beach Party',
  languages: ['en'], source_lang: 'en' }, U, 'ru'));
chk('RU Бали, латинское название, languages=en → en', lat?.inLanguage === 'en', lat?.inLanguage);

// 6. Нет ни languages/language/source_lang, латинское название → 'ru' фолбэк
const noLang = { ...base, title: 'Beach Party', title_ru: 'Beach Party' };
delete noLang.source_lang;
const nl = node(eventJsonLd(noLang, U, 'ru'));
chk('нет данных о языке, латиница → ru (фолбэк)', nl?.inLanguage === 'ru', nl?.inLanguage);

// 7. Поле выводится ВСЕГДА (ни один кейс не «пропал»)
const all = [ru, en, vn, cy, lat, nl];
chk('inLanguage непустой у 6/6 кейсов', all.every((n) => typeof n?.inLanguage === 'string' && n.inLanguage),
  JSON.stringify(all.map((n) => n?.inLanguage)));

// 8. CONTROL: прошедшее событие — узла Event нет вовсе (inLanguage не с чем сверять)
const past = eventJsonLd({ ...base, start_date: '2026-01-10' }, U, 'ru', null, 'past');
chk('CONTROL past: нет Event-узла', node(past) === null);

// 9. CONTROL: 'removed' — узел есть и inLanguage на месте
const rem = node(eventJsonLd({ ...base, start_date: '2027-02-10' }, U, 'ru', null, 'removed'));
chk('CONTROL removed: узел есть, inLanguage=ru', rem?.inLanguage === 'ru', rem?.inLanguage);

console.log(`\nИТОГО: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
