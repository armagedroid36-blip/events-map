import { isQuotaError, isQuotaText, quotaSkip } from './lib/quota.mjs'; // 402 по квоте — не красный прогон
import { decodeEntities, decodeEventEntitiesAll } from './html-entities.mjs'; // сущности источников в тексте
import {
  CACHE_FILE as TEXTS_CACHE_FILE,
  clampText as clampCacheText,
  loadCache as loadTextsCache,
  TEXT_CACHE_MAX,
} from './event-texts-cache.mjs'; // durable-копия текстов событий (scripts/data/event-texts.json.gz)
// SEO-пререндер (beta 0.14): после `vite build` генерирует в dist/ физические
// index.html для /bali, /da-nang, /nha-trang, каждого активного
// /event/<id>/<slug>, публичных профилей /org/<id>, блога /blog и статей
// /blog/<slug>, B2B-страницы «Для организаторов» /for-organizers и страницы
// «О проекте» /about (в <head> — уникальные
// title/description, canonical и Open Graph со хвостовым слэшем, на событиях —
// JSON-LD Event+BreadcrumbList, на организаторах — ProfilePage+Organization+
// BreadcrumbList, на статьях — BlogPosting+BreadcrumbList, на /blog — Blog,
// на /for-organizers и /about — AboutPage+BreadcrumbList (на B2B ещё FAQPage,
// на /about — Organization с контактами)), чтобы
// глубокие URL отдавали HTTP 200, и перезаписывает dist/sitemap.xml списком
// всех страниц. Источник данных — тот же RPC, что зовёт сайт:
// db.rpc('list_active_events') (src/lib/api.ts) — прошлые/скрытые/события
// заблокированных организаторов сюда не попадают автоматически.
// Статьи блога — src/content/articles.json, «Для организаторов» —
// src/content/forOrganizers.json, «О проекте» — src/content/about.json
// (единые источники с SPA, не
// дублировать тексты здесь).
// Запуск: node scripts/seo-prerender.mjs (внутри "build" в package.json).
// Ключи: VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY — из process.env (GHA)
// или .env рядом с проектом (локальная сборка; подгружается сам, без
// новых зависимостей).
//
// Правила URL: canonical/og:url и loc в sitemap для городов, событий,
// организаторов и статей — СО слэшем (https://mypins.site/bali/,
// /event/<id>/<slug>/, /org/<id>/, /blog/<slug>/): физическая страница лежит
// как <path>/index.html, GitHub Pages
// отдаёт 200 только со слэшем (без слэша — 301). SPA-схему URL (pushState без
// слэша) НЕ трогаем — клиентский normPath (src/App.tsx) срезает хвостовой
// слэш сам.

import { cityZone, localTodayIso } from './card-local-today.mjs';
import { createClient } from '@supabase/supabase-js';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  promises as fsp,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const SITE_URL = 'https://mypins.site';
const LOGO_URL = `${SITE_URL}/logo.png`;
// Сколько ближайших событий города показывать в статическом блоке городской
// страницы (план SEO п.4.1.2 «5–15»; на карте сейчас событий мало — до 8)
const MAX_CITY_EVENTS = 8;
/** Сколько «остальных» событий страны/города выводить дополнительным списком
 * (после первых MAX_CITY_EVENTS): нужны входящие ссылки, чтобы у каждого
 * события были внутренние ссылки и не появлялись сироты. Потолок 200 держал
 * только 208 позиций на хаб: у Никосии (11.12.2026) 216 живых событий, и
 * 34 из них (5 янв, 17 фев, 12 мар) не имели входящих ссылок ни с хаба, ни с
 * месячных страниц (март вне MONTH_HORIZON=3, /nicosia/march-2027/ → 404). */
const MAX_CITY_REST_EVENTS = 400;
// «Сегодня» для startDate повторяющихся событий — фиксируется один раз на
// сборку (UTC; toISOString даёт YYYY-MM-DD, без часовых поясов)
const BUILD_NOW_ISO = new Date().toISOString();
const TODAY_ISO = BUILD_NOW_ISO.slice(0, 10);
// Датовые посадочные «город × сегодня» и «город × на этой неделе» считают
// «сегодня» в поясе САМОГО города (Бали Asia/Makassar, Вьетнам
// Asia/Ho_Chi_Minh, Кипр Europe/Nicosia), а не по UTC сборки: в 17:50Z у Бали
// уже следующие сутки. Карточки/месяц/хабы по-прежнему живут на TODAY_ISO.
function cityTodayIso(cityPath) {
  return localTodayIso(cityPath, BUILD_NOW_ISO);
}

// --- env: уже заданные (GHA) или .env проекта (локально) ---
function loadDotEnv() {
  if (process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_ANON_KEY) return;
  try {
    const text = readFileSync(join(ROOT, '.env'), 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!key.startsWith('VITE_')) continue;
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // .env нет — ключи должны быть в process.env, иначе упадём ниже
  }
}
loadDotEnv();

const SUPABASE_URL = process.env.VITE_SUPABASE_URL;
const ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY;
if (!SUPABASE_URL || !ANON_KEY) {
  console.error('seo-prerender: нужны VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY (env или .env).');
  process.exit(1);
}

// --- Слаг и транслит: ОДНА реализация на пре-рендер и на клиент —
// src/lib/slug.ts (импортируется напрямую: Node 22.18+ срезает типы TS сам,
// в CI node 22). Копии функции здесь больше нет: разъехавшиеся копии давали
// canonical не на тот URL, что открыт у посетителя.
// Адрес события строится из ПЕРЕВОДА: RU-хвост — из title_ru (eventSlug(ev,
// 'ru')), EN-хвост — из title_en (eventSlug(ev, 'en')). Название на языке
// оригинала (греческий и т.п.) в URL не попадает; самодельный греческий
// транслит не нужен — таких URL не бывает. Пустой слаг (греческий оригинал
// без перевода, одни цифры) → `event-<первые 8 символов id>`.
import { eventHasEn, eventPageHref, eventSlug } from '../src/lib/slug.ts';
import * as liveDupe from './live-dupe-key.mjs';
import {
  eventTitleCore,
  dedupeTitleKey,
  assignUniqueTitles,
  venueShort,
} from '../src/lib/titleCore.mjs';
import { sourceLinkHtml } from './source-link.mjs';
import { eventPhotoHtml, setPhotoSize, photoSizeCount, isPlaceholderPhoto } from './event-photo.mjs';
import { imageSizeFromBytes } from './lib/image-size.mjs';
import { lookupLocalPhoto } from './lib/photo-path.mjs';

// --- Города: те же три, что в config.quickLocations (src/config.ts:46-50),
// путь = slugify(labelEn) из src/lib/slug.ts: Bali→bali, Da Nang→da-nang,
// Nha Trang→nha-trang ---
const CITY_PAGES = [
  {
    path: 'bali',
    title: 'Мероприятия на Бали: афиша и куда сходить | Events in Bali',
    description:
      'Мероприятия на Бали: концерты, вечеринки, йога, маркеты и фестивали. Афиша с датами, местами и ценами. Bali events on the map.',
  },
  {
    path: 'da-nang',
    title: 'Мероприятия в Дананге: афиша и куда сходить | Da Nang',
    description:
      'Мероприятия в Дананге: концерты, вечеринки, йога и фестивали. Афиша для экспатов и туристов с датами, местами и ценами.',
  },
  {
    path: 'nha-trang',
    title: 'Мероприятия в Нячанге: афиша и куда сходить | Nha Trang',
    description:
      'Мероприятия в Нячанге: вечеринки, концерты, шоу и встречи. Афиша с датами, местами и ценами для туристов и экспатов.',
  },
  {
    path: 'cyprus',
    title: 'Мероприятия на Кипре: афиша и куда сходить | Events in Cyprus',
    description:
      'Мероприятия на Кипре: фестивали, концерты, спорт и экскурсии в Лимасоле, Никосии, Ларнаке, Пафосе и Ая-Напе. Афиша с датами, местами и ценами.',
  },
  {
    path: 'nicosia',
    title: 'Мероприятия в Никосии: афиша и куда сходить | Nicosia',
    description:
      'Афиша Никосии: театр, концерты, выставки и лекции в столице Кипра круглый год — в Старом городе, Строволосе и Лации. Даты, площадки и цены на карте MyPins.',
  },
  {
    path: 'limassol',
    title: 'Мероприятия в Лимасоле: афиша и куда сходить | Limassol',
    description:
      'Афиша Лимасола: концерты, фестивали, вечеринки и open-air события на набережной Молос и в старом порту. Даты, площадки и цены на карте MyPins.',
  },
  {
    path: 'larnaca',
    title: 'Мероприятия в Ларнаке: афиша и куда сходить | Larnaca',
    description:
      'Афиша Ларнаки: концерты на набережной Финикудес, спорт, яхтинг, выставки и семейные события у моря. Даты, площадки и цены — на карте MyPins.',
  },
  {
    path: 'paphos',
    title: 'Мероприятия в Пафосе: афиша и куда сходить | Paphos',
    description:
      'Афиша Пафоса: концерты в античном одеоне, фестивали у гавани и события курортов Корал-Бэй, Пейя и Полиса. Даты, площадки и цены на карте MyPins.',
  },
];

// --- Видимый SEO-текст городских страниц (h1 + интро + FAQ), RU. Эти же
// тексты живут в src/i18n/ru.ts (citySeo.<path>.*) — держать синхронно!
// Блок вставляется в <body> рядом с #root: его видит краулер без JS, а при
// живом React содержимое #root заменяется SPA (там свой локализованный блок).
const CITY_SEO = {
  bali: {
    h1: 'Мероприятия и события на Бали',
    intro:
      'Мероприятия на Бали идут круглый год: здесь постоянно пересекаются туристы, цифровые кочевники и экспаты. На карте MyPins собрана живая афиша Бали — вечеринки и концерты, йога и ретриты, маркеты, фестивали и встречи для экспатов. События публикуют сами организаторы, поэтому список всегда актуальный. Выбирайте дату, категорию и цену в фильтрах или приближайте карту к нужному району — Чангу, Убуду, Семиньяку, Куте — и смотрите, что проходит рядом.',
    faq: [
      {
        q: 'Какие события и мероприятия проходят на Бали?',
        a: 'На MyPins организаторы сами публикуют события: вечеринки, концерты, йога-классы, маркеты, фестивали и встречи для экспатов. У каждого события на карте указаны дата, место и цена.',
      },
      {
        q: 'Как найти события в Чангу, Убуде или другом районе?',
        a: 'Приблизьте карту к нужному району — список покажет события именно на видимой области. Также работают фильтры: категория, дата, цена и язык события.',
      },
      {
        q: 'Есть ли бесплатные события на Бали?',
        a: 'Да. В фильтре цены выберите «Бесплатные» или «Донат» (вход бесплатный, но можно поддержать организатора). В карточке события цена указана всегда: бесплатно, донат или сумма в нужной валюте.',
      },
    ],
  },
  'da-nang': {
    h1: 'Мероприятия и события в Дананге',
    intro:
      'Дананг — быстрорастущий город Вьетнама, где живёт и отдыхает много экспатов и туристов. На карте MyPins — актуальные мероприятия и события Дананга: вечеринки и концерты, спорт и йога, маркеты и встречи для экспатов. Организаторы публикуют события сами, поэтому афиша всегда живая. Фильтры по дате, категории, цене и языку помогут найти занятие на вечер или на выходные.',
    faq: [
      {
        q: 'Какие события и мероприятия проходят в Дананге?',
        a: 'На MyPins события Дананга публикуют сами организаторы: концерты, вечеринки, йога, спорт, маркеты и встречи для экспатов. На карте видны дата, место и цена каждого события.',
      },
      {
        q: 'Что делать в Дананге сегодня или завтра?',
        a: 'В фильтре даты выберите «Сегодня» или «Завтра» — останутся события на эти дни. На выходные удобнее смотреть всю карту целиком: событий больше.',
      },
      {
        q: 'Сколько стоят события в Дананге?',
        a: 'В карточке события всегда указана цена: бесплатно, донат или сумма в нужной валюте. В фильтре цены можно оставить только бесплатные события.',
      },
    ],
  },
  'nha-trang': {
    h1: 'Мероприятия и события в Нячанге',
    intro:
      'Нячанг — главный пляжный курорт Вьетнама и популярное место зимовки туристов и экспатов. На карте MyPins собраны мероприятия Нячанга: концерты и вечеринки, speaking-клубы и встречи, йога, шоу и маркеты. Афиша пополняется организаторами напрямую — вы всегда видите актуальные даты, места и цены. Фильтры по дате, категории и цене помогут выбрать, куда сходить.',
    faq: [
      {
        q: 'Какие события и мероприятия проходят в Нячанге?',
        a: 'Организаторы публикуют их сами: вечеринки, концерты, speaking-клубы, йога, шоу и маркеты. На карте у каждого события — дата, место и цена.',
      },
      {
        q: 'Есть ли в Нячанге встречи для экспатов и speaking-клубы?',
        a: 'Да — например, speaking-club SmallTalk, его события регулярно проходят в Нячанге и есть на карте. Чтобы не пропускать новые встречи, включите в профиле push-уведомления о новых событиях.',
      },
      {
        q: 'Сколько стоят события в Нячанге?',
        a: 'В карточке события указана цена: бесплатно, донат или сумма в нужной валюте. Фильтр цены покажет только бесплатные события, если нужно.',
      },
    ],
  },
  cyprus: {
    h1: 'Мероприятия и события на Кипре',
    intro:
      'Кипр живёт событиями почти круглый год: зимой это концерты и театр в Никосии и Лимасоле, весной и осенью — фестивали вина и урожая, летом — open-air вечеринки Ая-Напы, Протараса и Ларнаки. На карте MyPins собрана афиша по всему острову: Лимасол, Никосия, Ларнака, Пафос, Ая-Напа, Паралимни, Протарас, Полис и Фамагуста. Афиша обновляется организаторами: даты, места и цены всегда актуальные. Фильтры по дате, категории, цене и языку помогут найти событие на вечер, выходные или целую поездку.',
    faq: [
      {
        q: 'Какие мероприятия проходят на Кипре?',
        a: 'Фестивали и винные праздники, концерты классической и греческой музыки, театр и выставки, спортивные забеги и регаты, кулинарные и ремесленные мастер-классы. Большая часть афиши — Лимасол, Никосия, Ларнака и Пафос, курортные события летом — в Ая-Напе и Протарасе.',
      },
      {
        q: 'Как найти события в своём городе на Кипре?',
        a: 'Приблизьте карту к нужному городу — список покажет события на видимой области. Ниже есть ссылки на города и категории: например, концерты в Лимасоле или фестивали в Пафосе. В фильтрах можно оставить только нужную дату, категорию или язык события.',
      },
      {
        q: 'Есть ли на Кипре бесплатные события?',
        a: 'Да, много муниципальных фестивалей, ярмарок и праздников в деревнях проходят бесплатно. В фильтре цены выберите «Бесплатные» или «Донат»: в карточке события цена указана всегда — бесплатно, донат или сумма в евро.',
      },
    ],
  },
  nicosia: {
    h1: 'Мероприятия и события в Никосии',
    intro:
      'Никосия — единственная столица в Европе, разделённая надвое, и главная культурная площадка Кипра. Сезон здесь не заканчивается с пляжным: театральные премьеры, симфонические концерты, выставки и лекции идут круглый год — в Старом городе вокруг улицы Ледра и квартала Лайки Йитония, в муниципальном театре и культурных центрах Строволоса и Лации. На карте MyPins собрана афиша Никосии: спектакли на греческом и английском, джаз и классика, стендап, книжные маркеты и встречи сообществ экспатов. События добавляют сами организаторы, поэтому даты и площадки актуальные. Выбирайте категорию и дату в фильтрах или приблизьте карту к своему району — и смотрите, что проходит рядом.',
    faq: [
      {
        q: 'Что посмотреть в Никосии в выходные?',
        a: 'В афише Никосии обычно есть несколько спектаклей и концертов на уикенд: проверьте фильтр по дате или откройте карту и приблизьте Старый город — события Лайки Йитонии и Ледры видны на ближайших улицах.',
      },
      {
        q: 'Есть ли в Никосии мероприятия на английском?',
        a: 'Да. Многие театральные постановки, лекции и встречи экспатов идут на английском — в карточке события указан язык, его можно отфильтровать.',
      },
      {
        q: 'Когда в Никосии культурный сезон?',
        a: 'Основной сезон — с октября по май: театры и концертные залы работают в закрытых площадках. Летом события чаще проходят во дворах, парках и на открытых сценах.',
      },
    ],
  },
  limassol: {
    h1: 'Мероприятия и события в Лимасоле',
    intro:
      'Лимасол — второй по величине город Кипра и самый «событийный» на побережье. Здесь живёт большое русскоязычное и международное сообщество, поэтому афиша не пустует и вне турсезона: концерты на набережной Молос, вечеринки в старом порту и марине, винные фестивали, карнавал в феврале и десятки open-air событий летом. На карте MyPins собраны концерты и фестивали, йога и спорт, бизнес-завтраки и встречи сообществ — от исторического центра до Гермасойи, Агиос Афанасиоса и прибрежных клубов. События публикуют организаторы, поэтому даты и площадки актуальные. Фильтруйте по дате, категории и цене или приблизьте карту к своему району.',
    faq: [
      {
        q: 'Куда сходить в Лимасоле вечером?',
        a: 'Чаще всего — концерты и вечеринки в старом порту и на Молос, ужины с живой музыкой в Гермасойе и события в прибрежных клубах. Отфильтруйте афишу по дате и категории.',
      },
      {
        q: 'Что происходит в Лимасоле летом?',
        a: 'Летом почти всё проходит на открытом воздухе: пляжные вечеринки, кино под открытым небом, музыкальные фестивали и спортивные события на набережной.',
      },
      {
        q: 'Есть ли в Лимасоле события для детей?',
        a: 'Да, в афише регулярно появляются детские спектакли, мастер-классы и семейные фестивали — выберите соответствующую категорию в фильтрах.',
      },
    ],
  },
  larnaca: {
    h1: 'Мероприятия и события в Ларнаке',
    intro:
      'Ларнака — город на набережной Финикудес, где аэропорт в десяти минутах, а море видно почти отовсюду. Сцена здесь компактнее, чем в Лимасоле, зато много спорта и всего, что связано с водой: кайтсёрфинг и парусные регаты, забеги вдоль берега, пляжные турниры и семейные фестивали. На карте MyPins — концерты и вечеринки у моря, выставки в культурных центрах, йога на набережной и встречи сообществ. События публикуют сами организаторы, поэтому даты и места актуальные. Выбирайте дату и категорию в фильтрах или приблизьте карту к своему району — от центра до Маккензи и Декелии.',
    faq: [
      {
        q: 'Что интересного проходит в Ларнаке?',
        a: 'Афиша Ларнаки — это концерты на Финикудес, спортивные события у моря, выставки и семейные фестивали. Откройте карту и посмотрите, что идёт на этой неделе.',
      },
      {
        q: 'Где в Ларнаке смотреть концерты?',
        a: 'Чаще всего на набережной Финикудес, в культурном центре и на открытых площадках у моря; летом добавляются пляжные сцены и бары Маккензи.',
      },
      {
        q: 'Подходит ли Ларнака для семейных выходных?',
        a: 'Да — в афише регулярно есть детские спектакли, мастер-классы и семейные события; удобно фильтровать по категории и дате.',
      },
    ],
  },
  paphos: {
    h1: 'Мероприятия и события в Пафосе',
    intro:
      'Пафос — курортная столица западного Кипра с античным одеоном под открытым небом, средневековой гаванью и самой длинной в стране историей. Летом и в бархатный сезон здесь играют оперу и симфоническую музыку прямо среди руин, а в гавани и на курортах Корал-Бэй, Пейя и Полис идут фестивали, вечеринки и семейные события. На карте MyPins собрана афиша Пафоса: концерты и театральные постановки, выставки, экскурсии с гидом, спортивные события и встречи экспатов. Даты, площадки и цены обновляют сами организаторы. Фильтруйте по дате и категории или приблизьте карту к своему району.',
    faq: [
      {
        q: 'Что посмотреть в Пафосе вечером?',
        a: 'Летом — концерты и спектакли в античном одеоне и события в гавани; в остальное время — выставки, ужины с музыкой и встречи в барах Като Пафоса.',
      },
      {
        q: 'Когда в Пафосе сезон концертов?',
        a: 'Пик — с мая по октябрь, когда работают открытые площадки; зимой события чаще проходят в закрытых залах и культурных центрах.',
      },
      {
        q: 'Есть ли события в Корал-Бэй и Пейе?',
        a: 'Да, курорты западного побережья регулярно появляются в афише — приблизьте карту к Корал-Бэй или Пейе, чтобы увидеть ближайшие события.',
      },
    ],
  },
};

// --- EN-версии городских SEO-текстов: держать синхронно с en.ts:574-633
// (citySeo.bali/da-nang/nha-trang: h1/intro/faq), как CITY_SEO~ru.ts.
const CITY_SEO_EN = {
  bali: {
    h1: 'Events in Bali',
    intro:
      "Bali is one of the most event-packed places in Southeast Asia — travellers, digital nomads and expats cross paths here all year round. MyPins is a live map of Bali events: parties and concerts, yoga and retreats, markets, festivals and expat meetups. Organizers publish their own events, so the list stays fresh. Filter by date, category or price, or zoom the map to your area — Canggu, Ubud, Seminyak, Kuta — to see what is happening nearby.",
    faq: [
      {
        q: 'What events are happening in Bali?',
        a: "On MyPins, organizers publish their own events: parties, concerts, yoga classes, markets, festivals and expat meetups. Every pin on the map shows the date, venue and price.",
      },
      {
        q: 'How do I find events in Canggu, Ubud or another area?',
        a: "Zoom the map to the area you need — the list shows events on the visible part of the map. You can also filter by category, date, price and event language.",
      },
      {
        q: 'Are there free events in Bali?',
        a: 'Yes. Use the price filter and choose “Free” or “Donation” — free entry with an optional contribution. Every event card shows the price: free, donation or an amount in the event’s currency.',
      },
    ],
  },
  'da-nang': {
    h1: 'Events in Da Nang',
    intro:
      "Da Nang is one of Vietnam's fastest-growing cities, home to a large community of expats and travellers. MyPins shows what is on in Da Nang right now: parties and concerts, sports and yoga, markets and expat meetups. Organizers publish events themselves, so the listings stay fresh. Use filters for date, category, price and language to plan your evening or weekend.",
    faq: [
      {
        q: 'What events are happening in Da Nang?',
        a: "On MyPins, Da Nang events are published by organizers themselves: concerts, parties, yoga, sports, markets and expat meetups. The map shows the date, venue and price of every event.",
      },
      {
        q: 'What to do in Da Nang today or tomorrow?',
        a: 'In the date filter choose “Today” or “Tomorrow” to see events for those days. For the weekend, browse the whole map — there are more events to choose from.',
      },
      {
        q: 'How much do events in Da Nang cost?',
        a: "Every event card shows the price: free, donation or an amount in the event's currency. The price filter can show only free events.",
      },
    ],
  },
  'nha-trang': {
    h1: 'Events in Nha Trang',
    intro:
      "Nha Trang is Vietnam's main beach resort and a popular winter spot for travellers and expats. MyPins maps what is happening in Nha Trang: concerts and parties, speaking clubs and meetups, yoga, shows and markets. Organizers add events directly, so you always see current dates, venues and prices. Filter by date, category or price to decide where to go.",
    faq: [
      {
        q: 'What events are happening in Nha Trang?',
        a: 'Organizers publish them themselves: parties, concerts, speaking clubs, yoga, shows and markets. Every event on the map has a date, venue and price.',
      },
      {
        q: 'Are there expat meetups or speaking clubs in Nha Trang?',
        a: "Yes — for example, the SmallTalk speaking club, whose events happen regularly in Nha Trang and are on the map. To stay updated, enable push notifications about new events in your profile.",
      },
      {
        q: 'How much do events in Nha Trang cost?',
        a: "The event card shows the price: free, donation or an amount in the event's currency. The price filter can show only free events if you need.",
      },
    ],
  },
  cyprus: {
    h1: 'Events and things to do in Cyprus',
    intro:
      "Cyprus keeps an event calendar almost all year round: winter brings concerts and theatre to Nicosia and Limassol, spring and autumn bring wine and harvest festivals, and summer fills Ayia Napa, Protaras and Larnaca with open-air parties. MyPins maps what is on across the island — Limassol, Nicosia, Larnaca, Paphos, Ayia Napa, Paralimni, Protaras, Polis and Famagusta. Organizers publish their own events, so dates, venues and prices stay fresh. Filter by date, category, price or language to plan an evening, a weekend or a whole trip.",
    faq: [
      {
        q: 'What events are happening in Cyprus?',
        a: 'Festivals and wine celebrations, classical and Greek music concerts, theatre and exhibitions, running races and regattas, food and craft workshops. Most listings are in Limassol, Nicosia, Larnaca and Paphos, while the resort towns Ayia Napa and Protaras take over in summer.',
      },
      {
        q: 'How do I find events in a particular Cypriot city?',
        a: 'Zoom the map to the city you need — the list shows events on the visible area. The city and category links below help too: concerts in Limassol or festivals in Paphos. Filters let you keep only the date, category or language you want.',
      },
      {
        q: 'Are there free events in Cyprus?',
        a: 'Yes — many municipal festivals, fairs and village celebrations are free to attend. In the price filter choose “Free” or “Donation”: every event card shows the price as free, donation or an amount in euro.',
      },
    ],
  },
  nicosia: {
    h1: 'Events and things to do in Nicosia',
    intro:
      'Nicosia is the last divided capital in Europe and the cultural heart of Cyprus: the season never stops here. Theatre premieres, symphony concerts, exhibitions and talks run all year — in the Old Town around Ledra Street and Laiki Geitonia, at the municipal theatre and in the cultural centres of Strovolos and Latsia. The MyPins map lists what is on in Nicosia: plays in Greek and English, jazz and classical music, stand-up, book markets and expat meetups. Organisers publish their own events, so dates and venues stay current. Filter by date, category and price, or zoom the map to your neighbourhood to see what is happening nearby.',
    faq: [
      {
        q: 'What is on in Nicosia this weekend?',
        a: 'The Nicosia listings usually include several plays and concerts at the weekend — filter by date or zoom into the Old Town to see events on nearby streets.',
      },
      {
        q: 'Are there events in English in Nicosia?',
        a: 'Yes. Many plays, lectures and expat meetups are held in English — the language is shown on each event card and can be filtered.',
      },
      {
        q: 'When is the cultural season in Nicosia?',
        a: 'The main season runs from October to May in indoor theatres and concert halls; in summer events move to courtyards, parks and open-air stages.',
      },
    ],
  },
  limassol: {
    h1: 'Events and things to do in Limassol',
    intro:
      'Limassol is the second-largest city in Cyprus and the busiest event scene on the coast. A large international community lives here, so the calendar stays full even outside the tourist season: concerts on the Molos promenade, parties at the old port and marina, wine festivals, the February carnival and dozens of open-air events in summer. The MyPins map covers concerts and festivals, yoga and sport, business breakfasts and community meetups — from the historic centre to Germasogeia, Agios Athanasios and the beach clubs. Organisers publish their own events, so dates and venues stay current. Filter by date, category and price, or zoom the map to your area.',
    faq: [
      {
        q: 'Where to go out in Limassol in the evening?',
        a: 'Most often to concerts and parties at the old port and Molos, live-music dinners in Germasogeia and events at the beach clubs. Filter the listings by date and category.',
      },
      {
        q: 'What happens in Limassol in summer?',
        a: 'Almost everything moves outdoors: beach parties, open-air cinema, music festivals and sports events along the promenade.',
      },
      {
        q: 'Are there family events in Limassol?',
        a: 'Yes — children’s plays, workshops and family festivals appear regularly; pick the category in the filters.',
      },
    ],
  },
  larnaca: {
    h1: 'Events and things to do in Larnaca',
    intro:
      'Larnaca is the city on the Finikoudes promenade, ten minutes from the airport and with the sea in sight almost everywhere. The scene is smaller than in Limassol but heavy on sport and everything water-related: kitesurfing and sailing regattas, runs along the coast, beach tournaments and family festivals. The MyPins map lists seaside concerts and parties, exhibitions at the cultural centres, yoga on the promenade and community meetups. Organisers publish their own events, so dates and venues stay current. Filter by date and category, or zoom the map to your area — from the centre to Mackenzie and Dhekelia.',
    faq: [
      {
        q: 'What is there to do in Larnaca?',
        a: 'The Larnaca listings include concerts on Finikoudes, seaside sport, exhibitions and family festivals. Open the map to see what is on this week.',
      },
      {
        q: 'Where are concerts held in Larnaca?',
        a: 'Most often on the Finikoudes promenade, at the cultural centre and on open-air stages by the sea; in summer beach stages and Mackenzie bars join in.',
      },
      {
        q: 'Is Larnaca good for a family weekend?',
        a: 'Yes — children’s plays, workshops and family events are listed regularly; filter by category and date.',
      },
    ],
  },
  paphos: {
    h1: 'Events and things to do in Paphos',
    intro:
      'Paphos is the resort capital of western Cyprus, with an ancient open-air Odeon, a medieval harbour and the longest history on the island. In summer and the shoulder season opera and symphonic music are staged among the ruins, while the harbour and the resorts of Coral Bay, Peyia and Polis host festivals, parties and family events. The MyPins map covers what is on in Paphos: concerts and theatre, exhibitions, guided walks, sport and expat meetups. Organisers keep dates, venues and prices up to date. Filter by date and category, or zoom the map to your area.',
    faq: [
      {
        q: 'What is on in Paphos in the evening?',
        a: 'In summer — concerts and plays at the ancient Odeon and events at the harbour; at other times — exhibitions, live-music dinners and meetups in Kato Paphos bars.',
      },
      {
        q: 'When is the concert season in Paphos?',
        a: 'The peak runs from May to October when the open-air venues operate; in winter events move to indoor halls and cultural centres.',
      },
      {
        q: 'Are there events in Coral Bay and Peyia?',
        a: 'Yes, the western-coast resorts appear in the listings regularly — zoom the map to Coral Bay or Peyia to see what is coming up.',
      },
    ],
  },
};

// EN-версии title/description городских страниц (для /en/<city>/).
const CITY_PAGES_EN = [
  {
    path: 'bali',
    title: 'Events in Bali: concerts, parties and festivals | MyPins',
    description:
      'Bali events map for travellers and expats: concerts, parties, yoga, markets and festivals with dates, venues and prices.',
  },
  {
    path: 'da-nang',
    title: 'Events in Da Nang: parties, concerts and meetups | MyPins',
    description:
      'Da Nang events map for expats and travellers: parties, concerts, yoga and meetups with dates, venues and prices.',
  },
  {
    path: 'nha-trang',
    title: 'Events in Nha Trang: concerts, shows and parties | MyPins',
    description:
      'Nha Trang events map for travellers and expats: concerts, shows, parties and speaking clubs with dates, venues and prices.',
  },
  {
    path: 'cyprus',
    title: "Events in Cyprus: concerts, festivals and what's on | MyPins",
    description:
      'Cyprus events map for travellers and expats: festivals, concerts, sport and tours in Limassol, Nicosia, Larnaca, Paphos, Ayia Napa with dates and prices.',
  },
  {
    path: 'nicosia',
    title: 'Events in Nicosia: theatre, concerts and what to do | MyPins',
    description:
      'Nicosia events map: theatre, concerts, exhibitions and talks in the capital of Cyprus all year round — Old Town, Strovolos and Latsia. Dates and prices.',
  },
  {
    path: 'limassol',
    title: 'Events in Limassol: festivals, concerts and parties | MyPins',
    description:
      'Limassol events map: concerts, festivals, parties and open-air shows at the Molos promenade and the old port. Dates, venues and prices on MyPins.',
  },
  {
    path: 'larnaca',
    title: 'Events in Larnaca: seaside concerts and sport | MyPins',
    description:
      'Larnaca events map: concerts on Finikoudes, sailing, kitesurfing, exhibitions and family events by the sea. Dates, venues and prices on MyPins.',
  },
  {
    path: 'paphos',
    title: 'Events in Paphos: Odeon concerts and festivals | MyPins',
    description:
      'Paphos events map: concerts at the ancient Odeon, harbour festivals and events in Coral Bay, Peyia and Polis. Dates, venues and prices on MyPins.',
  },
];

// --- Блог: /blog и /blog/<slug>. Тексты статей — в src/content/articles.json
// (единый источник с SPA src/pages/Blog.tsx — здесь НЕ дублируются, только
// читаются). Title/description индекса синхронны с BLOG_META в
// src/lib/seo.ts — держать синхронно при правке.
const BLOG_META = {
  title: 'Блог MyPins: гиды по событиям и афиша | MyPins',
  description:
    'Гиды по событийной жизни Бали, Нячанга, Дананга и Кипра: куда сходить, что посмотреть, сколько стоят события. Подборки от команды MyPins.',
};

/** Статьи блога из src/content/articles.json (readFileSync — единый источник) */
function loadArticles() {
  const raw = readFileSync(join(ROOT, 'src/content/articles.json'), 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('articles.json: ожидался массив статей');
  return parsed;
}

/** Контент B2B-страницы «Для организаторов» из src/content/forOrganizers.json
 * (readFileSync — единый источник с SPA src/pages/ForOrganizers.tsx) */
function loadForOrganizers() {
  const raw = readFileSync(join(ROOT, 'src/content/forOrganizers.json'), 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('forOrganizers.json: ожидался объект');
  }
  return parsed;
}

/** Контент страницы «О проекте» из src/content/about.json (readFileSync —
 * единый источник с SPA src/pages/About.tsx) */
function loadAbout() {
  const raw = readFileSync(join(ROOT, 'src/content/about.json'), 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('about.json: ожидался объект');
  }
  return parsed;
}

/**
 * Мёртвые /event/-ссылки из контента (id нет в активном наборе): собираются
 * в mdLinksToHtml и печатаются в конце сборки. Сборка НЕ падает (exit 0),
 * чтобы ночной CI не блокировался из-за устаревшего контента статьи.
 */
const deadEventLinks = [];

/** Переписанные ссылки контента на события (было → стало) — для лога сборки */
const articleLinkRewrites = [];

/** id события из внутренней ссылки /event/<uuid>/… (или /en/event/…); иначе null */
const EVENT_HREF_RE = /^(?:\/en)?\/event\/([0-9a-f-]{36})\//i;

function eventIdFromHref(href) {
  const m = EVENT_HREF_RE.exec(String(href));
  return m ? m[1].toLowerCase() : null;
}

/**
 * Markdown-ссылки «[фраза](/путь)» → <a href="/путь">фраза</a>. Части текста
 * экранируются отдельно (esc), href — тоже; внешних ссылок в статьях нет,
 * пути внутренние (в SPA их перехватывает App.tsx, в статике GitHub Pages
 * отдаёт физическую страницу).
 *
 * ctx = { activeIds, eventsById, lang, context }: ссылка на событие, id
 * которого нет в активном наборе (list_active_events), рендерится обычным
 * текстом (без <a>) и попадает в deadEventLinks. Ссылка на ЖИВОЕ событие
 * переписывается под язык контента (RU → /event/…, EN → /en/event/…, если у
 * события есть EN-версия) — правило одно со слоем SPA (src/pages/Blog.tsx).
 * Ссылки на города/блог/внешние не проверяются.
 * Без ctx (activeIds не передан) поведение прежнее — все ссылки как <a>.
 */
function mdLinksToHtml(text, ctx = {}) {
  const { activeIds, eventsById, context, lang = 'ru' } = ctx;
  const parts = String(text).split(/\[([^\]]+)\]\(([^)]+)\)/);
  let out = esc(parts[0] ?? '');
  // split c захватывающими группами отдаёт [до, label, href, rest, label2, href2, rest2, …] —
  // каждая итерация потребляет ТРИ элемента, шаг 3 (баг i += 2 ломал 2-ю и последующие ссылки)
  for (let i = 1; i + 1 < parts.length; i += 3) {
    const label = parts[i] ?? '';
    const href = parts[i + 1] ?? '';
    const rest = parts[i + 2] ?? '';
    const evId = activeIds ? eventIdFromHref(href) : null;
    if (evId && !activeIds.has(evId)) {
      // Текст пункта сохраняем, ссылку снимаем — мёртвый href не должен жить в HTML
      deadEventLinks.push({ context: context ?? '-', href, label });
      out += esc(label) + esc(rest);
      continue;
    }
    // Живое событие: адрес под язык контента (EN-контент без EN-версии
    // события оставляем на RU-адресе — это рабочий URL, а не 404)
    let target = href;
    const ev = evId ? eventsById?.get(evId) : null;
    if (ev) {
      // Правило адреса — одно на статику и SPA (src/lib/slug.ts)
      const rewritten = eventPageHref(ev, lang);
      if (rewritten && rewritten !== href) {
        articleLinkRewrites.push({ context: context ?? '-', from: href, to: rewritten });
        target = rewritten;
      }
    }
    out += `<a href="${esc(target)}">${esc(label)}</a>${esc(rest)}`;
  }
  return out;
}

/** Секции статьи (p/h2/ul) в статический HTML — видно краулеру без JS */
function articleSectionsHtml(sections, ctx = {}) {
  return (sections ?? [])
    .map((s) => {
      if (s.type === 'h2') return `  <h2>${esc(s.text)}</h2>`;
      if (s.type === 'ul') {
        const items = (s.items ?? [])
          .map((it) => `    <li>${mdLinksToHtml(it, ctx)}</li>`)
          .join('\n');
        return `  <ul>\n${items}\n  </ul>`;
      }
      return `  <p>${mdLinksToHtml(s.text ?? '', ctx)}</p>`;
    })
    .join('\n');
}

/**
 * Статический SEO-блок индекса блога (id=seo-article-block — как у статей:
 * main.tsx удаляет его при монтировании SPA): h1 «Блог MyPins…» + карточки
 * статей (заголовок-ссылка на /blog/<slug>/, дата, description). Ровно один
 * h1; ссылки на обе статьи видны в HTML без JS.
 * lang='en' (для /en/blog/): h1 «MyPins Blog…», карточки из *_en полей,
 * даты английские, ссылки SITE_URL/en/blog/<slug>/.
 */
function blogIndexSeoHtml(articles, lang = 'ru') {
  const en = lang === 'en';
  const cards = [...articles]
    .sort((a, b) => String(b.datePublished).localeCompare(String(a.datePublished)))
    .map((a) => {
      const h1 = en ? a.h1_en || a.h1 : a.h1;
      const desc = en ? a.description_en || a.description : a.description;
      const url = `${SITE_URL}${en ? '/en' : ''}/blog/${a.slug}/`;
      return [
        '  <article>',
        `    <h2><a href="${esc(url)}">${esc(h1)}</a></h2>`,
        `    <p>${esc(en ? enDate(a.datePublished) : ruDate(a.datePublished))}</p>`,
        `    <p>${esc(desc)}</p>`,
        '  </article>',
      ].join('\n');
    })
    .join('\n');
  const h1 = en ? 'MyPins Blog: guides to events and listings' : 'Блог MyPins: гиды по событиям';
  // Блок направлений: ссылки на хабы (включая Кипр) — входящие ссылки для
  // /cyprus/ и /en/cyprus/ с не-событийной страницы блога.
  const destinations = en
    ? `<p>Event guides and listings by destination: <a href="/en/bali/">Bali</a>, <a href="/en/da-nang/">Da Nang</a>, <a href="/en/nha-trang/">Nha Trang</a>, <a href="/en/cyprus/">Cyprus</a>.</p>`
    : `<p>Гиды и афиши по направлениям: <a href="/bali/">Бали</a>, <a href="/da-nang/">Дананг</a>, <a href="/nha-trang/">Нячанг</a>, <a href="/cyprus/">Кипр</a>.</p>`;
  return [
    '<div id="seo-article-block">',
    `  <h1>${h1}</h1>`,
    mapCtaHtml(lang),
    `  ${destinations}`,
    cards,
    '</div>',
    '',
  ].join('\n');
}

/** Подпись редакции (E-E-A-T) в конце блока статьи — по языку страницы */
function articleBylineHtml(lang = 'ru') {
  if (lang === 'en') {
    return `  <p class="article-byline">MyPins Editorial · <a href="${SITE_URL}/en/about/">About the project</a></p>`;
  }
  return `  <p class="article-byline">Редакция MyPins · <a href="${SITE_URL}/about/">О проекте и контакты</a></p>`;
}

/** Кнопка «Посмотреть события на карте» в статическом блоке: на текстовые
 *  страницы (блог, статья, «О проекте», «Для организаторов») посетитель
 *  приходит из поиска, и путь на карту должен быть виден ещё ДО JS — та же
 *  кнопка есть в SPA (src/components/MapCta.tsx: подпись и классы совпадают,
 *  правки держать синхронно). href — канонический URL карты языка (со слэшем:
 *  GitHub Pages делает 301 с версии без слэша). */
function mapCtaHtml(lang = 'ru') {
  const en = lang === 'en';
  const label = en ? 'See events on the map' : 'Посмотреть события на карте';
  const href = en ? `${SITE_URL}/en/` : '/';
  return `  <p><a class="inline-block rounded-md bg-[#72D2CF] px-4 py-2 text-sm font-semibold text-black shadow hover:bg-[#61B2B0]" href="${esc(href)}">${label}</a></p>`;
}

/**
 * Статический SEO-блок статьи: h1 + дата публикации + секции + подпись
 * редакции (E-E-A-T: авторство «Редакция MyPins» со ссылкой на /about/).
 * lang='en' — h1/description/секции из *_en полей статьи.
 */
function articleSeoHtml(article, lang = 'ru', ctx = {}) {
  const en = lang === 'en';
  const h1 = en ? article.h1_en || article.h1 : article.h1;
  const sections = en ? article.sections_en || article.sections : article.sections;
  return [
    '<div id="seo-article-block">',
    `  <h1>${esc(h1)}</h1>`,
    `  <p><time datetime="${esc(article.datePublished)}">${esc(
      en ? enDate(article.datePublished) : ruDate(article.datePublished),
    )}</time></p>`,
    mapCtaHtml(lang),
    articleSectionsHtml(sections, { ...ctx, lang }),
    mapCtaHtml(lang),
    articleBylineHtml(lang),
    '</div>',
    '',
  ].join('\n');
}

/**
 * Статический SEO-блок страницы «Для организаторов» (id=seo-b2b-block —
 * как статьи/города: main.tsx удаляет его при монтировании SPA): h1 +
 * интро + секции + FAQ (details/summary) + финальный CTA. Ровно один h1;
 * секции рендерятся тем же кодом, что статьи (articleSectionsHtml /
 * mdLinksToHtml — md-ссылки из forOrganizers.json превращаются в <a>).
 * lang='en' (для /en/for-organizers/) — из *_en полей (заголовки, intro,
 * sections_en, faq_en, final_en; CTA «Create event»).
 */
function forOrganizersSeoHtml(c, lang = 'ru', ctx = {}) {
  const en = lang === 'en';
  const lctx = { ...ctx, lang };
  const pick = (field, fieldEn) => (en ? c[fieldEn] || c[field] : c[field]);
  const faq = (en ? c.faq_en || c.faq : c.faq ?? [])
    .map(
      (f) =>
        `  <details><summary>${mdLinksToHtml(f.q, lctx)}</summary><p>${mdLinksToHtml(f.a, lctx)}</p></details>`,
    )
    .join('\n');
  const finalH2 = pick('final', 'final_en')?.h2 ?? '';
  const finalP = pick('final', 'final_en')?.p ?? '';
  const cta = en ? 'Create event' : 'Создать событие';
  const lines = [
    '<div id="seo-b2b-block">',
    `  <h1>${esc(pick('h1', 'h1_en'))}</h1>`,
    `  <p>${mdLinksToHtml(pick('intro', 'intro_en') ?? '', lctx)}</p>`,
    mapCtaHtml(lang),
    articleSectionsHtml(en ? c.sections_en || c.sections : c.sections, lctx),
  ];
  if (faq) lines.push(faq);
  lines.push(`  <h2>${esc(finalH2)}</h2>`);
  lines.push(`  <p>${mdLinksToHtml(finalP, lctx)}</p>`);
  lines.push(`  <p><a href="${en ? SITE_URL + '/en/' : '/'}">${cta}</a></p>`);
  // Хаб организаторов: входящие ссылки на /org/<id>/ (пусто — блок не печатается)
  const orgHub = orgHubHtml(lang);
  if (orgHub) lines.push(orgHub);
  lines.push('</div>', '');
  return lines.join('\n');
}

/** JSON-LD страницы «Для организаторов»: AboutPage + BreadcrumbList
 * («Главная > Для организаторов», как статьи) + FAQPage (4 Question/Answer
 * из forOrganizers.json) в одном @graph. lang='en' — имена/описание и
 * FAQ из *_en полей, Breadcrumb Home > For organizers. */
function forOrganizersJsonLd(c, url, lang = 'ru') {
  const en = lang === 'en';
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'AboutPage',
        name: en ? c.h1_en || c.h1 : c.h1,
        description: en ? c.description_en || c.description : c.description,
        url,
        inLanguage: en ? 'en' : 'ru',
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: en ? 'Home' : 'Главная', item: `${SITE_URL}${en ? '/en' : ''}/` },
          { '@type': 'ListItem', position: 2, name: en ? 'For organizers' : 'Для организаторов', item: url },
        ],
      },
      {
        '@type': 'FAQPage',
        mainEntity: (en ? c.faq_en || c.faq : c.faq ?? []).map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };
}

/** Хаб организаторов на /for-organizers/: входящие ссылки на опубликованные
 *  профили своего языка. Нужен, пока у профилей нет активных событий — иначе
 *  /org/<id>/ достижим только через sitemap (страницы-сироты).
 *  ЗЕРКАЛО: блок в src/pages/ForOrganizers.tsx (манифест published-orgs.json). */
const ORG_HUB_LIMIT = 20;

function orgHubHtml(lang = 'ru') {
  const en = lang === 'en';
  const items = [...PUBLISHED_ORG_IDS]
    .map((id) => {
      const name = ORG_DISPLAY_NAMES.get(id) ?? '';
      // EN-подпись — транслит: поля name_en у профиля нет
      return { id, label: en ? latinizeOrgName(name) : name };
    })
    .filter((x) => x.label)
    .sort((a, b) => a.label.localeCompare(b.label, en ? 'en' : 'ru'))
    .slice(0, ORG_HUB_LIMIT);
  if (!items.length) return '';
  const links = items
    .map(
      ({ id, label }) =>
        `    <li><a href="${en ? '/en' : ''}/org/${encodeURIComponent(id)}/">${esc(label)}</a></li>`,
    )
    .join('\n');
  return [
    `  <h2>${en ? 'Organizers on MyPins' : 'Организаторы на MyPins'}</h2>`,
    '  <ul>',
    links,
    '  </ul>',
  ].join('\n');
}

/**
 * Статический SEO-блок страницы «О проекте» (id=seo-about-block — как
 * b2b/статьи: main.tsx удаляет его при монтировании SPA): h1 + секции
 * (articleSectionsHtml / mdLinksToHtml — md-ссылки из about.json на города,
 * блог, /for-organizers, почту и Telegram-бот превращаются в <a>).
 * lang='en' (для /en/about/) — секции из sections_en.
 */
function aboutSeoHtml(c, lang = 'ru', ctx = {}) {
  const en = lang === 'en';
  return [
    '<div id="seo-about-block">',
    `  <h1>${esc(en ? c.h1_en || c.h1 : c.h1)}</h1>`,
    mapCtaHtml(lang),
    articleSectionsHtml(en ? c.sections_en || c.sections : c.sections, { ...ctx, lang }),
    '</div>',
    '',
  ].join('\n');
}

/**
 * JSON-LD страницы «О проекте»: AboutPage + Organization (команда MyPins —
 * только реальные факты из about.json: url сайта и email редакции, который
 * показан в видимом блоке) + BreadcrumbList («Главная > О проекте») в одном
 * @graph. Базовый @graph WebSite/Organization из index.html остаётся первым
 * скриптом — на странице /about два ld+json блока (как на остальных).
 * lang='en' (для /en/about/) — name/description из *_en, Breadcrumb Home.
 */
function aboutJsonLd(c, url, lang = 'ru') {
  const en = lang === 'en';
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'AboutPage',
        name: en ? c.h1_en || c.h1 : c.h1,
        description: en ? c.description_en || c.description : c.description,
        url,
        inLanguage: en ? 'en' : 'ru',
      },
      {
        '@type': 'Organization',
        name: 'MyPins',
        url: `${SITE_URL}${en ? '/en' : ''}/`,
        logo: LOGO_URL,
        email: typeof c.email === 'string' && c.email ? c.email : '',
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: en ? 'Home' : 'Главная', item: `${SITE_URL}${en ? '/en' : ''}/` },
          { '@type': 'ListItem', position: 2, name: en ? 'About' : 'О проекте', item: url },
        ],
      },
    ],
  };
}

/** JSON-LD индекса: Blog со списком статей (blogPost). lang='en' — из *_en.
 * blogPost несёт обязательные для Article-разметки поля: image (дефолт —
 * логотип сайта) и author (Organization MyPins) — без них у статей нет права
 * на Article rich-результат. */
function blogIndexJsonLd(articles, lang = 'ru') {
  const en = lang === 'en';
  return {
    '@context': 'https://schema.org',
    '@type': 'Blog',
    name: en ? 'MyPins Blog' : 'Блог MyPins',
    url: `${SITE_URL}${en ? '/en' : ''}/blog/`,
    blogPost: articles.map((a) => ({
      '@type': 'BlogPosting',
      url: `${SITE_URL}${en ? '/en' : ''}/blog/${a.slug}/`,
      headline: en ? a.h1_en || a.h1 : a.h1,
      datePublished: a.datePublished,
      image: LOGO_URL,
      author: {
        '@type': 'Organization',
        name: 'MyPins',
        url: `${SITE_URL}/`,
      },
    })),
  };
}

/** JSON-LD статьи: BlogPosting (автор и издатель — MyPins) + BreadcrumbList.
 * lang='en' (для /en/blog/<slug>) — headline/description из *_en полей,
 * inLanguage 'en', Breadcrumb Home > Blog.
 * image — тот же дефолт, что у og:image статьи (src/lib/seo.ts,
 * applyArticleMeta): логотип сайта. publisher обязателен для Article
 * rich-результата. */
function articleJsonLd(article, url, lang = 'ru') {
  const en = lang === 'en';
  const blogUrl = `${SITE_URL}${en ? '/en' : ''}/blog/`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BlogPosting',
        headline: en ? article.h1_en || article.h1 : article.h1,
        description: en ? article.description_en || article.description : article.description,
        datePublished: article.datePublished,
        dateModified: article.dateModified,
        inLanguage: en ? 'en' : article.lang || 'ru',
        url,
        mainEntityOfPage: url,
        image: LOGO_URL,
        author: {
          '@type': 'Organization',
          name: 'MyPins',
          url: `${SITE_URL}/`,
        },
        publisher: {
          '@type': 'Organization',
          name: 'MyPins',
          url: `${SITE_URL}/`,
          logo: {
            '@type': 'ImageObject',
            url: LOGO_URL,
          },
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: en ? 'Home' : 'Главная', item: `${SITE_URL}${en ? '/en' : ''}/` },
          { '@type': 'ListItem', position: 2, name: en ? 'Blog' : 'Блог', item: blogUrl },
          { '@type': 'ListItem', position: 3, name: en ? article.h1_en || article.h1 : article.h1, item: url },
        ],
      },
    ],
  };
}

// --- Утилиты ---

/** HTML/XML-экранирование (& < > " ') — для значений АТРИБУТОВ meta/link */
function esc(s) {
  // Текст из базы приходит СЫРЫМ: сущности источника («&amp;», «&#8217;»)
  // снимаем здесь, иначе страница печатает их буквально (dot-1255).
  return decodeEntities(String(s))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * JSON-LD в <script type="application/ld+json">: JSON.stringify + замена
 * «<» на \u003c. JSON остаётся ВАЛИДНЫМ (парсится как есть), но строка
 * </script> внутри текста невозможна. HTML-сущностями экранировать нельзя —
 * сломает JSON (проверка приёмки парсит блок).
 */
function ldJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

/**
 * Локальные копии фото (Фаза 2): ключ — исходный URL/путь в Storage,
 * значение — путь от корня сайта. Генерирует scripts/photos-local.mjs.
 * Свои фото отдаём статикой рядом с сайтом — без egress Supabase.
 */
const PHOTO_MAP = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'src/data/photo-map.json'), 'utf8'));
  } catch {
    return {};
  }
})();
const LOCAL_PHOTO_PREFIX = `${SITE_URL}/data/photos/`;

/** photos[i] события: полный http(s)-URL — как есть; путь в bucket →
 *  storage-URL; при наличии локальной копии — статика сайта. Всё, что живёт
 *  в Supabase Storage, отдаём через кэш-CDN (wsrv.nl): Storage считает egress
 *  на каждый запрос, а краулеры дёргают og:image тысячами. */
const IMAGE_CDN = 'https://wsrv.nl/';
const SUPABASE_STORAGE_RE = /^https?:\/\/[^/]+\.supabase\.co\/storage\/v1\/object\/public\//i;

/** Хосты-ИСТОЧНИКИ, которые отдают ОРИГИНАЛ (сотни КБ JPEG без ресайза):
 *  такие картинки гоним через тот же кэш-CDN. Проверено живой пробой:
 *  media.megatix.com.au 312 463 б JPEG → 94 766 б webp (w=800, q=78).
 *  URL с параметрами ресайза (?w=&h=) не трогаем: источник уже отдал
 *  оптимизированный файл, а апскейл до 800 бывает ТЯЖЕЛЕЕ оригинала
 *  (cyprus.bz ?w=516&h=516: 68 100 б → 76 252 б). */
const CDN_ORIGIN_HOSTS = new Set(['media.megatix.com.au']);
const RESIZE_QUERY_RE = /[?&](w|h|width|height|fit|crop|resize|size)=/i;

function imageCdnUrl(url) {
  return `${IMAGE_CDN}?url=${encodeURIComponent(url)}&w=800&output=webp&q=78`;
}

function viaImageCdn(url) {
  if (SUPABASE_STORAGE_RE.test(url)) return imageCdnUrl(url);
  if (CDN_ORIGIN_HOSTS.has(urlHost(url)) && !RESIZE_QUERY_RE.test(url)) {
    return imageCdnUrl(url);
  }
  return url;
}

/** Кэш проверок «локальный файл фото на диске» — absPhoto зовётся на каждое
 *  событие и на каждую пробу, stat на каждый вызов не нужен. */
const LOCAL_PHOTO_EXISTS = new Map();

function absPhoto(p) {
  const s = String(p ?? '').trim();
  if (!s) return '';
  // Локальная копия (Фаза 2): карта ключуется и полным URL, и путём в бакете —
  // активный фид отдаёт полный URL, план фото — относительный путь (см.
  // scripts/lib/photo-path.mjs). Файла нет (не скачался) — ведём себя как
  // раньше: CDN/исходный URL, а не битая ссылка на несуществующую статику.
  const local = lookupLocalPhoto(PHOTO_MAP, s);
  if (local) {
    if (!LOCAL_PHOTO_EXISTS.has(local)) {
      LOCAL_PHOTO_EXISTS.set(local, existsSync(join(ROOT, 'public', local)));
    }
    if (LOCAL_PHOTO_EXISTS.get(local)) return `${SITE_URL}/${local}`;
  }
  const abs = /^https?:\/\//i.test(s)
    ? s
    : `${SUPABASE_URL}/storage/v1/object/public/photos/${s.replace(/^\/+/, '')}`;
  // Заглушка сайта-источника (cyprus.bz/og-default.png, 295 КБ) живая и проходит
  // пробу «мёртвый URL», но это не фото события — в og:image/JSON-LD/страницу не идёт.
  if (isPlaceholderPhoto(abs)) return '';
  return viaImageCdn(abs);
}

/** Текст ошибки для лога сборки: блокировка по квоте — одной строкой, без
 *  тела ответа PostgREST (иначе в логе появляется простыня про 402). */
function logErr(err) {
  const text = String(err?.message ?? err ?? '');
  return isQuotaError(err) || isQuotaText(text) ? 'База недоступна по квоте, пропуск' : text;
}

// --- Картинки событий: только ЖИВЫЕ URL в og:image и JSON-LD image ---

// Параллельность проб доступности фотографий (см. resolveEventImages).
// env-переопределение — для локальной сборки в сети с блокировками: у
// заблокированных хостов проба висит до таймаута, и 4 700 URL при 8 потоках
// идут часами. По умолчанию поведение прежнее (8 / 6000 мс).
const IMAGE_PROBE_CONCURRENCY = Number(process.env.IMAGE_PROBE_CONCURRENCY || 8);
// Таймаут одной пробы, мс (дольше — картинка считается зависшей/мёртвой)
const IMAGE_PROBE_TIMEOUT_MS = Number(process.env.IMAGE_PROBE_TIMEOUT_MS || 6000);
// Сколько первых байт картинки читать ради width/height (заголовок JPEG/PNG/
// WebP/GIF целиком лежит в начале файла; CLS — см. lib/image-size.mjs).
const IMAGE_HEAD_BYTES = 32768;

/** hostname URL в нижнем регистре ('' при невалидном URL) */
function urlHost(u) {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Хосты картинок, ссылки которых ВСЕГДА (или почти всегда) мёртвые в мете:
 * подписанные ссылки Telegram CDN истекают («живой сейчас» ничего не
 * гарантирует — URL отдавал 200/ image/* во время сборки и 404 через минуты),
 * ubudcenter.com отдаёт анти-бот заглушку (202 text/html). Такие URL
 * заменяются на LOGO_URL БЕЗ пробы.
 * ВАЖНО: список общий для статики и SPA — держать синхронно с зеркалом
 * isDeadImageHost в src/lib/seo.ts. */
const DEAD_IMAGE_HOSTS = ['telesco.pe', 'ubudcenter.com'];

/** Хост URL входит в DEAD_IMAGE_HOSTS (равен или поддомен через точку) */
function isDeadImageHost(url) {
  const host = urlHost(url);
  if (!host) return false;
  return DEAD_IMAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * Проба доступности картинки: GET с Range: bytes=0-0 (сервер отдаёт заголовки
 * и минимум тела) и таймаутом IMAGE_PROBE_TIMEOUT_MS. Живая = статус 2xx И
 * Content-Type image/* ИЛИ binary/octet-stream (частый ответ CDN, напр.
 * cdn.evbuc.com отдаёт живые картинки именно так). Сетевая ошибка/таймаут —
 * один повтор (частая причина — обрыв соединения, а не мёртвый URL).
 * Возврат {ok, net, status}.
 */
async function probeImage(url) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { Range: `bytes=0-${IMAGE_HEAD_BYTES - 1}`, Accept: 'image/*,*/*;q=0.8' },
        signal: AbortSignal.timeout(IMAGE_PROBE_TIMEOUT_MS),
      });
      const status = res.status;
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const liveType =
        contentType.startsWith('image/') || contentType.startsWith('binary/octet-stream');
      if (status < 200 || status >= 300 || !liveType) {
        try {
          await res.body?.cancel();
        } catch {
          /* поток уже закрыт — не важно */
        }
      }
      if (status < 200 || status >= 300) return { ok: false, net: false, status };
      if (!liveType) return { ok: false, net: false, status };
      // Размеры фото (CLS): читаем не больше IMAGE_HEAD_BYTES — заголовок
      // JPEG/PNG/WebP/GIF лежит в начале файла, полный файл не нужен.
      // Серверы, игнорирующие Range, отдают поток целиком — обрываем сами.
      let head = new Uint8Array(0);
      const reader = res.body?.getReader?.();
      if (reader) {
        while (head.length < IMAGE_HEAD_BYTES) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || !value.length) continue;
          const merged = new Uint8Array(Math.min(IMAGE_HEAD_BYTES, head.length + value.length));
          merged.set(head, 0);
          merged.set(value.subarray(0, merged.length - head.length), head.length);
          head = merged;
        }
        try {
          await reader.cancel();
        } catch {
          /* поток уже закрыт — не важно */
        }
      } else {
        try {
          await res.body?.cancel();
        } catch {
          /* поток уже закрыт — не важно */
        }
      }
      const size = head.length ? imageSizeFromBytes(head) : null;
      return { ok: true, net: false, status, width: size?.width, height: size?.height };
    } catch (e) {
      last = e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
    }
  }
  return { ok: false, net: true, status: null, error: last };
}

/**
 * Карта «URL картинки → живой URL» по всем событиям сборки. Ключ — абсолютный
 * URL, как его видит страница (absPhoto: http(s) как есть, путь в bucket →
 * storage-URL). Живые ссылки остаются собой; пустое фото, ссылки мёртвых
 * хостов (DEAD_IMAGE_HOSTS, без пробы — см. isDeadImageHost) и провалившие
 * пробу → LOGO_URL. Пробы только для УНИКАЛЬНЫХ URL, конкурентность
 * IMAGE_PROBE_CONCURRENCY.
 * Защита: если >=80% проб упали сетевой ошибкой (в сборке нет внешней сети) —
 * возвращаем null: подмена в ЭТОМ билде отключена (прежнее поведение: фото как
 * есть, пусто → логотип), в лог warning.
 */
async function resolveEventImages(events) {
  const urls = new Set();
  for (const ev of events) {
    const abs = absPhoto(Array.isArray(ev.photos) ? ev.photos[0] : '');
    if (abs) urls.add(abs);
  }
  const map = new Map();
  const deadHost = [];
  const toProbe = [];
  for (const url of urls) {
    // Локальная статика сайта: файл уже в сборке, проба не нужна (и не тратит
    // сеть сборки). Это путь Фазы 2 — основная масса фото. Размеры берём из
    // самого файла: браузер иначе не резервирует место (CLS).
    if (url.startsWith(LOCAL_PHOTO_PREFIX)) {
      map.set(url, url);
      try {
        const rel = decodeURIComponent(url.slice(LOCAL_PHOTO_PREFIX.length));
        if (!rel.includes('..')) {
          const buf = readFileSync(join(DIST, 'data', 'photos', rel)).subarray(0, IMAGE_HEAD_BYTES);
          const size = imageSizeFromBytes(buf);
          if (size) setPhotoSize(url, size.width, size.height);
        }
      } catch {
        /* файла нет / имя не разобралось — размер не печатаем, фото как раньше */
      }
    }
    else if (isDeadImageHost(url)) deadHost.push(url);
    else toProbe.push(url);
  }
  for (const url of deadHost) map.set(url, LOGO_URL);
  let dead = 0;
  let netErrors = 0;
  let next = 0;
  const worker = async () => {
    while (next < toProbe.length) {
      const url = toProbe[next];
      next += 1;
      const r = await probeImage(url);
      if (r.ok) {
        map.set(url, url);
        if (r.width && r.height) setPhotoSize(url, r.width, r.height);
      } else {
        map.set(url, LOGO_URL);
        dead += 1;
        if (r.net) netErrors += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: IMAGE_PROBE_CONCURRENCY }, worker));
  console.log(
    `[images] probed ${toProbe.length} unique, dead ${dead + deadHost.length} -> LOGO_URL (мёртвый хост без пробы: ${deadHost.length}, из них провал пробы: ${dead}); размеры известны у ${photoSizeCount()} из ${urls.size}`,
  );
  if (toProbe.length >= 10 && netErrors / toProbe.length >= 0.8) {
    console.warn(
      `[images] ${netErrors}/${toProbe.length} проб — сетевые ошибки: похоже, в сборке нет внешней сети. Подмена картинок ОТКЛЮЧЕНА (прежнее поведение).`,
    );
    return null;
  }
  return map;
}

/**
 * og:image и JSON-LD image события — ОДИН и тот же URL: результат проб
 * (resolveEventImages). Пустое фото → LOGO_URL. map === null (сеть недоступна в
 * сборке) → прежнее поведение (абсолютный URL фото как есть, пусто → логотип).
 */
function eventImage(ev, map) {
  const abs = absPhoto(Array.isArray(ev.photos) ? ev.photos[0] : '');
  if (!abs) return LOGO_URL;
  if (!map) return abs;
  return map.get(abs) || abs;
}

const RU_MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const EN_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** «2026-09-05» → «5 сентября 2026» (без часовых поясов) */
function ruDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso;
  const [, y, mo, d] = m;
  const month = RU_MONTHS[Number(mo) - 1];
  return month ? `${Number(d)} ${month} ${y}` : iso;
}

/** «2026-09-05» → «September 5, 2026» (EN, без часовых поясов) */
function enDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso;
  const [, y, mo, d] = m;
  const month = EN_MONTHS[Number(mo) - 1];
  return month ? `${month} ${Number(d)}, ${y}` : iso;
}

// Короткие месяцы — ТОЛЬКО для title: дата сжимается, чтобы название события
// влезло целиком (каскад в src/lib/titleCore.mjs). Description, крошки,
// JSON-LD и видимый текст продолжают печатать полную дату.
const RU_MONTHS_SHORT = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
];

const EN_MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** «2026-09-05» → «5 сен 2026» (короткая форма для title, год обязателен) */
function ruDateShort(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso;
  const [, y, mo, d] = m;
  const month = RU_MONTHS_SHORT[Number(mo) - 1];
  return month ? `${Number(d)} ${month} ${y}` : iso;
}

/** «2026-09-05» → «Sep 5, 2026» (короткая форма для title, год обязателен) */
function enDateShort(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso;
  const [, y, mo, d] = m;
  const month = EN_MONTHS_SHORT[Number(mo) - 1];
  return month ? `${month} ${Number(d)}, ${y}` : iso;
}

/** Дата+время на языке страницы: «5 сентября 2026, 17:00» / «September 5, 2026, 5:00 PM» */
function localizedDateTime(iso, time, lang) {
  const date = lang === 'en' ? enDate(iso) : ruDate(iso);
  if (!time) return date;
  if (lang !== 'en') {
    // RU: 24-часовое время БЕЗ секунд — «19:00:00» → «19:00»
    const rh = /^(\d{1,2}):(\d{2})/.exec(time);
    return `${date}, ${rh ? `${rh[1]}:${rh[2]}` : time}`;
  }
  // 24-часовое время из БД → 12-часовое для EN (как в SPA en.ts)
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!m) return `${date}, ${time}`;
  let h = Number(m[1]);
  const min = m[2];
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${date}, ${h}:${min} ${ap}`;
}

/** +N дней к ISO-дате (Date.UTC нормализует переполнение месяца/года) */
function addDaysIso(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Время к виду HH:MM:SS для СРАВНЕНИЯ (в вывод не идёт: в JSON-LD уходит
 *  исходное значение поля, как у startDate). Не распозналось — пустая строка. */
function normTime(t) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(t ?? '').trim());
  if (!m) return '';
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}`;
}

/**
 * Конец КОНКРЕТНОГО вхождения для JSON-LD endDate (без него Google считает
 * событие однодневным и не показывает интервал).
 *
 * ВАЖНО: events.end_date здесь НЕ используется — это конец СЕРИИ/периода
 * (см. src/lib/dates.ts: «серия закончилась»), а не конец вхождения. У 44
 * активных событий end_date <> start_date (все — weekly-серии), и подстановка
 * end_date дала бы в разметке «класс длится 12 дней».
 *
 * Правила (дата — sd = ближайшее вхождение, та же, что у startDate):
 *   * end_time пусто / не разобралось / равно start_time (в данных это
 *     заглушка «23:59:00») → null: ключ endDate не выводим вообще;
 *   * end_time > start_time → "<sd>T<end_time>";
 *   * end_time < start_time (переход через полночь) → "<sd + 1 день>T<end_time>".
 * Нет start_time — длительность неопределима (startDate без времени) → null.
 */
// Часовой пояс карточки → смещение для JSON-LD. Google рекомендует offset в
// startDate/endDate: без него «2027-01-24T20:30» неоднозначен (UTC? местное?),
// а сайт мультипоясный (Бали +08, Кипр +02/+03, Вьетнам +07). Смещение берём из
// Intl по поясу города и ДАТЕ вхождения (переходы на летнее время учитываются),
// два прохода — на случай границы перехода.
const OFFSET_FMT = new Map();
function zoneOffsetMinutes(zone, ms) {
  let f = OFFSET_FMT.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    OFFSET_FMT.set(zone, f);
  }
  const part = f.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName');
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part ? part.value : '');
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}
/** '+02:00' для местного времени isoLocal ('2027-01-24T20:30[:ss]') в поясе города. */
function localOffsetSuffix(city, isoLocal) {
  if (!isoLocal || !isoLocal.includes('T')) return '';
  const base = Date.parse(`${isoLocal}Z`);
  if (!Number.isFinite(base)) return '';
  const zone = cityZone(city);
  let off = zoneOffsetMinutes(zone, base);
  const off2 = zoneOffsetMinutes(zone, base - off * 60000);
  if (off2 !== off) off = off2;
  const abs = Math.abs(off);
  return `${off < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function occurrenceEnd(sd, startTime, endTime) {
  if (!sd) return null;
  const st = normTime(startTime);
  const et = normTime(endTime);
  if (!st || !et || et === st) return null;
  const raw = String(endTime).trim();
  return et > st ? `${sd}T${raw}` : `${addDaysIso(sd, 1)}T${raw}`;
}

/** ISO-дата (YYYY-MM-DD) -> день недели по ISO: 1=Пн … 7=Вс (UTC, без TZ) */
function isoDayOfWeek(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

/**
 * Ближайшее БУДУЩЕЕ вхождение повторяющегося события для JSON-LD startDate.
 * Семантика как в src/lib/recurrence.ts (recurrenceMatchesDate, isoDayOfWeek),
 * но ищем от max(start_date, todayIso) ВПЕРЁД: разовое событие (нет
 * recurrence) — start_date как есть; daily — первый же день; weekly — первый
 * день, чей день недели в days; горизонт — end_date (включительно) или +90
 * дней от todayIso для бессрочных серий. Вхождение не найдено (серия
 * кончилась / нужного дня недели нет) — fallback на start_date (как раньше).
 */
function nextOccurrenceDate(ev, todayIso) {
  const r = ev.recurrence && typeof ev.recurrence === 'object' ? ev.recurrence : null;
  const first = typeof ev.start_date === 'string' && ev.start_date ? ev.start_date : '';
  if (!r || !first) return first || todayIso;
  const from = first > todayIso ? first : todayIso;
  const hasEnd = typeof ev.end_date === 'string' && ev.end_date.length > 0;
  // Прошедший end_date у регулярки — это ОКНО ОБЪЯВЛЕНИЯ источника, а не конец
  // серии (класс «зомби», запуск 982): карточка была active, но невидима на
  // карте. Такой серии горизонт = +90 дней, как у бессрочной.
  const horizon = hasEnd && ev.end_date >= todayIso ? ev.end_date : addDaysIso(todayIso, 90);
  let d = from;
  let guard = 0;
  while (d <= horizon && guard < 10000) {
    if (r.freq === 'daily') return d;
    if ((r.days ?? []).includes(isoDayOfWeek(d))) return d;
    d = addDaysIso(d, 1);
    guard += 1;
  }
  return first;
}

/**
 * Событие имеет право стоять в витрине «Ближайшие события»: у него есть
 * вхождение не раньше сегодня (разовое — start_date, серия — nextOccurrenceDate)
 * ИЛИ оно ещё идёт (end_date >= сегодня). Без этого гейта блок заполняли
 * ПРОШЕДШИЕ события: сортировка по дате ставит самые старые первыми, и на
 * /cyprus/ 28.11.2026 все 8 позиций «Ближайшие события» были за 09–31 октября,
 * те же даты уходили в ItemList JSON-LD. Расписание/архивные блоки это не
 * касается — там прошедшие события законны.
 */
function isUpcomingOrOngoing(ev, todayIso) {
  const occ = nextOccurrenceDate(ev, todayIso);
  if (typeof occ === 'string' && occ.slice(0, 10) >= todayIso) return true;
  const last = typeof ev.end_date === 'string' ? ev.end_date.slice(0, 10) : '';
  return Boolean(last) && last >= todayIso;
}

/** Обрезка без разрыва суррогатной пары (эмодзи) */
function cutSafe(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const code = cut.charCodeAt(cut.length - 1);
  // Высокий суррогат без низкого — отрезать, чтобы не писать U+FFFD
  return code >= 0xd800 && code <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Убрать HTML-теги и схлопнуть пробелы/переносы (описания в meta и JSON-LD) */
function cleanText(text) {
  // decodeEntities — до снятия тегов: «&#8217;» в тексте источника иначе
  // доезжает до meta/JSON-LD буквально (dot-1255).
  return decodeEntities(String(text ?? ''))
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Вычистить HTML/переносы, обрезать по границе слова (title ~65, desc ~140) */
function snippet(text, max) {
  const clean = cleanText(text);
  if (!clean) return '';
  if (clean.length <= max) return clean;
  const cut = cutSafe(clean, max);
  const space = cut.lastIndexOf(' ');
  const head = (space > max * 0.6 ? cut.slice(0, space) : cut)
    .replace(/[\s,.;:—–-]+$/, '')
    .trim();
  return `${head}…`;
}

/** «…» в конце ≤ max: snippet() может вернуть max+1 знак (обрезка по слову
 *  плюс многоточие), а meta description обязан укладываться в 160. */
function trimToMax(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  const head = (space > max * 0.6 ? cut.slice(0, space) : cut)
    .replace(/[\s,.;:—–-]+$/, '')
    .trim();
  return `${head}…`;
}

/** Границы осмысленного description страницы организатора (критерий SEO:
 *  ни 24-знаковых заглушек, ни простыней). */
const ORG_DESC_MIN = 110;
const ORG_DESC_MAX = 160;

/** Добивка шаблона, если имя организатора короткое и текст не дотянул до 110 */
const ORG_DESC_TAIL = {
  ru: ' Все события организатора — на интерактивной карте MyPins.',
  en: ' All organizer events are on the MyPins interactive map.',
};

/** Признак кириллицы: в meta EN-страницы её быть не должно */
const ORG_CYRILLIC_RE = /[\u0400-\u04FF]/;

/** Кириллица → латиница для EN-меты организатора (display_name в профиле
 *  русский, а имя в мете EN-страницы обязано быть латиницей). */
const ORG_TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g',
};

function latinizeOrgName(text) {
  let out = '';
  for (const ch of String(text ?? '')) {
    const lower = ch.toLowerCase();
    const tr = ORG_TRANSLIT[lower];
    if (tr === undefined) {
      out += ch;
      continue;
    }
    out += ch !== lower && tr ? tr[0].toUpperCase() + tr.slice(1) : tr;
  }
  return cleanText(out);
}

/**
 * Meta description страницы /org/<id>/ (RU) и /en/org/<id>/ (EN).
 * Правило: содержательный bio (≥70 знаков) — как раньше, обрезка до 155;
 * иначе шаблон «имя — организатор событий на MyPins» + bio (если есть) +
 * «Афиша событий на карте: даты, места и цены», с добивкой до 110 знаков и
 * жёстким потолком 160. ЗЕРКАЛО: orgSeoDescription в src/lib/seo.ts.
 */
function orgSeoDescription(name, bio, lang = 'ru') {
  const en = lang === 'en';
  let cleanName = cleanText(name) || (en ? 'Organizer' : 'Организатор');
  // EN-мета: кириллицы быть не должно — русское имя транслитерируем
  if (en && ORG_CYRILLIC_RE.test(cleanName)) {
    cleanName = latinizeOrgName(cleanName);
    if (!cleanName || ORG_CYRILLIC_RE.test(cleanName)) cleanName = 'Organizer';
  }
  let cleanBio = cleanText(bio);
  // EN: bio берём только если он латиницей; русский bio пропускаем целиком
  if (en && ORG_CYRILLIC_RE.test(cleanBio)) cleanBio = '';
  if (cleanBio.length >= 70) {
    // Содержательный bio — как раньше, но не короче нижней границы (bio
    // 70–109 знаков иначе дал бы description < 110). Точка перед добивкой
    // обязательна: иначе хвост приклеивается к последнему слову bio
    // («…все материалы включены Все события организатора…»).
    const body = /[.!?…]$/.test(cleanBio) ? cleanBio : `${cleanBio}.`;
    let t = snippet(body, 155);
    if (t.length < ORG_DESC_MIN) t += ORG_DESC_TAIL[en ? 'en' : 'ru'];
    return trimToMax(t, ORG_DESC_MAX);
  }
  // bio в шаблон — с точкой на конце, но без двойной, если она уже есть
  const bioPart = cleanBio ? ` ${/[.!?…]$/.test(cleanBio) ? cleanBio : `${cleanBio}.`}` : '';
  let text = en
    ? `${cleanName} — event organizer on MyPins.${bioPart} Event listings on the map: dates, venues and prices.`
    : `${cleanName} — организатор событий на MyPins.${bioPart} Афиша событий на карте: даты, места и цены.`;
  if (text.length < ORG_DESC_MIN) text += ORG_DESC_TAIL[en ? 'en' : 'ru'];
  return trimToMax(text, ORG_DESC_MAX);
}

/** Заголовок событийной страницы: НАЗВАНИЕ сохраняется целиком, пока влезает в
 * 65 знаков; сжимается хвост — сначала дата (короткая форма), потом город, и
 * только последним режется название. snippet() режет строку с конца, поэтому
 * собрать «название — дата · город» и отдать в snippet(…, 65) нельзя: длинное
 * название съедало сначала город, потом дату (713 страниц без года, пары RU/EN
 * одного события с идентичным заголовком). Каскад — в общем модуле
 * src/lib/titleCore.mjs: тот же расчёт делает SPA (src/lib/seo.ts). */

function eventTitle(name, date, city, lang = 'ru', cityShort = '', dateShort = '') {
  // Формула — в общем модуле (src/lib/titleCore.mjs): тот же расчёт делает SPA,
  // иначе head статики и DOM после гидратации расходятся. Здесь только чистка
  // исходного названия (сущности/теги) — она у статики и SPA своя.
  const cleanName = cleanText(name) || (lang === 'en' ? 'Event' : 'Событие');
  return eventTitleCore(cleanName, date, city, lang, cityShort, dateShort);
}

/**
 * Распознавание города события по ev.city → русское имя и путь городской
 * страницы для хлебной крошки. Регистронезависимо, поиск подстроки в
 * lowercase-строке. Районы Бали (Убуд, Чангу, Семиньяк, Кута, Денпасар,
 * Гианьяр) и «Bali»/«бали» → Бали. Не распознано → null (крошка из 2 звеньев).
 */
/** Пути, входящие в кипрскую страну /cyprus/ (сама страна + города со своей
 *  посадочной): страна показывает ВСЕ кипрские события, города — только свои. */
const CYPRUS_PAGE_PATHS = new Set(['cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos']);

function cityCrumb(rawCity) {
  const city = String(rawCity ?? '').toLowerCase();
  if (!city) return null;
  if (city.includes('нячанг') || city.includes('nha trang')) {
    return { name: 'Нячанг', path: 'nha-trang' };
  }
  if (city.includes('дананг') || city.includes('da nang') || city.includes('danang')) {
    return { name: 'Дананг', path: 'da-nang' };
  }
  const baliKeys = [
    'бали', 'bali', 'ubud', 'убуд', 'canggu', 'чангу',
    'seminyak', 'семиньяк', 'kuta', 'кута', 'denpasar', 'gianyar',
  ];
  if (baliKeys.some((k) => city.includes(k))) {
    return { name: 'Бали', path: 'bali' };
  }
  // Кипр: городская страница одна на всю страну (/cyprus/) — отдельные города
  // публикуем только когда в городе наберётся >=25 активных событий, иначе это
  // тонкий контент. Распознаём и страну, и кипрские города (в поле city данные
  // приходят как «Лимасол, Кипр», поэтому «кипр»/«cyprus» — основной ключ).
  const cyprusKeys = [
    'кипр', 'cyprus',
    'лимасол', 'limassol', 'lemesos', 'lemessos',
    'никосия', 'nicosia', 'lefkosia', 'lefkosa', 'strovolos', 'latsia',
    'ларнака', 'larnaca', 'larnaka',
    'пафос', 'paphos', 'pafos', 'peyia', 'pegeia', 'kouklia',
    'фамагуста', 'famagusta', 'ammochostos',
    'ая-напа', 'ая напа', 'ayia napa', 'agia napa', 'ayanapa',
    'паралимни', 'paralimni', 'протарас', 'protaras', 'дериния', 'deryneia',
    'полис', 'polis', 'latchi', 'sotira', 'geroskipou',
  ];
  // Кипрские города со своей посадочной (beta 1.23) — проверяем ДО страны.
  if (city.includes('никосия') || city.includes('nicosia') ||
      city.includes('lefkosia') || city.includes('lefkosa') ||
      city.includes('strovolos') || city.includes('latsia')) {
    return { name: 'Никосия', path: 'nicosia' };
  }
  if (city.includes('лимасол') || city.includes('limassol') ||
      city.includes('lemesos') || city.includes('lemessos')) {
    return { name: 'Лимасол', path: 'limassol' };
  }
  if (city.includes('ларнака') || city.includes('larnaca') || city.includes('larnaka')) {
    return { name: 'Ларнака', path: 'larnaca' };
  }
  if (city.includes('пафос') || city.includes('paphos') || city.includes('pafos') ||
      city.includes('peyia') || city.includes('pegeia') || city.includes('kouklia')) {
    return { name: 'Пафос', path: 'paphos' };
  }
  if (cyprusKeys.some((k) => city.includes(k))) {
    return { name: 'Кипр', path: 'cyprus' };
  }
  return null;
}

/** EN-имя города для EN-версий (крошка, title/description событий): ключ =
 * path городской страницы cityCrumb, значение — как labelEn в config. */
const CITY_NAME_EN = {
  bali: 'Bali',
  'da-nang': 'Da Nang',
  'nha-trang': 'Nha Trang',
  cyprus: 'Cyprus',
  nicosia: 'Nicosia',
  limassol: 'Limassol',
  larnaca: 'Larnaca',
  paphos: 'Paphos',
};

/** RU-имя города в ПРЕДЛОЖНОМ падеже для строки «Ещё события <город>: афиша»
 * (предлог хранится в метке целиком — у «Бали» он «на», а не «в»). Зеркало
 * CITY_NAME_RU_LOCATIVE в src/lib/address.ts — менять синхронно. Новый город
 * добавлять сюда же; нераспознанный город → блока нет (cityCrumbLink = null). */
const CITY_NAME_RU_LOCATIVE = {
  bali: 'на Бали',
  'da-nang': 'в Дананге',
  'nha-trang': 'в Нячанге',
  cyprus: 'на Кипре',
  nicosia: 'в Никосии',
  limassol: 'в Лимасоле',
  larnaca: 'в Ларнаке',
  paphos: 'в Пафосе',
};

/** Кипрские города, которые выводим в мете события (RU/EN). Распознавание —
 * подстрока в lowercase-строке ev.city, регистр не важен; порядок проверок
 * задан вручную (Никосия → Лимасол → Пафос → Ларнака → Ая-Напа → Фамагуста →
 * Протарас → Паралимни → Полис): у «Протарас, Паралимни» побеждает Протарас,
 * у Паралимни ключа «фамагуста» нет. Городская страница у Кипра одна
 * (/cyprus/), поэтому эти имена идут ТОЛЬКО в title/description/адрес/JSON-LD
 * события; крошка, hub-ссылки и «Ещё события в …» остаются CITY_NAME_EN.
 * Город вне списка (Платрес, Агридия, Иерокипия …) → null, мета остаётся
 * «Кипр»/«Cyprus» — список расширяем по мере надобности.
 * ЗЕРКАЛО: src/lib/address.ts (CYPRUS_TOWNS) — менять оба файла. */
const CYPRUS_TOWNS = [
  { ru: 'Никосия', en: 'Nicosia', keys: ['никосия', 'nicosia', 'lefkosia', 'lefkosa', 'strovolos', 'latsia'] },
  { ru: 'Лимасол', en: 'Limassol', keys: ['лимасол', 'limassol', 'lemesos', 'lemessos'] },
  { ru: 'Пафос', en: 'Paphos', keys: ['пафос', 'paphos', 'pafos', 'peyia', 'pegeia', 'kouklia', 'geroskipou'] },
  { ru: 'Ларнака', en: 'Larnaca', keys: ['ларнака', 'larnaca', 'larnaka'] },
  { ru: 'Ая-Напа', en: 'Ayia Napa', keys: ['ая-напа', 'ая напа', 'ayia napa', 'agia napa', 'ayanapa'] },
  { ru: 'Фамагуста', en: 'Famagusta', keys: ['фамагуста', 'famagusta', 'ammochostos'] },
  { ru: 'Протарас', en: 'Protaras', keys: ['протарас', 'protaras'] },
  { ru: 'Паралимни', en: 'Paralimni', keys: ['паралимни', 'paralimni', 'sotira', 'deryneia', 'дериния'] },
  { ru: 'Полис', en: 'Polis', keys: ['полис', 'polis', 'latchi'] },
];

/** Кипрский город события по свободному тексту ev.city: {ru, en} или null */
function cyprusTown(rawCity) {
  const city = String(rawCity ?? '').toLowerCase();
  if (!city) return null;
  for (const town of CYPRUS_TOWNS) {
    if (town.keys.some((k) => city.includes(k))) return town;
  }
  return null;
}

/** EN-имя города для title/JSON-LD addressLocality: Кипр → город (не
 * распознан — «Cyprus», как было), прочие города — CITY_NAME_EN. Город не
 * распознан вовсе → '' (суффикса города в мете нет). */
function cityEnLabel(rawCity) {
  const crumb = cityCrumb(rawCity);
  if (!crumb) return '';
  if (CYPRUS_PAGE_PATHS.has(crumb.path)) return (cyprusTown(rawCity) || {}).en || 'Cyprus';
  return CITY_NAME_EN[crumb.path] || crumb.name;
}

/**
 * Имя города для страницы языка lang: RU — как в данных (ev.city, мета RU не
 * меняется), EN — cityEnLabel (Кипр → город, Нячанг→Nha Trang, Дананг→Da Nang,
 * Бали и районы→Bali). Город не распознан → исходная строка (не пустая),
 * локализуется только название города, свободный текст адреса
 * (улица/заведение) остаётся как в данных.
 */
function cityLabel(rawCity, lang) {
  const raw = String(rawCity ?? '').trim();
  if (lang !== 'en') return raw;
  return cityEnLabel(raw) || raw;
}

/** Части EN-префикса описания события: у Кипра страна в описании обязательна
 * («Nicosia, Cyprus, October 9, 2026.»), у остальных городов — только имя
 * (как было: «Bali, October 9, 2026.»). Город не распознан → [] (в префиксе
 * остаётся одна дата). */
function enCityPrefixParts(rawCity) {
  const crumb = cityCrumb(rawCity);
  if (!crumb) return [];
  if (CYPRUS_PAGE_PATHS.has(crumb.path)) {
    const town = cyprusTown(rawCity);
    return town ? [town.en, 'Cyprus'] : ['Cyprus'];
  }
  const name = CITY_NAME_EN[crumb.path] || crumb.name;
  return name ? [name] : [];
}

/**
 * Ссылка на городскую страницу события для видимой хлебной крошки и строки
 * «Ещё события в <город>»: локализованное имя города по языку страницы
 * (RU — crumb.name, EN — CITY_NAME_EN) и ОТНОСИТЕЛЬНЫЙ href городской
 * страницы своего языка (/bali/ для RU, /en/bali/ для EN — как страницы
 * sitemap). Город не распознан → null: ссылку на несуществующую городскую
 * страницу не создаём.
 */
function cityCrumbLink(rawCity, lang) {
  const crumb = cityCrumb(rawCity);
  if (!crumb) return null;
  const en = lang === 'en';
  const name = en ? CITY_NAME_EN[crumb.path] || crumb.name : crumb.name;
  // Кипрские города со своей посадочной: в крошке между «Главная» и городом
  // стоит страна — «Главная › Кипр › Лимасол › событие» (beta 1.23).
  const parent =
    crumb.path !== 'cyprus' && CYPRUS_PAGE_PATHS.has(crumb.path)
      ? { name: en ? 'Cyprus' : 'Кипр', path: 'cyprus', href: `${en ? '/en' : ''}/cyprus/` }
      : null;
  return { name, path: crumb.path, href: `${en ? '/en' : ''}/${crumb.path}/`, parent };
}

/**
 * RU-локатив для части «в городе» фактового описания (eventFactsText):
 * «в Лимасоле», «в Дананге», «на Бали». У Кипра в ev.city приходит
 * «Лимасол, Кипр» — город берём из CYPRUS_TOWNS (cityCrumb даёт только
 * страну), иначе «на Кипре». Город не распознан → '' (часть опускается).
 * ЗЕРКАЛО: cityLocativeRu в src/lib/address.ts — менять оба файла.
 */
const CYPRUS_TOWN_LOC_RU = {
  'Никосия': 'в Никосии',
  'Лимасол': 'в Лимасоле',
  'Пафос': 'в Пафосе',
  'Ларнака': 'в Ларнаке',
  'Ая-Напа': 'в Ая-Напе',
  'Фамагуста': 'в Фамагусте',
  'Протарас': 'в Протарасе',
  'Паралимни': 'в Паралимни',
  'Полис': 'в Полисе',
};

/** Предложный падеж города для фактового описания; '' — город не распознан */
function cityLocativeRu(rawCity) {
  const crumb = cityCrumb(rawCity);
  if (!crumb) return '';
  if (crumb.path === 'cyprus') {
    const town = cyprusTown(rawCity);
    return (town && CYPRUS_TOWN_LOC_RU[town.ru]) || CITY_NAME_RU_LOCATIVE.cyprus;
  }
  return CITY_NAME_RU_LOCATIVE[crumb.path] || '';
}

/** Подписи видимой хлебной крошки (как в JSON-LD: Home/Главная) */
const CRUMB_TEXT = {
  ru: {
    aria: 'Хлебные крошки',
    home: 'Главная',
    more: 'Ещё события',
    poster: 'афиша',
  },
  en: {
    aria: 'Breadcrumbs',
    home: 'Home',
    more: 'More events in',
    poster: "what's on",
  },
};

/** RU→EN названия стран/регионов, которые встречаются ВНУТРИ свободного
 * текста адреса (сборщик пишет их по-русски: «…, Bali 80361, Индонезия»).
 * Замена на EN-страницах — по границам слов, регистронезависимо. */
const COUNTRY_NAME_EN = {
  индонезия: 'Indonesia',
  вьетнам: 'Vietnam',
  мьянма: 'Myanmar',
  малайзия: 'Malaysia',
  таиланд: 'Thailand',
  камбоджа: 'Cambodia',
  сингапур: 'Singapore',
  филиппины: 'Philippines',
  кипр: 'Cyprus',
};

/** Признак остаточной кириллицы в строке адреса */
const CYRILLIC_RE = /[\u0400-\u04FF]/;

/** Страна в конце строки адреса/города («Никосия, Кипр» → «Никосия»,
 * «Gloria Gallery, Nicosia, Cyprus» → «…, Nicosia»). Нужна кипрским событиям:
 * страна живёт в addressCountry («CY»), а в addressLocality/streetAddress её
 * не повторяем. Не кипрским событиям функция не применяется. */
const COUNTRY_TAIL_RE = /,\s*(?:Кипр|Cyprus)\s*$/i;

function stripCountryTail(text) {
  return String(text ?? '').replace(COUNTRY_TAIL_RE, '').trim();
}

/** ISO 3166-1 alpha-2 страна для addressCountry по поясу города карточки.
 * Зачем: у 129 живых карточек (Бали 103, Нячанг 14, Дананг 12) поле `country`
 * пустое (Кипр приходит текстом «cyprus» и закрыт веткой isCyprus), из-за чего
 * Place.address печатался без addressCountry — неполный PostalAddress для Google.
 * Пояс однозначно задаёт страну: Бали → ID, Вьетнам → VN. Готовый ISO-код из
 * данных имеет приоритет над поясом, если он валиден. */
const COUNTRY_BY_ZONE = new Map([
  ['Asia/Makassar', 'ID'],
  ['Asia/Ho_Chi_Minh', 'VN'],
  ['Europe/Nicosia', 'CY'],
]);

export function isoCountryCode(city, raw) {
  const clean = String(raw ?? '').trim();
  const fromData = /^[A-Za-z]{2}$/.test(clean) ? clean.toUpperCase() : '';
  const fromZone = COUNTRY_BY_ZONE.get(cityZone(String(city ?? ''))) || '';
  return fromData || fromZone;
}

/** Показывать на EN-странице только EN-имя города, если RU-фрагмент адреса
 * перевести нечем: город распознан (cityCrumb), а в строке после замены
 * названий стран осталась кириллица. false — сохранять RU-фрагмент как есть. */
const EN_DROP_UNTRANSLATED_ADDRESS = true;

/** Есть ли needle в hay как отдельное слово (границы — не буквы, регистр не
 * важен): «Bali» находится в «…, Bali 80361», но не в «Balinese». */
function hasWord(hay, needle) {
  if (!hay || !needle) return false;
  const esc = String(needle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}])${esc}(?![\\p{L}])`, 'iu').test(String(hay));
}

/** Локализует RU-названия стран внутри адреса: «…, Индонезия» → «…, Indonesia» */
function localizeCountryNames(text) {
  let out = String(text ?? '');
  for (const [ru, en] of Object.entries(COUNTRY_NAME_EN)) {
    out = out.replace(new RegExp(`(?<![\\p{L}])${ru}(?![\\p{L}])`, 'giu'), en);
  }
  return out;
}

/** Убирает ХВОСТОВОЙ повтор города в адресе, если город уже назван раньше
 * («Culture House of Labor Da Nang, …, Hai Chau, Da Nang» → «…, Hai Chau»;
 * «Vega City Nha Trang, …, Vinh Hoa Ward, Nha Trang City» → «…, Vinh Hoa
 * Ward»). Дубли приходят из данных: сборщик приписывал город к адресу.
 * Сегмент убирается, только если это последний сегмент, он содержит EN-имя
 * города И имя города есть до него — адрес без города не остаётся. */
function stripRedundantCityTail(text, city) {
  if (!city || !text) return text;
  const i = text.lastIndexOf(',');
  if (i < 0) return text;
  const head = text.slice(0, i).trim();
  const tail = text.slice(i + 1).trim();
  if (!hasWord(tail, city) || !hasWord(head, city)) return text;
  return head;
}

/**
 * Адрес для показа/разметки на странице языка lang (адрес, ev, язык).
 * RU — как раньше: строка адреса из данных; город приписывается, если его
 * там ещё нет (сравнение по хвосту строки), свободный текст не трогаем.
 * EN — (a) RU-названия стран внутри адреса локализуются (localizeCountryNames);
 * (b) EN-город НЕ приписывается, если уже есть в строке отдельным словом
 * (убирает двойной «…, Indonesia, Bali»); (c) если после (a)-(b) осталась
 * кириллица И город распознан (cityCrumb) — возвращается только EN-имя города
 * (EN_DROP_UNTRANSLATED_ADDRESS), RU-фрагмент не выводится; (d) город не
 * распознан — строка как в данных; (e) Кипр — в конце адреса ОДИН раз стоит
 * страна («<адрес>, <Город>, Cyprus», «, Кипр» из данных переводится), пустой
 * адрес → «<Город>, Cyprus» (раньше отдавали просто «Cyprus»). Пустой адрес →
 * город (как раньше).
 * Один и тот же результат идут в <address> (eventSeoHtml) и в JSON-LD
 * (location.name и location.address.streetAddress).
 */
function placeLabel(address, ev, lang) {
  const raw = String(address ?? '').trim();
  const cityL = cityLabel(ev ? ev.city : '', lang);
  if (lang !== 'en') {
    if (!raw) return cityL;
    if (
      cityL &&
      !raw.toLowerCase().endsWith(`, ${cityL.toLowerCase()}`) &&
      raw.toLowerCase() !== cityL.toLowerCase()
    ) {
      return `${raw}, ${cityL}`;
    }
    return raw;
  }
  let place = localizeCountryNames(raw);
  // Кипр: страна в данных идёт хвостом адреса («Axiou, Лимасол, Кипр») —
  // убираем её из свободного текста и приписываем ниже по-английски один раз.
  const crumb = cityCrumb(ev ? ev.city : '');
  const isCyprus = !!crumb && CYPRUS_PAGE_PATHS.has(crumb.path);
  if (isCyprus) place = stripCountryTail(place);
  place = stripRedundantCityTail(place, cityL);
  if (cityL && !hasWord(place, cityL)) {
    place = place ? `${place}, ${cityL}` : cityL;
  }
  if (EN_DROP_UNTRANSLATED_ADDRESS && CYRILLIC_RE.test(place)) {
    const enCity = cityEnLabel(ev ? ev.city : '');
    if (enCity) place = enCity;
  }
  // Кипр: видимый адрес всегда со страной — «<адрес>, <Город>, Cyprus»,
  // пустой адрес → «<Город>, Cyprus» (раньше отдавали просто «Cyprus»).
  if (isCyprus && place && !hasWord(place, 'Cyprus')) place = `${place}, Cyprus`;
  return place;
}

/** URL без не-ASCII символов (процентное кодирование). В JSON-LD отдаём
 *  именно его: у кипрских афиш ссылка источника содержит греческие буквы
 *  (cyprusnow.app/event/αγκαλιά-…), из-за чего в статике /en/event/… оставались
 *  греческие буквы. Адрес при этом тот же, что и был. */
function asciiUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  try {
    return new URL(s).href;
  } catch {
    return s;
  }
}

/**
 * Имя организации-источника, выводимое из website (Search Console хочет
 * organizer, а аккаунтов-организаторов в базе нет — owner_id/org_display_name
 * пустые у всех активных событий). Правила: baliforum.ru → «BaliForum»,
 * t.me/<канал> → «Telegram @<канал>», иначе — домен без www. Ничего не
 * выдумываем: берём только то, что читается из самого URL. Пусто/битый URL
 * → null (тогда organizer не выводится).
 */
function organizerNameFromWebsite(website) {
  const raw = String(website ?? '').trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./i, '').toLowerCase();
  if (!host) return null;
  if (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') {
    const channel = u.pathname.split('/').filter(Boolean)[0];
    return channel ? `Telegram @${channel}` : 'Telegram';
  }
  if (/^baliforum\.ru$/i.test(host)) return 'BaliForum';
  return host;
}

/**
 * JSON-LD Event для страницы события: @graph из Event (поля как раньше) и
 * BreadcrumbList (Главная > город, если распознан > название события как в
 * h1 статического блока). Данные — из ответа list_active_events
 * (как ev на сайте): название/описание на языке оригинала, координаты,
 * адрес/город, первое фото, цена. url — канонический URL события (со слэшем).
 * lang='en' (для /en/event/...): name = title_en||title, описание =
 * description_en||description, Breadcrumb Home > <City EN> > title_en.
 * image — картинка для JSON-LD (ЖИВОЙ URL из resolveEventImages: og:image и
 * image — один и тот же URL); не передан → прежнее поведение absPhoto(photos[0]).
 */
function eventJsonLd(ev, url, lang = 'ru', image = null, mode = 'active') {
  // mode: 'active' — обычная страница события; 'removed' — архивное событие с
  // датой в будущем (снято с афиши): узел Event остаётся, но БЕЗ offers/
  // validFrom/availability — событие не проводится, продавать нечего;
  // 'past' — архивное событие с прошедшей датой: узел Event не выводится
  // вовсе (в прошлом у страницы нет rich-результата, а EventScheduled на
  // прошедшую дату вводит поисковик в заблуждение). BreadcrumbList остаётся.
  const removed = mode === 'removed';
  const dropEvent = mode === 'past';
  const en = lang === 'en';
  const cityLd = cityLabel(ev.city, lang);
  const townCrumb = cityCrumb(ev.city);
  // Кипр: город в addressLocality БЕЗ страны («Никосия», а не «Никосия, Кипр»),
  // страна — в addressCountry кодом ISO 3166-1 alpha-2 («CY», в данных
  // события «cyprus» строчными). Прочие города (Бали/Дананг/Нячанг) — как было.
  const isCyprus = !!townCrumb && CYPRUS_PAGE_PATHS.has(townCrumb.path);
  const city = isCyprus ? stripCountryTail(cityLd) || cityLd : cityLd;
  const address = typeof ev.address === 'string' ? ev.address.trim() : '';
  // Адрес для разметки: на EN-страницах — локализованный (placeLabel: страны
  // RU→EN, без дубля города, без нетронутого RU-фрагмента), на RU — строка из
  // данных, как раньше. Пустой адрес → streetAddress не выводим (как было).
  const placeRaw = !address ? '' : en ? placeLabel(address, ev, 'en') : address;
  // Кипр: страна уже в addressCountry — из streetAddress её убираем
  // («Gloria Gallery, Nicosia», а не «…, Cyprus»).
  const place = isCyprus ? stripCountryTail(placeRaw) : placeRaw;
  const country = typeof ev.country === 'string' ? ev.country.trim() : '';
  const countryCode = isCyprus ? 'CY' : isoCountryCode(ev.city, country);
  const lat = Number(ev.lat);
  const lng = Number(ev.lng);
  // Как isValidCoords (src/lib/coords.ts): (0,0) и |lat|>90 / |lng|>180 — нет
  const hasCoords =
    ev.lat != null &&
    ev.lng != null &&
    !Number.isNaN(lat) &&
    !Number.isNaN(lng) &&
    !(lat === 0 && lng === 0) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180;
  const price = ev.price != null ? Number(ev.price) : 0;
  // Валюта неизвестна -> код не печатаем вовсе (было 'usd': «200000 USD» у вьетнамских карточек)
  const currency =
    typeof ev.currency === 'string' && ev.currency
      ? ev.currency.toUpperCase()
      : '';
  // Текст и имя версии страницы (как eventSeoHtml/localizedText)
  const name = en
    ? ev.title_en || ev.title || ''
    : ev.title_ru || ev.title || ev.title_en || '';
  const text = en
    ? ev.description_en || ev.description || ev.description_ru || ''
    : ev.description_ru || ev.description || ev.description_en || '';
  const orgName =
    typeof ev.org_display_name === 'string' ? ev.org_display_name.trim() : '';
  const website = typeof ev.website === 'string' ? ev.website.trim() : '';
  // Организатор: приоритет — аккаунт-организатор (org_display_name); иначе
  // источник публикации, выводимый из website (BaliForum / Telegram @канал /
  // домен). ФИО и названий, которых нет в данных, не придумываем.
  const organizerName = orgName || organizerNameFromWebsite(website);
  const photo =
    image != null ? image : Array.isArray(ev.photos) ? absPhoto(ev.photos[0]) : '';

  // startDate: у АКТИВНОЙ страницы — ближайшее БУДУЩЕЕ вхождение серии (иначе в
  // JSON-LD уходит первое вхождение, часто в прошлом, и Google не показывает
  // rich-результат); разовые — как раньше (start_date). У АРХИВНОЙ страницы
  // (mode 'past'/'removed', её пишет архивный писатель) — СОБСТВЕННАЯ дата
  // карточки: у дневной/недельной серии nextOccurrenceDate возвращает
  // max(start_date, сегодня), и десятки архивных карточек серии получали один
  // startDate (день сборки) при одинаковом title.
  const startIso = typeof ev.start_date === 'string' ? ev.start_date.slice(0, 10) : '';
  const sd = mode === 'active' || !startIso ? nextOccurrenceDate(ev, TODAY_ISO) : startIso;
  // Конец вхождения (не путать с events.end_date — конец серии): null, когда
  // длительность неизвестна (нет end_time или это заглушка «23:59:00»).
  const ed = occurrenceEnd(sd, ev.start_time, ev.end_time);
  // Прошедшее событие: с 21.09.2026 страницы прошедших событий ПУБЛИКУЮТСЯ
  // (их вернул пре-рендер ради 404 из GSC), поэтому узел Event для события с
  // прошедшей датой вовсе не выводится (mode='past'), а для архивного с
  // будущей датой (mode='removed') остаётся без offers/availability/validFrom.
  // endDate для БУДУЩИХ событий — всегда (требование Search Console):
  //   1) РАЗОВОЕ событие на несколько дней → последний день (end_date), без времени:
  //      событие идёт до этого дня, и «конец вхождения» от ДАТЫ СТАРТА (occurrenceEnd)
  //      тут врёт — у идущего события он вообще в прошлом;
  //   2) иначе end_time известен → конец вхождения с временем (occurrenceEnd);
  //   3) иначе (однодневное или серия) → дата начала, без времени: правдиво —
  //      событие проходит в эту дату.
  // Для СЕРИЙ (recurrence) end_date не берём: это конец серии, а не конец
  // вхождения — weekly-класс «растянулся» бы в разметке на месяцы.
  const seriesEvent =
    ev.recurrence != null &&
    !(typeof ev.recurrence === 'string' && ev.recurrence === 'null') &&
    !(typeof ev.recurrence === 'object' && Object.keys(ev.recurrence).length === 0);
  const endDateRaw = typeof ev.end_date === 'string' ? ev.end_date.slice(0, 10) : '';
  const multiDay = !seriesEvent && !!endDateRaw && !!sd && endDateRaw > sd;
  // Конец события: у многодневного разового — последний день (end_date), у серии —
  // конец вхождения (occurrenceEnd) либо дата вхождения. Приоритет end_date у
  // многодневного обязателен: occurrenceEnd считается от ДАТЫ НАЧАЛА вхождения и у
  // идущего события (старт в прошлом) даёт уже прошедшую дату.
  const endDateIso = multiDay
    ? endDateRaw
    // Время конца неизвестно, а начало — со временем: «голая» дата в schema.org
    // означает 00:00 ЭТОГО дня, то есть конец РАНЬШЕ начала (2027-01-24 vs
    // 2027-01-24T20:30). Google читает это как противоречивый endDate и не
    // показывает rich-результат. Ставим конец дня явно.
    : ed || (ev.start_time ? `${sd}T23:59:59` : sd);
  // Смещение пояса — только у значений СО ВРЕМЕНЕМ (у «голой» даты его нет).
  const tzSuffix = (isoLocal) => localOffsetSuffix(city, isoLocal);
  const endDateWithTz = endDateIso.includes('T') ? `${endDateIso}${tzSuffix(endDateIso)}` : endDateIso;
  // «Завершилось» считаем по ПОСЛЕДНЕМУ дню события, а не по дате начала вхождения:
  // идущее многодневное событие (старт в прошлом, последний день ещё не наступил)
  // НЕ прошедшее — иначе у него пропадали offers.availability и endDate (прогон 74:
  // 16 активных событий / 32 страницы RU+EN). Для серий правило прежнее — последний
  // день вхождения (end_date у серии это конец серии, а не конец вхождения).
  const lastDayIso = eventLastDay(ev);
  const ended = seriesEvent ? !sd || sd < TODAY_ISO : !lastDayIso || lastDayIso < TODAY_ISO;
  // availability — всегда: InStock (бесплатные, донатные, с ценой). SoldOut —
  // только при явном признаке в данных (сейчас такого поля в events нет, но
  // код к нему готов); PreOrder не используем, пока нет данных о предзаказе.
  const availability = ended
    ? ''
    : ev.sold_out === true || ev.availability === 'SoldOut'
      ? 'https://schema.org/SoldOut'
      : 'https://schema.org/InStock';
  // validFrom — дата публикации карточки (events.created_at), ISO-дата. Пусто —
  // не выводим. Публикация позже начала (битые данные) → берём дату начала.
  const createdIso = typeof ev.created_at === 'string' ? ev.created_at.slice(0, 10) : '';
  const validFrom = createdIso ? (sd && createdIso > sd ? sd : createdIso) : '';

  const doc = {
    '@type': 'Event',
    name,
    url,
    startDate: ev.start_time ? `${sd}T${ev.start_time}${tzSuffix(`${sd}T${ev.start_time}`)}` : sd,
    eventStatus: removed
      ? 'https://schema.org/EventCancelled'
      : 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {
      '@type': 'Place',
      name: place || city,
      address: {
        '@type': 'PostalAddress',
        addressLocality: city,
        ...(place ? { streetAddress: place } : {}),
        ...(countryCode ? { addressCountry: countryCode } : {}),
      },
      ...(hasCoords
        ? { geo: { '@type': 'GeoCoordinates', latitude: lat, longitude: lng } }
        : {}),
    },
    // Offer выводим ТОЛЬКО при известной валюте: без price/priceCurrency узел
    // неполный по правилам Google Rich Results (Offer с одним availability/url
    // даёт предупреждение «Missing field price» и rich-результат не показывается).
    // Отсутствие offers у Event допустимо (обязательные поля — name/startDate/location).
    ...(removed || !currency
      ? {}
      : {
          offers: {
            '@type': 'Offer',
            url,
            // price/priceCurrency — только при известной валюте. Без неё «usd» по умолчанию
            // объявлял поисковику 200000 VND как 200000 USD (дефект 1186/1187).
            price,
            priceCurrency: currency,
            ...(availability ? { availability } : {}),
            ...(validFrom ? { validFrom } : {}),
            ...(ev.donation ? { description: 'donation' } : {}),
          },
        }),
  };
  if (text) doc.description = cleanText(text);
  if (!ended) doc.endDate = endDateWithTz;
  if (photo) doc.image = photo;
  if (organizerName) {
    doc.organizer = {
      '@type': 'Organization',
      name: organizerName,
      // url — только когда имя выведено из website. Для аккаунта-организатора
      // URL источника не подставляем: это разные сущности.
      ...(!orgName && website ? { url: asciiUrl(website) } : {}),
    };
  }
  // performer намеренно НЕ выводим: в events нет данных об артистах
  // (нет полей artists/lineup) — состав выдумывать нельзя.
  // inLanguage = язык СТРАНИЦЫ, а не источника события: EN-версия
  // (/en/event/*, name/description уже EN) всегда 'en', даже если оригинал
  // события RU. RU-страница кипрского события — 'ru': текстовый слой и
  // интерфейс страницы русские, а source_lang у собранных кипрских карточек
  // почти всегда 'en' (данные VisitCyprus/Cyprus Now), из-за чего разметка
  // противоречила странице. Прочие RU-страницы — как раньше (languages[0] ||
  // language || source_lang).
  // ... Прочие RU-страницы — язык ТЕКСТА страницы: если напечатанное название
  // русское, это 'ru' независимо от source_lang источника (у балийских и
  // вьетнамских TG-карточек source_lang='en', хотя страница и карточка русские
  // — 3 из 60 живых RU-страниц объявляли 'en', противореча своему тексту).
  // Итог: inLanguage = язык страницы (см. правило выше).
  if (en) doc.inLanguage = 'en';
  else doc.inLanguage = 'ru';

  // Хлебная крошка: Главная/Home > город (если распознан по ev.city) >
  // название события как в h1 статического блока. @graph — как у статей
  // (articleJsonLd), чтобы ld+json остался одним блоком на странице.
  const homeName = en ? 'Home' : 'Главная';
  const items = [
    { '@type': 'ListItem', position: 1, name: homeName, item: `${SITE_URL}${en ? '/en' : ''}/` },
  ];
  const crumb = cityCrumb(ev.city);
  if (crumb) {
    // EN-имя города для крошки: Bali/Da Nang/Nha Trang (CITY_NAME_EN)
    const cityNameEn = CITY_NAME_EN[crumb.path] || crumb.name;
    // Кипрские города — с уровнем страны (как в видимой крошке)
    if (crumb.path !== 'cyprus' && CYPRUS_PAGE_PATHS.has(crumb.path)) {
      items.push({
        '@type': 'ListItem',
        position: items.length + 1,
        name: en ? 'Cyprus' : 'Кипр',
        item: `${SITE_URL}${en ? '/en' : ''}/cyprus/`,
      });
    }
    items.push({
      '@type': 'ListItem',
      position: items.length + 1,
      name: en ? cityNameEn : crumb.name,
      item: `${SITE_URL}${en ? '/en' : ''}/${crumb.path}/`,
    });
  }
  items.push({
    '@type': 'ListItem',
    position: items.length + 1,
    name,
    item: url,
  });
  return {
    '@context': 'https://schema.org',
    '@graph': dropEvent
      ? [{ '@type': 'BreadcrumbList', itemListElement: items }]
      : [doc, { '@type': 'BreadcrumbList', itemListElement: items }],
  };
}

/**
 * Копия dist/index.html для URL-пути: заменить <title>, meta description и
 * canonical; базовые og:/twitter:-метки главной вычистить и пересобрать
 * Open Graph для этой страницы (у события/города свои og:title/og:url/
 * og:image); JSON-LD страницы (meta.jsonLd) добавить отдельным скриптом —
 * базовый @graph WebSite/Organization из index.html остаётся на всех
 * страницах. Если meta.bodySeo задан (городские страницы) — вставить
 * видимый SEO-текст в <body> рядом с #root.
 *
 * Локализация (EN-версии /en/*): meta.lang ('ru'|'en') — заменяет
 * <html lang="ru"> на язык страницы и добавляет og:locale
 * (ru_RU|en_US); meta.hreflang — массив {hreflang, href} парных страниц:
 * <link rel="alternate" hreflang=... /> вставляется в head. Без hreflang
 * старые hreflang-теги вычищаются (страница без пары). meta.canonical/
 * ogUrl уже должны указывать на версию языка (SITE_URL + /en для EN).
 */
// Кэш «очищенной» базы: renderPage снимает с базового index.html
// description/canonical/hreflang/og-теги, и для одной и той же базы результат
// всегда одинаковый. Раньше эти четыре прохода по всему документу выполнялись
// на КАЖДУЮ страницу (их теперь 3250+) — чистим один раз.
let cleanedBaseSrc = null;
let cleanedBaseOut = null;

/** JSON для вставки в <script type="application/json">: экранируем '<', чтобы
 *  содержимое не могло закрыть тег (id/слаги такого не дают, но правило общее) */
function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** Базовый HTML без description/canonical/alternate/og — «чистая» голова для renderPage */
function cleanedBase(baseHtml) {
  if (cleanedBaseSrc === baseHtml && cleanedBaseOut !== null) return cleanedBaseOut;
  const out = baseHtml
    // HTML-комментарии выкидываем: в них русские пояснения из index.html, и на
    // EN-страницах получалась «кириллица» в исходнике (beta 1.24, проверка
    // «на EN-страницах кириллицы 0»). На видимый текст и SEO не влияет.
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<meta\s+name=["']description["'][^>]*>/gi, '')
    .replace(/<link\s+rel=["']canonical["'][^>]*\/?>/gi, '')
    .replace(/<link\s+rel=["']alternate["'][^>]*\/?>/gi, '')
    .replace(/<meta\s+(?:property|name)=["'](?:og|twitter):[^"']*["'][^>]*>/gi, '');
  cleanedBaseSrc = baseHtml;
  cleanedBaseOut = out;
  return out;
}

/**
 * База для страниц ПРОШЕДШИХ событий: входной CSS отдаётся отдельным файлом
 * (как было до оптимизации первого экрана), а не встроенным. Причина — время
 * сборки: архивных страниц ~2500, а встроенный CSS (117 КБ) утяжеляет каждую
 * из них в 10 раз и по записи, и по строковым операциям в renderPage.
 * Первый экран для этих страниц не приоритет (на них приходят из поиска по
 * прошедшему событию), поэтому у них обычная ссылка на CSS; встроенный CSS
 * остаётся на главной, городах, категориях и страницах активных событий.
 * Файл CSS ищется по совпадению содержимого — сборка остаётся самодостаточной.
 */
let cssBaseCache = null;

function baseWithCssLink(baseHtml) {
  if (cssBaseCache) return cssBaseCache;
  const m = /<style>([\s\S]*?)<\/style>/.exec(baseHtml);
  if (!m) {
    cssBaseCache = baseHtml;
    return cssBaseCache;
  }
  try {
    for (const f of readdirSync(join(DIST, 'assets'))) {
      if (!f.endsWith('.css')) continue;
      if (readFileSync(join(DIST, 'assets', f), 'utf8') === m[1]) {
        cssBaseCache = baseHtml.replace(
          m[0],
          `<link rel="stylesheet" crossorigin href="/assets/${f}" />`,
        );
        return cssBaseCache;
      }
    }
  } catch {
    /* каталога assets нет — оставляем базу как есть */
  }
  cssBaseCache = baseHtml;
  return cssBaseCache;
}

function renderPage(baseHtml, meta) {
  const lang = meta.lang === 'en' ? 'en' : 'ru';
  const locale = lang === 'en' ? 'en_US' : 'ru_RU';
  let out = cleanedBase(baseHtml)
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc(meta.title)}</title>`)
    .replace(/<html\s+lang=["'][^"']*["']/i, `<html lang="${lang}"`);
  // <meta name="robots"> в базовом index.html нет. Чистим на всякий случай:
  // ровно ОДИН тег robots на страницу (noindex ставим только архивным
  // страницам вне окна индексируемости — см. archiveIndexable).
  out = out.replace(/[ \t]*<meta\s+name=["']robots["'][^>]*>\s*/gi, '');
  const lines = [
    `    <meta name="description" content="${esc(meta.description)}" />`,
    `    <link rel="canonical" href="${esc(meta.canonical)}" />`,
  ];
  if (meta.noindex) {
    lines.push(`    <meta name="robots" content="noindex, follow" />`);
  }
  lines.push(
    `    <meta property="og:site_name" content="MyPins" />`,
    `    <meta property="og:locale" content="${locale}" />`,
    `    <meta property="og:type" content="website" />`,
    `    <meta property="og:title" content="${esc(meta.ogTitle)}" />`,
    `    <meta property="og:description" content="${esc(meta.ogDescription)}" />`,
    `    <meta property="og:url" content="${esc(meta.ogUrl)}" />`,
    `    <meta property="og:image" content="${esc(meta.ogImage)}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
  );
  // Парные страницы: <link rel="alternate" hreflang="ru|en|..."> (взаимные
  // ссылки на версии языка) — перед canonical-тегом, как рекомендует Google.
  for (const h of meta.hreflang ?? []) {
    lines.push(
      `    <link rel="alternate" hreflang="${esc(String(h.hreflang))}" href="${esc(h.href)}" />`,
    );
  }
  if (meta.jsonLd) {
    lines.push(`    <script type="application/ld+json">${ldJson(meta.jsonLd)}</script>`);
  }
  // Карта алиасов исторических URL (только страницы-алиасы, см. цикл ниже):
  // машиночитаемое соответствие «id клона → адреса главной копии». SPA при
  // гидратации читает её (src/lib/seo.ts, noteSeoAliasMap) и ставит
  // canonical/og:url/hreflang главной копии вместо адреса с id клона, которого
  // на сайте нет (404). На обычных страницах карты нет — поведение прежнее.
  if (meta.aliasMap) {
    lines.push(
      `    <script type="application/json" id="seo-alias-map">${jsonForScript(meta.aliasMap)}</script>`,
    );
  }
  // Финальный title страницы, пересобранный из-за коллизии (суффикс-различитель):
  // SPA читает эту карту при гидратации и ставит ровно тот же текст, иначе
  // базовый (обрезанный) заголовок из общего правила перетёр бы статику.
  if (meta.titleOverride) {
    lines.push(
      `    <script type="application/json" id="seo-title-override">${jsonForScript(meta.titleOverride)}</script>`,
    );
  }
  // Превью интро грузим с приоритетом ещё из <head>: картинка — LCP-элемент
  // хаба, и preload стартует её раньше, чем парсер дойдёт до <body>. На быстром
  // монтировании React иначе успевал скрыть статику до первой отрисовки, и LCP
  // переезжал на картинку SPA (замер 07.12.2026: /da-nang/ 540 мс).
  if (meta.introPreview && existsSync(join(ROOT, 'public', meta.introPreview))) {
    const small = meta.introPreview.replace(/\.webp$/, '-480.webp');
    lines.push(
      `    <link rel="preload" as="image" href="${esc(meta.introPreview)}" imagesrcset="${esc(small)} 480w, ${esc(meta.introPreview)} 828w" imagesizes="100vw" fetchpriority="high" />`,
    );
  }
  out = out.replace(/<\/head>/i, `${lines.join('\n')}\n  </head>`);
  const hasIntroStatic = Boolean(
    meta.introPreview && existsSync(join(ROOT, 'public', meta.introPreview)),
  );
  // Городской SEO-блок хаба уходит ВНУТРЬ статического интро-оверлея (см.
  // staticIntroHtml): тогда h1/абзац/ссылки рисуются из первичного HTML, а не
  // после React-монтирования (LCP на /nicosia/ был 5,5-6,9 с: render delay
  // 4,8 с — блок переезжал в слот только после гидратации).
  const cityBlockIntoIntro =
    hasIntroStatic && typeof meta.bodySeo === 'string' && meta.bodySeo.includes('id="seo-city-block"');
  if (meta.bodySeo && !cityBlockIntoIntro) {
    out = out.replace(/<div id="root"><\/div>/i, () => `<div id="root"></div>\n${meta.bodySeo}`);
  }
  // Мобильное интро хабов (главная и города; только они передают
  // meta.introPreview = URL превью карты). Вставляется в <body> ПЕРЕД #root —
  // не внутрь: createRoot().render() заменяет содержимое #root целиком и
  // стирал статику в момент монтирования, из-за чего LCP-элементом становилась
  // картинка React-интро на ~1 136 мс (прогон 133). Теперь картинка стоит в
  // первичном HTML, а SPA снимает оверлей своим коммитом (MobileMapIntro).
  if (hasIntroStatic) {
    out = out.replace(
      /<body([^>]*)>/i,
      (m, attrs) =>
        `<body${attrs}>\n${staticIntroHtml(meta.introPreview, lang, cityBlockIntoIntro ? meta.bodySeo : '')}`,
    );
  }
  return out;
}

/**
 * Запись пачки страниц с ограниченной параллельностью.
 * На Windows одна запись файла стоит ~35 мс (антивирус + файловая система):
 * последовательная запись 2500 архивных страниц растягивала сборку на минуты,
 * хотя сами страницы копятся в памяти (14 КБ × 2500 = 35 МБ). Параллельная
 * запись тем же составом файлов сокращает этап в разы.
 */
const WRITE_CONCURRENCY = 12;

async function writePagesParallel(pages) {
  let next = 0;
  const worker = async () => {
    while (next < pages.length) {
      const i = next++;
      const page = pages[i];
      const dir = join(DIST, ...page.path.split('/'));
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(join(dir, 'index.html'), page.html);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, pages.length) }, worker));
}

/** Записать dist/<path>/index.html из шаблона */
function writePage(baseHtml, path, meta) {
  const dir = join(DIST, ...path.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), renderPage(baseHtml, meta));
}

/** Статический SEO-блок города (RU) для вставки в <body> рядом с #root:
 * видимый h1 + интро + блок ближайших событий (до MAX_CITY_EVENTS,
 * дата ближайшего вхождения + RU-название ссылкой /event/<id>/<slug>/ +
 * цена; сортировка по дате) + FAQ. Виден краулеру без JS; при живом React
 * SPA удаляет его (main.tsx) и рисует свой локализованный блок. Контент
 * вопросов-ответов остаётся в DOM (details). evs — уже отфильтрованные и
 * отсортированные события города; пусто → секции событий нет. */

/** Блок «Города Кипра» на /cyprus/ и /en/cyprus/ (beta 1.23): ссылки на
 *  городские посадочные своего языка — чтобы новые страницы не остались
 *  сиротами и краулер нашёл их с главной страницы страны. */
function cyprusCitiesHtml(lang) {
  const cities = [
    ['nicosia', 'Никосия', 'Nicosia'],
    ['limassol', 'Лимасол', 'Limassol'],
    ['larnaca', 'Ларнака', 'Larnaca'],
    ['paphos', 'Пафос', 'Paphos'],
  ];
  const prefix = lang === 'en' ? '/en' : '';
  const items = cities
    .map(([path, ru, en]) => `<li><a href="${prefix}/${path}/">${lang === 'en' ? en : ru}</a></li>`)
    .join('');
  const title = lang === 'en' ? 'Cities of Cyprus' : 'Города Кипра';
  return `<h2>${title}</h2><ul>${items}</ul>`;
}

/** Уровень страны в крошке городской страницы/ячейки: у кипрских городов со
 *  своей посадочной (nicosia/limassol/larnaca/paphos) между «Главная» и
 *  городом стоит страна — «Главная › Кипр › Никосия › …». У /cyprus/ и городов
 *  ЮВА (bali/da-nang/nha-trang) уровня страны нет — null.
 *  ЗЕРКАЛО: cityParentCrumb в src/lib/address.ts — менять оба файла. */
function cityParentCrumbOf(path, lang) {
  const en = lang === 'en';
  if (!path || path === 'cyprus' || !CYPRUS_PAGE_PATHS.has(path)) return null;
  return { name: en ? 'Cyprus' : 'Кипр', href: `${en ? '/en' : ''}/cyprus/` };
}

/** Единая цепочка крошки страницы «город» / «город × категория»:
 *  { name, href (относительный; null — звено без ссылки в видимом тексте),
 *    item (абсолютный URL для BreadcrumbList) }.
 *  Видимая крошка и JSON-LD строятся из ОДНОГО массива — число звеньев, имена
 *  и ссылки не расходятся. cityIsLink=false — у хаба город в видимой крошке
 *  без ссылки (как было до beta 1.27).
 *  ЗЕРКАЛО (SPA): cityPageBreadcrumb в src/lib/categoryPages.ts. */
function pageCrumbChain({ path, lang, last, lastItem, cityIsLink = true }) {
  const en = lang === 'en';
  const home = `${en ? '/en' : ''}/`;
  const cityHref = `${en ? '/en' : ''}/${path}/`;
  const chain = [
    { name: en ? 'Home' : 'Главная', href: home, item: `${SITE_URL}${home}` },
  ];
  const parent = cityParentCrumbOf(path, lang);
  if (parent) {
    chain.push({ name: parent.name, href: parent.href, item: `${SITE_URL}${parent.href}` });
  }
  chain.push({
    name: en ? CAT_CITY_NAME_EN[path] : CAT_CITY_CRUMB_RU[path],
    href: cityIsLink ? cityHref : null,
    item: `${SITE_URL}${cityHref}`,
  });
  chain.push({ name: last, href: null, item: lastItem });
  return chain;
}

/** Видимая крошка из цепочки pageCrumbChain (ссылки относительные, как раньше) */
function crumbNavHtml(chain, aria) {
  const sep = ' <span aria-hidden="true">›</span> ';
  const parts = chain.map((c) =>
    c.href ? `<a href="${esc(c.href)}">${esc(c.name)}</a>` : `<span>${esc(c.name)}</span>`,
  );
  return [
    `  <nav aria-label="${esc(aria)}">`,
    `    <p>${parts.join(sep)}</p>`,
    '  </nav>',
  ].join('\n');
}

/** BreadcrumbList из той же цепочки: item — абсолютный URL звена */
function crumbLdItems(chain) {
  return chain.map((c, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: c.name,
    item: c.item,
  }));
}

function citySeoHtml(seo, evs, categoriesHtml = '', cityPathKey = '', restEvs = []) {
  const faq = seo.faq
    .map(
      (f) =>
        `    <details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`,
    )
    .join('\n');
  const lines = [
    '<div id="seo-city-block">',
    // Видимая крошка «Главная › Кипр › Никосия › Афиша» (у городов ЮВА короче)
    // — та же иерархия, что BreadcrumbList в JSON-LD страницы (cityJsonLd):
    // оба строятся из одного pageCrumbChain.
    crumbNavHtml(
      pageCrumbChain({
        path: cityPathKey,
        lang: 'ru',
        last: 'Афиша',
        lastItem: `${SITE_URL}/${cityPathKey}/`,
        cityIsLink: false,
      }),
      CRUMB_TEXT.ru.aria,
    ),
    `  <h1>${esc(seo.h1)}</h1>`,
    `  <p>${esc(seo.intro)}</p>`,
    // Свежесть афиши (E-E-A-T): видимая дата обновления на дату сборки.
    // Только статика — живое SPA приложение обновляется само.
    `  <p class="seo-updated">Афиша обновлена: <time datetime="${TODAY_ISO}">${ruDate(TODAY_ISO)}</time></p>`,
    ...(cityPathKey && WEEK_READY_PATHS.has(cityPathKey)
      ? [`  <p><a href="/${cityPathKey}/this-week/">События на этой неделе →</a></p>`]
      : []),
    // Посадочная «сегодня» существует ВСЕГДА (200), поэтому ссылка на неё
    // ставится без гейта — в отличие от недели/месяца, которые при недоборе
    // событий не публикуются вовсе.
    ...(cityPathKey && TODAY_PATHS.has(cityPathKey)
      ? [`  <p><a href="/${cityPathKey}/today/">События сегодня →</a></p>`]
      : []),
    ...(cityPathKey && (MONTH_READY.get(cityPathKey) || []).length
      ? [
          `  <p>${(MONTH_READY.get(cityPathKey) || [])
            .slice(0, 3)
            .map(
              (key) =>
                `<a href="/${cityPathKey}/${key}/">События в ${monthLabel(key, 'ru', 'prep')} →</a>`,
            )
            .join(' · ')}</p>`,
        ]
      : []),
  ];
  if (Array.isArray(evs) && evs.length) {
    // «Мероприятия и события на Бали» / «События на Бали» → «Ближайшие события
    // на Бали» (падежная часть h1 переиспользуется). Заголовки городов сейчас
    // начинаются с «Мероприятия и события …» — старый шаблон `^События\s+` их
    // не отрезал и в статике выходило «Ближайшие события Мероприятия и события
    // на Бали» (найдено 17.09.2026 на /bali/, /da-nang/, /nha-trang/).
    const where = seo.h1.replace(/^(?:Мероприятия и события|События)\s+/, '');
    lines.push(`  <h2>Ближайшие события ${esc(where)}</h2>`, '  <ul>');
    for (const ev of evs) {
      const sd = nextOccurrenceDate(ev, TODAY_ISO);
      const url = `${SITE_URL}/event/${ev.id}/${eventSlug(ev, 'ru')}/`;
      // RU-название: как в h1 статического блока события (eventSeoHtml)
      const name = ev.title_ru || ev.title || ev.title_en || '';
      // Цена — те же правила, что в eventSeoHtml (764-772)
      const price = ev.price != null ? Number(ev.price) : null;
      // Валюта неизвестна -> код не печатаем вовсе (было 'usd': «200000 USD» у вьетнамских карточек)
      const currency =
        typeof ev.currency === 'string' && ev.currency
          ? ev.currency.toUpperCase()
          : '';
      let priceText = '';
      if (price != null && price > 0) {
        priceText = currency ? `${price} ${currency}` : String(price);
      } else if (Boolean(ev.donation)) {
        priceText = 'Донат';
      } else if (price === 0) {
        priceText = 'Бесплатно';
      }
      const parts = [];
      // Многодневное событие, идущее СЕЙЧАС (начало в прошлом, конец в будущем),
      // показываем интервалом: одна дата начала читается как «уже прошло».
      // На /cyprus/ так стояли 8 из 8 позиций (МУРМУР кайрос 09.10–15.12 и др.).
      const lastDay = typeof ev.end_date === 'string' ? ev.end_date.slice(0, 10) : '';
      if (sd && sd.slice(0, 10) < TODAY_ISO && lastDay >= TODAY_ISO) {
        parts.push(
          `<time datetime="${esc(sd)}">${esc(ruDate(sd))}</time> – <time datetime="${esc(lastDay)}">${esc(ruDate(lastDay))}</time>`,
        );
      } else if (sd) parts.push(`<time datetime="${esc(sd)}">${esc(ruDate(sd))}</time>`);
      if (name) parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
      if (priceText) parts.push(`<span>${esc(priceText)}</span>`);
      lines.push(`    <li>${parts.join(' — ')}</li>`);
    }
    lines.push('  </ul>');
  }
  // Остальные события страны/города (сверх первых MAX_CITY_EVENTS): дают
  // каждой событийной странице входящую ссылку — иначе события редких
  // категорий (нет посадки «город × категория») и «не попавшие в ближайшие 8»
  // остаются сиротами (найдено аудитом 25.09.2026: кипрская Influence
  // Conference в Пафосе).
  const restLines = [];
  if (Array.isArray(restEvs) && restEvs.length) {
    const restWhere = seo.h1.replace(/^(?:Мероприятия и события|События)\s+/, '');
    // <section class="seo-more"> — в самом КОНЦЕ блока и в контейнере с
    // content-visibility:auto (см. ниже): блок не в первом экране, браузер не
    // раскладывает его, пока вьюпорт не подъехал.
    restLines.push('  <section class="seo-more">');
    restLines.push(`  <h2>Остальные события ${esc(restWhere)} (${restEvs.length})</h2>`, '  <ul>');
    for (const ev of restEvs) {
      const sd = nextOccurrenceDate(ev, TODAY_ISO);
      const url = `${SITE_URL}/event/${ev.id}/${eventSlug(ev, 'ru')}/`;
      const name = ev.title_ru || ev.title || ev.title_en || '';
      const parts = [];
      if (sd) parts.push(`<time datetime="${esc(sd)}">${esc(ruDate(sd))}</time>`);
      if (name) parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
      restLines.push(`    <li>${parts.join(' — ')}</li>`);
    }
    restLines.push('  </ul>', '  </section>');
  }
  // Перелинковка направлений (хаб↔хаб): с городов ЮВА — одна контекстная
  // ссылка на афишу Кипра, с Кипра — на три города. Ссылки относительные, как
  // в крошке. Нужна, чтобы /cyprus/ получал входящие с не-событийных страниц.
  const otherCities =
    cityPathKey === 'cyprus'
      ? [['bali', 'на Бали'], ['da-nang', 'в Дананге'], ['nha-trang', 'в Нячанге']]
      : [['cyprus', 'на Кипре']];
  if (cityPathKey) {
    lines.push(
      `  <p>Другие направления MyPins: ${otherCities
        .map(([p, label]) => `<a href="/${p}/">${esc(label)}</a>`)
        .join(', ')}.</p>`,
    );
  }
  lines.push('  <h2>Частые вопросы</h2>', faq);
  if (categoriesHtml) lines.push(categoriesHtml);
  // «Остальные события <город>» — последним в блоке и в контейнере с
  // content-visibility:auto: поддерево на десятки тысяч px не участвует в
  // layout/paint, пока не подъедет к вьюпорту (в интро-слое — styleLayout
  // 1-2,8 с на телефоне). Разметка, ссылки и текст остаются в HTML/DOM.
  if (restLines.length) {
    lines.push('  <div class="seo-more-wrap">');
    lines.push(...restLines);
    lines.push('  </div>');
  }
  lines.push('</div>', '');
  return lines.join('\n');
}

/** Сколько ближайших событий показывать в блоке главной (план §4.1.1) */
const MAX_HOME_EVENTS = 8;

/**
 * Отбор событий для блока главной «Ближайшие события»: только с БУДУЩИМ
 * вхождением (nextOccurrenceDate >= TODAY_ISO — та же дата, что у startDate и
 * у блоков городов), сортировка по дате вхождения, при равных датах — по id
 * (стабильность сборки: один и тот же набор даёт один и тот же HTML).
 * needEn — для /en/: только события с EN-версией (title_en непуст ИЛИ
 * source_lang='en'), иначе ссылка вела бы на несуществующую EN-страницу.
 * Источник — тот же активный набор (list_active_events), что у городских
 * страниц: ссылка на архивное событие/404 в блок попасть не может.
 */
function homeEvents(events, needEn = false) {
  return events
    .filter(
      (ev) =>
        ev &&
        typeof ev.id === 'string' &&
        ev.id &&
        ((typeof ev.title === 'string' && ev.title) ||
          (typeof ev.title_en === 'string' && ev.title_en)),
    )
    .filter((ev) => nextOccurrenceDate(ev, TODAY_ISO) >= TODAY_ISO)
    .filter(
      (ev) =>
        !needEn || eventHasEn(ev),
    )
    .sort((a, b) => {
      const byDate = String(nextOccurrenceDate(a, TODAY_ISO)).localeCompare(
        String(nextOccurrenceDate(b, TODAY_ISO)),
      );
      return byDate !== 0 ? byDate : String(a.id).localeCompare(String(b.id));
    })
    .slice(0, MAX_HOME_EVENTS);
}

/**
 * Пункты списка событий для статических SEO-блоков главной — разметка 1:1
 * с городским блоком (citySeoHtml): <li><time datetime="YYYY-MM-DD">дата</time>
 * — <a href="URL">Название</a> — <span>цена</span></li>.
 * lang='ru' — ссылка на RU-страницу события, дата ruDate, цена
 * «Донат»/«Бесплатно»; lang='en' — на EN-страницу (/en/event/<id>/<EN-слаг>/),
 * дата enDate, цена «Donation»/«Free». Цена по тем же правилам, что в
 * eventSeoHtml: price > 0 → «{price} {CURRENCY}», donation → донат, price === 0
 * → бесплатно.
 */
function eventListItemsHtml(evs, lang) {
  const en = lang === 'en';
  return evs.map((ev) => {
    const sd = nextOccurrenceDate(ev, TODAY_ISO);
    const url = en
      ? `${SITE_URL}/en/event/${ev.id}/${eventSlug(ev, 'en')}/`
      : `${SITE_URL}/event/${ev.id}/${eventSlug(ev, 'ru')}/`;
    const name = en
      ? ev.title_en || ev.title || ''
      : ev.title_ru || ev.title || ev.title_en || '';
    const price = ev.price != null ? Number(ev.price) : null;
    // Валюта неизвестна -> код не печатаем вовсе (было 'usd': «200000 USD» у вьетнамских карточек)
    const currency =
      typeof ev.currency === 'string' && ev.currency
        ? ev.currency.toUpperCase()
        : '';
    let priceText = '';
    if (price != null && price > 0) {
      priceText = currency ? `${price} ${currency}` : String(price);
    } else if (Boolean(ev.donation)) {
      priceText = en ? 'Donation' : 'Донат';
    } else if (price === 0) {
      priceText = en ? 'Free' : 'Бесплатно';
    }
    const parts = [];
    if (sd) parts.push(`<time datetime="${esc(sd)}">${esc(en ? enDate(sd) : ruDate(sd))}</time>`);
    if (name) parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
    if (priceText) parts.push(`<span>${esc(priceText)}</span>`);
    return `    <li>${parts.join(' — ')}</li>`;
  });
}

/** Статический SEO-блок главной (id=seo-home-block, RU) для вставки в
 * <body> рядом с #root: видимый h1 + абзацы (~120–160 слов; прямой ответ —
 * «MyPins — это карта событий…» — в первых 40–60 словах) + ссылки на
 * городские страницы и блог + список ближайших событий (h2 + <ul>).
 * Виден краулеру без JS; при живом React SPA переносит его в
 * #seo-home-panel (десктоп) или #seo-intro-keep (моб. интро), поэтому ссылки
 * живут и в браузере (main.tsx + src/lib/mobileIntro.ts). Формулировки —
 * предложение SEO-плана (п.4.1.2); владелец может править текст без изменения
 * структуры (h1 / прямой ответ в начале / ссылки). evs — ближайшие события
 * (homeEvents): hub→spoke ссылки на карточки /event/<id>/<slug>/, без них
 * ~690 событийных URL недостижимы по внутренним ссылкам (план §4.1.1, §2.8).
 * Пусто (или нет активных событий) — секции событий нет. */
function homeSeoHtml(evs = []) {
  const link = (path, label) => `<a href="${SITE_URL}/${path}/">${esc(label)}</a>`;
  const lines = [
    '<div id="seo-home-block">',
    '  <h1>События на карте: Бали, Дананг, Нячанг и Кипр</h1>',
    '  <p>MyPins — это карта событий для туристов и экспатов в Юго-Восточной Азии и на Кипре: концерты, вечеринки, йога, маркеты и speaking-клубы, которые публикуют сами организаторы.</p>',
    '  <p>Каждое событие показано на карте с датой, местом и ценой — от бесплатных встреч и донат-вечеринок до крупных концертов. Фильтры по категории, дате и цене и поиск по городу помогут найти занятие на сегодня или на выходные, а приближение карты покажет события в нужном районе: Чангу, Убуде или Семиньяке на Бали, в центре Дананга, на набережной Нячанга или в Лимасоле и Пафосе на Кипре.</p>',
    '  <p>Афиша живая: организаторы публикуют события сами, а карта обновляется каждый день, поэтому здесь всегда есть что посмотреть сегодня или на выходных.</p>',
    `  <p>Смотреть события: ${link('bali', 'на Бали')}, ${link('da-nang', 'в Дананге')}, ${link('nha-trang', 'в Нячанге')}, ${link('cyprus', 'на Кипре')}. Подборки и гиды по событиям — ${link('blog', 'в блоге MyPins')}.</p>`,
  ];
  // События — только h2: единственный h1 страницы остаётся у блока выше
  if (Array.isArray(evs) && evs.length) {
    lines.push('  <h2>Ближайшие события на карте</h2>', '  <ul>');
    lines.push(...eventListItemsHtml(evs, 'ru'));
    lines.push('  </ul>');
  }
  lines.push('</div>', '');
  return lines.join('\n');
}

/** EN-версия статического SEO-блока главной для /en/ (id=seo-home-block):
 * тот же смысл и прямые ответы, что в RU homeSeoHtml (п. 1.1 промпта R):
 * h1 «Events on the Map: Bali, Da Nang, Nha Trang», 4 абзаца + ссылки на
 * EN-версии /en/bali/ /en/da-nang/ /en/nha-trang/ /en/blog/ + список
 * ближайших событий (h2 + <ul>), только события с EN-версией (homeEvents(evs,
 * true)) — ссылки на /en/event/<id>/<EN-слаг>/ живые. Пусто — секции нет. */
function homeSeoHtmlEn(evs = []) {
  const link = (path, label) => `<a href="${SITE_URL}/en/${path}/">${esc(label)}</a>`;
  const lines = [
    '<div id="seo-home-block">',
    '  <h1>Events on the Map: Bali, Da Nang, Nha Trang, Cyprus</h1>',
    '  <p>MyPins is an events map for travellers and expats in Southeast Asia and Cyprus: concerts, parties, yoga, markets and speaking clubs, published by the organizers themselves.</p>',
    '  <p>Every event is shown on the map with its date, venue and price — from free meetups and donation parties to big concerts. Filters by category, date and price plus a city search help you find something for today or for the weekend, and zooming the map shows events in the area you need: Canggu, Ubud or Seminyak in Bali, central Da Nang, the Nha Trang promenade or Limassol and Paphos in Cyprus.</p>',
    '  <p>The listings are live: organizers publish events themselves and the map updates every day, so there is always something to check out today or on the weekend.</p>',
    `  <p>Browse events ${link('bali', 'in Bali')}, ${link('da-nang', 'in Da Nang')}, ${link('nha-trang', 'in Nha Trang')}, ${link('cyprus', 'in Cyprus')}. Guides and event round-ups — ${link('blog', 'on the MyPins blog')}.</p>`,
  ];
  // События — только h2: единственный h1 страницы остаётся у блока выше
  if (Array.isArray(evs) && evs.length) {
    lines.push('  <h2>Upcoming events on the map</h2>', '  <ul>');
    lines.push(...eventListItemsHtml(evs, 'en'));
    lines.push('  </ul>');
  }
  lines.push('</div>', '');
  return lines.join('\n');
}

// --- Тексты мобильного интро-экрана карточных страниц (главная и города).
// СИНХРОННО с src/i18n/ru.ts | en.ts, ключ mapIntro (title/subtitle/open/imgAlt)
// и с src/components/MobileMapIntro.tsx (классы разметки). При правке менять
// все три места.
// Превью карты для статического интро: у кипрских городов своих файлов нет —
// берём карту Кипра. Синхронно с INTRO_PREVIEW_FALLBACK (src/lib/mobileIntro.ts):
// статика и SPA обязаны просить один файл, иначе при передаче управления
// React картинка меняется.
const INTRO_PREVIEW_FALLBACK = {
  nicosia: 'cyprus',
  limassol: 'cyprus',
  larnaca: 'cyprus',
  paphos: 'cyprus',
};

function introPreviewPath(cityPath) {
  if (!cityPath) return '/images/map-preview-main.webp';
  return `/images/map-preview-${INTRO_PREVIEW_FALLBACK[cityPath] ?? cityPath}.webp`;
}

const MAP_INTRO_TEXT = {
  ru: {
    title: 'События для туристов и экспатов',
    subtitle: 'Концерты, вечеринки, йога, маркеты и встречи — Бали, Дананг, Нячанг, Кипр',
    open: 'Открыть карту',
    imgAlt: 'Карта событий — Бали, Дананг, Нячанг, Кипр',
  },
  en: {
    title: 'Events for travelers and expats',
    subtitle: 'Concerts, parties, yoga, markets and meetups — Bali, Da Nang, Nha Trang, Cyprus',
    open: 'Open the map',
    imgAlt: 'Event map — Bali, Da Nang, Nha Trang, Cyprus',
  },
};

/**
 * Статический интро-экран ХАБОВ (главная и города) — LCP-элемент страницы.
 *
 * Почему отдельный блок, а не тот, что был в #root: createRoot().render()
 * стирает содержимое #root целиком, поэтому статическое интро исчезало в
 * момент монтирования React, а LCP-элементом становилась картинка React-интро,
 * отрисованная на ~1 136 мс (прогон 133, 07.12.2026: LCP 4,1–4,7 с при
 * TBT ≤ 260 мс). Теперь разметка лежит в <body> ПЕРЕД #root и React её не
 * трогает: картинка с fetchpriority=high стоит в первичном HTML и красится
 * сразу, а SPA снимает оверлей в том же коммите, где печатает своё интро.
 *
 * Разметка 1:1 с src/components/MobileMapIntro.tsx (className → class,
 * fetchPriority → fetchpriority): баннер прижат к низу экрана (minHeight
 * 15rem), превью карты — тот же srcset 480w/828w, тексты — MAP_INTRO_TEXT
 * (синхронно с i18n ru.ts/en.ts). Поэтому переход «статика → SPA» не двигает
 * картинку.
 *
 * Внутри — крошечный fail-safe скрипт: если бандл не загрузился/упал, кнопка
 * всё равно снимает оверлей и пишет тот же localStorage-ключ, что SPA.
 */
/** Классы кнопки «Открыть карту» — одни и те же в статическом интро-оверлее
 *  хабов и в статическом блоке категорийной посадочной (beta 2.12). */
export const INTRO_OPEN_BTN_CLASS =
  'mt-4 self-start rounded-full bg-[#E66343] px-6 py-3 text-base font-semibold text-white shadow-[0_8px_24px_rgba(230,99,67,0.45)] transition hover:bg-[#d4553a] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

/** Подпись кнопки первого экрана датовых посадочных (месяц/неделя/сегодня,
 *  beta 2.13): карты на них нет — «Открыть афишу» / «Open the lineup», а не
 *  «Открыть карту». Синхронно с mapIntro.openLineup в src/i18n/ru.ts|en.ts. */
const DATE_OPEN_TEXT = { ru: 'Открыть афишу', en: 'Open the lineup' };

/** Кнопка [data-intro-open] статического блока-первого экрана (beta 2.12+):
 *  text — видимая подпись («Открыть карту» у категорийных, «Открыть афишу» у
 *  датовых). */
function introOpenButtonHtml(text) {
  return `  <p class="seo-category-open"><button type="button" data-intro-open class="${INTRO_OPEN_BTN_CLASS}">${esc(text)}</button></p>`;
}

/** Fail-safe кнопки (beta 2.12): на ≤767px клик шлёт map-intro-open — на него
 *  подписан SPA (main.tsx) и монтируется. Ключ localStorage
 *  map_intro_dismissed_v1 НЕ пишется: он управляет интро-хабом. На десктопе
 *  скрипт ничего не делает. blockId — id статического блока-первого экрана. */
function introOpenBoot(blockId) {
  return [
    `(function(){var el=document.getElementById("${blockId}");if(!el)return;`,
    'var mobile=false;try{mobile=window.matchMedia("(max-width: 767px)").matches;}catch(e){}',
    'if(!mobile)return;',
    'var btn=el.querySelector("[data-intro-open]");if(!btn)return;',
    'btn.addEventListener("click",function(ev){ev.preventDefault();',
    'try{window.dispatchEvent(new CustomEvent("map-intro-open"));}catch(e){}',
    '});})();',
  ].join('');
}

export function staticIntroHtml(previewUrl, lang = 'ru', innerHtml = '') {
  const t = MAP_INTRO_TEXT[lang === 'en' ? 'en' : 'ru'];
  // beta 1.17: на 412 px превью 780 px избыточно — srcset 480w/828w, src прежний.
  const previewSmall = previewUrl.replace(/\.webp$/, '-480.webp');
  // Ключ обязан совпадать с MAP_INTRO_KEY (src/lib/mobileIntro.ts): по нему
  // SPA решает, показывать ли интро после монтирования.
  const boot = [
    '(function(){var el=document.getElementById("seo-intro-static");if(!el)return;',
    'var KEY="map_intro_dismissed_v1";',
    'var mobile=false;try{mobile=window.matchMedia("(max-width: 767px)").matches;}catch(e){}',
    'var dismissed=false;try{dismissed=localStorage.getItem(KEY)==="1";}catch(e){}',
    'if(!mobile||dismissed){if(el.parentNode)el.parentNode.removeChild(el);return;}',
    'var btn=el.querySelector("[data-intro-open]");if(!btn)return;',
    'btn.addEventListener("click",function(ev){ev.preventDefault();',
    'try{localStorage.setItem(KEY,"1");}catch(e){}',
    'el.style.display="none";el.setAttribute("hidden","");',
    'try{window.dispatchEvent(new CustomEvent("map-intro-open"));}catch(e){}',
    '});})();',
  ].join('');
  return [
    '<div id="seo-intro-static" data-intro-static>',
    // Статический SEO-блок города (если передан) лежит прямо в прокручиваемой
    // зоне интро: h1/абзац/ссылки видны и краулеру, и как LCP-элемент из
    // первичного HTML, без ожидания React (SPA потом переносит этот же узел
    // в свой слот). Геометрия — как у MobileMapIntro (7.5rem сверху, 15rem
    // снизу под баннер).
    ...(innerHtml
      ? [
          '  <div class="intro-scroll">',
          '    <div class="seo-intro-slot" style="padding-top:calc(7.5rem + env(safe-area-inset-top, 0px));padding-bottom:calc(15rem + env(safe-area-inset-bottom, 0px))">',
          innerHtml,
          '    </div>',
          '  </div>',
          '  <div class="intro-fade" style="bottom:15rem"></div>',
        ]
      : []),
    `  <div class="intro-banner" style="min-height:15rem;padding-bottom:calc(1.25rem + env(safe-area-inset-bottom, 0px))">`,
    `    <img data-static-intro class="seo-intro-static-bg" src="${esc(previewUrl)}" srcset="${esc(previewSmall)} 480w, ${esc(previewUrl)} 828w" sizes="100vw" alt="${esc(t.imgAlt)}" fetchpriority="high" decoding="async" />`,
    '    <div class="intro-banner-shade"></div>',
    `    <h2 class="max-w-[19rem] text-[23px] font-extrabold leading-tight tracking-tight text-white drop-shadow-md">${esc(t.title)}</h2>`,
    `    <p class="mt-2 max-w-[19rem] text-[14px] leading-snug text-white/90 drop-shadow">${esc(t.subtitle)}</p>`,
    `    <button type="button" data-intro-open class="${INTRO_OPEN_BTN_CLASS}">${esc(t.open)}</button>`,
    '  </div>',
    `  <script>${boot}</script>`,
    '</div>',
  ].join('\n');
}

/**
 * EN-версия статического SEO-блока города для /en/<city>/ (тот же id,
 * что у RU — SPA удаляет оба): h1/intro/FAQ EN (CITY_SEO_EN — синхронно
 * с en.ts:574-633), строка «Updated: …» (аналог «Афиша обновлена»), блок
 * ближайших событий — только события с EN-версией (eventHasEn: title_en непуст
 * ИЛИ source_lang='en'): имя = title_en||title, ссылка на ЖИВУЮ EN-страницу
 * события /en/event/<id>/<eventSlug(ev,'en')>/ (п. 2.3: страницы
 * сгенерированы пре-рендером — битых ссылок нет).
 */
function citySeoHtmlEn(seo, evs, categoriesHtml = '', cityPathKey = '', restEvs = []) {
  const faq = seo.faq
    .map(
      (f) =>
        `    <details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`,
    )
    .join('\n');
  const lines = [
    '<div id="seo-city-block">',
    // Видимая крошка «Home › Cyprus › Nicosia › What's on» — та же иерархия,
    // что BreadcrumbList в JSON-LD страницы (cityJsonLd): общий pageCrumbChain.
    crumbNavHtml(
      pageCrumbChain({
        path: cityPathKey,
        lang: 'en',
        last: "What's on",
        lastItem: `${SITE_URL}/en/${cityPathKey}/`,
        cityIsLink: false,
      }),
      CRUMB_TEXT.en.aria,
    ),
    `  <h1>${esc(seo.h1)}</h1>`,
    `  <p>${esc(seo.intro)}</p>`,
    `  <p class="seo-updated">Updated: <time datetime="${TODAY_ISO}">${enDate(TODAY_ISO)}</time></p>`,
    ...(cityPathKey && WEEK_READY_PATHS.has(cityPathKey)
      ? [`  <p><a href="/en/${cityPathKey}/this-week/">Events this week →</a></p>`]
      : []),
    // «Today» существует всегда (200) — ссылка без гейта (см. RU-версию).
    ...(cityPathKey && TODAY_PATHS.has(cityPathKey)
      ? [`  <p><a href="/en/${cityPathKey}/today/">Events today →</a></p>`]
      : []),
    ...(cityPathKey && (MONTH_READY.get(cityPathKey) || []).length
      ? [
          `  <p>${(MONTH_READY.get(cityPathKey) || [])
            .slice(0, 3)
            .map(
              (key) =>
                `<a href="/en/${cityPathKey}/${key}/">Events in ${monthLabel(key, 'en')} →</a>`,
            )
            .join(' · ')}</p>`,
        ]
      : []),
  ];
  if (Array.isArray(evs) && evs.length) {
    // «Events in Bali» / «Events and things to do in Cyprus» → «Upcoming events
    // in …» (падежная часть h1 переиспользуется; второй шаблон — для Кипра,
    // где h1 сформулирован иначе, чем у городов ЮВА).
    const where = seo.h1.replace(/^(?:Events and things to do in|Events in)\s+/, '');
    lines.push(`  <h2>Upcoming events in ${esc(where)}</h2>`, '  <ul>');
    for (const ev of evs) {
      const sd = nextOccurrenceDate(ev, TODAY_ISO);
      // EN-версия события (Фаза 2: страница /en/event/<id>/<eventSlug(ev,'en')>/
      // сгенерирована пре-рендером — ссылка живая)
      const url = `${SITE_URL}/en/event/${ev.id}/${eventSlug(ev, 'en')}/`;
      const name = ev.title_en || ev.title || '';
      const price = ev.price != null ? Number(ev.price) : null;
      // Валюта неизвестна -> код не печатаем вовсе (было 'usd': «200000 USD» у вьетнамских карточек)
      const currency =
        typeof ev.currency === 'string' && ev.currency
          ? ev.currency.toUpperCase()
          : '';
      let priceText = '';
      if (price != null && price > 0) {
        priceText = currency ? `${price} ${currency}` : String(price);
      } else if (Boolean(ev.donation)) {
        priceText = 'Donation';
      } else if (price === 0) {
        priceText = 'Free';
      }
      const parts = [];
      // Ongoing multi-day event (started earlier, ends later): show the interval,
      // a lone past start date reads as "already over". Mirrors the RU block.
      const lastDay = typeof ev.end_date === 'string' ? ev.end_date.slice(0, 10) : '';
      if (sd && sd.slice(0, 10) < TODAY_ISO && lastDay >= TODAY_ISO) {
        parts.push(
          `<time datetime="${esc(sd)}">${esc(enDate(sd))}</time> – <time datetime="${esc(lastDay)}">${esc(enDate(lastDay))}</time>`,
        );
      } else if (sd) parts.push(`<time datetime="${esc(sd)}">${esc(enDate(sd))}</time>`);
      if (name) parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
      if (priceText) parts.push(`<span>${esc(priceText)}</span>`);
      lines.push(`    <li>${parts.join(' — ')}</li>`);
    }
    lines.push('  </ul>');
  }
  // Остальные события (сверх первых MAX_CITY_EVENTS) — входящие ссылки для
  // событий редких категорий и тех, что не попали в «Upcoming» (см. citySeoHtml).
  const restLinesEn = [];
  if (Array.isArray(restEvs) && restEvs.length) {
    const restWhere = seo.h1.replace(/^(?:Events and things to do in|Events in)\s+/, '');
    restLinesEn.push('  <section class="seo-more">');
    restLinesEn.push(`  <h2>More events in ${esc(restWhere)} (${restEvs.length})</h2>`, '  <ul>');
    for (const ev of restEvs) {
      const sd = nextOccurrenceDate(ev, TODAY_ISO);
      const url = `${SITE_URL}/en/event/${ev.id}/${eventSlug(ev, 'en')}/`;
      const name = ev.title_en || ev.title || '';
      const parts = [];
      if (sd) parts.push(`<time datetime="${esc(sd)}">${esc(enDate(sd))}</time>`);
      if (name) parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
      restLinesEn.push(`    <li>${parts.join(' — ')}</li>`);
    }
    restLinesEn.push('  </ul>', '  </section>');
  }
  // Перелинковка направлений (см. citySeoHtml): EN-версии городов ↔ /en/cyprus/.
  const otherCitiesEn =
    cityPathKey === 'cyprus'
      ? [['bali', 'in Bali'], ['da-nang', 'in Da Nang'], ['nha-trang', 'in Nha Trang']]
      : [['cyprus', 'in Cyprus']];
  if (cityPathKey) {
    lines.push(
      `  <p>Other destinations on MyPins: ${otherCitiesEn
        .map(([p, label]) => `<a href="/en/${p}/">${esc(label)}</a>`)
        .join(', ')}.</p>`,
    );
  }
  lines.push('  <h2>FAQ</h2>', faq);
  if (categoriesHtml) lines.push(categoriesHtml);
  if (restLinesEn.length) {
    lines.push('  <div class="seo-more-wrap">');
    lines.push(...restLinesEn);
    lines.push('  </div>');
  }
  lines.push('</div>', '');
  return lines.join('\n');
}

/** JSON-LD FAQPage городской страницы: те же вопросы и ответы, что в
 * видимом блоке <details><summary> (citySeoHtml). Отдельный ld+json-скрипт —
 * базовый @graph WebSite/Organization из index.html остаётся первым. */
function faqPageJsonLd(faq) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };
}

/** JSON-LD городской страницы (/cyprus/, /bali/, /en/…): @graph
 * [CollectionPage, ItemList ближайших событий, BreadcrumbList «Главная > Город >
 * Афиша», FAQPage]. Иерархия крошки та же, что у видимой (citySeoHtml), и та же
 * форма, что у страниц «город × категория» (categoryJsonLd). Город с
 * распознаванием cityCrumb: name — RU/EN имя города (Кипр/Cyprus). */
function cityJsonLd(seo, evs, path, lang) {
  const en = lang === 'en';
  const url = `${SITE_URL}${en ? '/en' : ''}/${path}/`;
  const cityName = en
    ? CAT_CITY_NAME_EN[path] || path
    : CAT_CITY_CRUMB_RU[path] || path;
  const graph = [
    {
      '@type': 'CollectionPage',
      url,
      name: seo?.h1 || cityName,
      inLanguage: en ? 'en' : 'ru',
      isPartOf: {
        '@type': 'WebSite',
        name: 'MyPins',
        url: `${SITE_URL}${en ? '/en' : ''}/`,
      },
    },
  ];
  if (Array.isArray(evs) && evs.length) {
    graph.push({
      '@type': 'ItemList',
      numberOfItems: evs.length,
      itemListOrder: 'https://schema.org/ItemListOrderAscending',
      itemListElement: evs.map((ev, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: en
          ? ev.title_en || ev.title || ''
          : ev.title_ru || ev.title || ev.title_en || '',
        url: `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${eventSlug(
          ev,
          en ? 'en' : 'ru',
        )}/`,
      })),
    });
  }
  graph.push({
    '@type': 'BreadcrumbList',
    itemListElement: crumbLdItems(
      pageCrumbChain({
        path,
        lang,
        last: en ? "What's on" : 'Афиша',
        lastItem: url,
        cityIsLink: false,
      }),
    ),
  });
  if (seo?.faq?.length) {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: seo.faq.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    });
  }
  return { '@context': 'https://schema.org', '@graph': graph };
}

// --- Серии событий: одно название + одно место, много дат (промпт SEO-Гуру) ---

// Сколько ближайших дат серии показывать в блоке «Другие даты серии»
// (компромисс «полезно/не спамить»; поднимать по запросу владельца)
const SERIES_MAX_DATES = 5;
// Округление координат до 3 знаков = «то же место» ~110 м (промпт: в пределах 100 м)
const SERIES_COORD_DECIMALS = 3;

/** Нормализация названия для ключа серии: регистр и пробелы не важны */
function normTitleKey(v) {
  return String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Ключ места события: округлённые координаты, без координат — адрес; нет
 * ни того, ни другого — null (серию по такому событию не собрать).
 * Валидность координат — как isValidCoords (src/lib/coords.ts): (0,0) и
 * выход за диапазон считаются отсутствием места. */
function seriesPlaceKey(ev) {
  const lat = Number(ev.lat);
  const lng = Number(ev.lng);
  if (
    ev.lat != null &&
    ev.lng != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  ) {
    return `${lat.toFixed(SERIES_COORD_DECIMALS)},${lng.toFixed(SERIES_COORD_DECIMALS)}`;
  }
  const addr = normTitleKey(ev.address);
  return addr ? `addr:${addr}` : null;
}

/** Все варианты названия карточки (RU и EN) — логика titleAliases из
 * scripts/dedupe-events.mjs: у копий одного события совпадает хоть один */
function titleAliases(ev) {
  const out = new Set();
  for (const t of [ev.title_ru, ev.title, ev.title_en]) {
    const n = normTitleKey(t);
    if (n) out.add(n);
  }
  return [...out];
}

/** Дата вхождения события для сравнения серий (как JSON-LD startDate) */
function occurrence(ev) {
  return String(nextOccurrenceDate(ev, TODAY_ISO));
}

/** Дата АРХИВНОЙ карточки для title/og:title: собственная start_date карточки,
 *  иначе прежний fallback — ближайшее вхождение серии. Нужна потому, что у
 *  дневной/недельной серии nextOccurrenceDate = max(start_date, сегодня): на
 *  архивных страницах все карточки серии получали дату сборки и одинаковый
 *  заголовок (28 страниц «Tiên Sa Show», 38 групп дублей title). */
function archiveDateIso(ev) {
  const iso = typeof ev.start_date === 'string' ? ev.start_date.slice(0, 10) : '';
  return iso || occurrence(ev);
}

/** Разница дат в днях (ISO YYYY-MM-DD): b − a; нечисловая дата — «далеко» */
function dayGap(a, b) {
  const diff = (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000;
  return Number.isFinite(diff) ? Math.round(diff) : Number.MAX_SAFE_INTEGER;
}

/**
 * Серии событий — ОДИН раз на сборку, по всему массиву events. Событие
 * попадает в серию, если совпало место (seriesPlaceKey) И любой вариант
 * названия (titleAliases) с другим событием, у которых РАЗНЫЕ даты
 * вхождения. Группы склеиваются объединением по общим ключам (событие с
 * RU- и EN-названием не выпадает из серии, если у копий заполнено только
 * одно из полей).
 * Возвращает: byId — Map(id события → массив соседей серии, отсортированный
 * по дате вхождения, не длиннее SERIES_MAX_DATES), seriesCount и
 * pagesWithBlock — для лога сборки.
 */
function buildSeries(events) {
  const parent = new Map();
  const ensure = (k) => {
    if (!parent.has(k)) parent.set(k, k);
  };
  const find = (k) => {
    ensure(k);
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(k) !== r) {
      const next = parent.get(k);
      parent.set(k, r);
      k = next;
    }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const node = (i) => `e:${i}`;
  const key = (place, alias) => `k:${place}|${alias}`;
  events.forEach((ev, i) => {
    if (!ev || typeof ev.id !== 'string') return;
    const place = seriesPlaceKey(ev);
    if (!place) return;
    ensure(node(i));
    for (const alias of titleAliases(ev)) union(node(i), key(place, alias));
  });

  const comps = new Map();
  events.forEach((ev, i) => {
    if (!ev || typeof ev.id !== 'string' || !parent.has(node(i))) return;
    const root = find(node(i));
    if (!comps.has(root)) comps.set(root, []);
    comps.get(root).push(ev);
  });

  const byId = new Map();
  let seriesCount = 0;
  let pagesWithBlock = 0;
  for (const group of comps.values()) {
    // Серия — минимум ДВЕ разные даты вхождения: копии с одной датой это
    // дубли (их разводит scripts/dedupe-events.mjs), а не серия
    const occ = new Map(group.map((ev) => [ev, occurrence(ev)]));
    if (new Set(occ.values()).size < 2) continue;
    seriesCount += 1;
    const sorted = [...group].sort((a, b) => occ.get(a).localeCompare(occ.get(b)));
    for (const ev of sorted) {
      const own = occ.get(ev);
      // Ближайшие к дате вхождения самой страницы даты серии, при равной
      // разнице (±N дней) первой идёт более поздняя дата; в HTML блок
      // выводится по возрастанию даты (см. seriesDatesHtml)
      const sibs = sorted
        .filter((o) => o.id !== ev.id && occ.get(o) !== own)
        .sort((a, b) => {
          const da = Math.abs(dayGap(occ.get(a), own));
          const db = Math.abs(dayGap(occ.get(b), own));
          if (da !== db) return da - db;
          return occ.get(b).localeCompare(occ.get(a));
        })
        .slice(0, SERIES_MAX_DATES)
        .sort((a, b) => occ.get(a).localeCompare(occ.get(b)));
      if (!sibs.length) continue;
      byId.set(ev.id, sibs);
      pagesWithBlock += 1;
    }
  }
  return { byId, seriesCount, pagesWithBlock };
}

/**
 * Блок «Другие даты серии»/«Other dates in this series» — видимые внутренние
 * ссылки на страницы того же события в другие даты (Фаза 2 промпта).
 * Ссылки относительные (/event/… и /en/event/…), как и сами страницы;
 * сама страница в списке не участвует, EN-блок ссылается только на события
 * с существующей EN-страницей (title_en непуст ИЛИ source_lang='en').
 * Пусто (нет соседей) — блока нет.
 */
function seriesDatesHtml(sibs, lang = 'ru') {
  const en = lang === 'en';
  const items = (sibs ?? [])
    .filter((s) => s && typeof s.id === 'string' && typeof s.title === 'string')
    .filter((s) => !en || eventHasEn(s))
    .map((s) => {
      const date = occurrence(s);
      const slug = eventSlug(s, en ? 'en' : 'ru');
      const href = en ? `/en/event/${s.id}/${slug}/` : `/event/${s.id}/${slug}/`;
      const text = en ? enDate(date) : ruDate(date);
      return `    <li><a href="${esc(href)}"><time datetime="${esc(date)}">${esc(text)}</time></a></li>`;
    });
  if (!items.length) return '';
  return [
    `  <p>${en ? 'Other dates in this series:' : 'Другие даты серии:'}</p>`,
    '  <ul>',
    ...items,
    '  </ul>',
  ].join('\n');
}

// --- Похожие события: тот же город + та же категория (промпт Z, план §4.1.4) ---
// Внутренняя перелинковка говорящих соседей: на странице события — блок
// «Похожие события»/«Similar events» со ссылками на другие активные события
// того же города (cityCrumb) И той же категории.

// Сколько похожих событий максимум в блоке
const MAX_SIMILAR = 6;
// Минимум кандидатов, при котором блок выводится (анти-тонкий контент)
const MIN_SIMILAR = 3;

// --- Прошедшие (архивные) события: их страницы обязаны отдавать 200 ---
// archive-past.mjs переводит завершившиеся события active → archived, после
// чего они исчезали из пре-рендера и sitemap, а Google Search Console показывал
// по ним «Не найдено (404)» (~1400 URL). Набор для СТРАНИЦ: активные + все
// архивные (RPC list_past_events — security definer, читается анонимом, т.к.
// RLS отдаёт анониму только active, а list_all_events закрыт).
//
// ОКНО АРХИВА (решение владельца 05.11.2026, было 12 месяцев): прошедшие
// события не старше ARCHIVE_WINDOW_DAYS дней попадают в sitemap И в видимые
// блоки со ссылками на архив («Прошедшие события: <город>» на городских
// страницах и добор в «Похожие события»). Более старые страницы по-прежнему
// ОТДАЮТ 200 (иначе в GSC снова волна «Не найдено (404)»), но выпадают из
// карты и из этих блоков — чтобы набор ссылок совпадал с набором sitemap.
// Менять окно здесь — одна правка: другие места читают константу.
const ARCHIVE_WINDOW_DAYS = 90;

// Окно ИНДЕКСИРУЕМОСТИ архива (решение 06.11.2026, изменено 31.12.2026 —
// ТЗ 1905): прошедшее событие НИКОГДА не индексируется — страница отдаёт 200,
// но получает noindex,follow и не попадает в sitemap. Тонкий архив (~1 000
// знаков, ~10 КБ) не должен составлять 80% карты сайта: в карте только
// активные события. 0 — индексируется только активное. Окно меняется здесь,
// другие места читают константу. ЗЕРКАЛО: ARCHIVE_INDEX_WINDOW_DAYS в
// src/lib/dates.ts (SPA) — менять оба значения одинаково.
const ARCHIVE_INDEX_WINDOW_DAYS = 0;

// Окно ВИДИМЫХ блоков «Прошедшие события» (городские страницы, восстановленные
// ячейки, «Похожие события» у архива): как было при окне индексируемости 14 дн.
// Блоки не трогаем: ссылки с них ведут на noindex-страницы — это допустимо
// (ТЗ 1905), инвариант «ссылки == sitemap» для архивных целей ослаблен.
const ARCHIVE_BLOCK_WINDOW_DAYS = 14;

// Сколько прошедших событий тянем за один запрос (лимит PostgREST — 1000 строк)
const PAST_PAGE_SIZE = 1000;
// То же для АКТИВНЫХ: активных событий уже больше 1000, а PostgREST отдаёт
// максимум 1000 строк за запрос — без пагинации события с поздними датами
// (декабрь+) молча выпадали из статики, sitemap и карты.
const ACTIVE_PAGE_SIZE = 1000;

/** Последний день события (end_date или start_date) как ISO-строка или null */
function eventLastDay(ev) {
  const d = ev && (ev.end_date || ev.start_date);
  return typeof d === 'string' && d ? d.slice(0, 10) : null;
}

/** Событие завершилось (последний день раньше сегодняшнего)? */
function isPastEvent(ev) {
  const iso = eventLastDay(ev);
  return Boolean(iso) && iso < TODAY_ISO;
}

/** Начало окна архива (ISO): события, закончившиеся раньше этой даты, в sitemap
 *  и в видимых блоках со ссылками на архив не публикуются (страницы живут). */
function archiveCutoffIso() {
  const cutoff = new Date(`${TODAY_ISO}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - ARCHIVE_WINDOW_DAYS);
  return cutoff.toISOString().slice(0, 10);
}

/** Прошедшее событие вне окна индексируемости архива: страница 200 + noindex,
 *  вне sitemap. Оставлено как читаемое имя для логов сборки. */
function pastOutsideArchiveWindow(ev) {
  return !archiveIndexable(ev);
}

/** Начало окна ИНДЕКСИРУЕМОСТИ архива (ISO): последний день события раньше
 *  этой даты → страница отдаёт 200 с noindex,follow и вне sitemap. */
function archiveIndexCutoffIso() {
  const cutoff = new Date(`${TODAY_ISO}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - ARCHIVE_INDEX_WINDOW_DAYS);
  return cutoff.toISOString().slice(0, 10);
}

/** Архивная страница остаётся в индексе и в sitemap: событие прошедшее (не
 *  «снято с афиши» — там дата в будущем, событие не состоится) и его последний
 *  день не старше ARCHIVE_INDEX_WINDOW_DAYS. Единственное правило отбора для
 *  sitemap, видимых архивных блоков и noindex — расхождений быть не должно. */
function archiveIndexable(ev) {
  const iso = eventLastDay(ev);
  if (!iso) return false;
  if (!isPastEvent(ev)) return false; // «снято с афиши»: дата в будущем
  return iso >= archiveIndexCutoffIso();
}

/** Прошедшее событие для ВИДИМЫХ блоков «Прошедшие события» (город, ячейка,
 *  «Похожие события» у архива): последний день не старше ARCHIVE_BLOCK_WINDOW_DAYS.
 *  Отдельное окно от индексируемости (ТЗ 1905): страницы архива теперь всегда
 *  noindex, но блоки ссылаться на них могут — их состав не меняем. */
function archiveBlockShowable(ev) {
  const iso = eventLastDay(ev);
  if (!iso) return false;
  if (!isPastEvent(ev)) return false;
  const cutoff = new Date(`${TODAY_ISO}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - ARCHIVE_BLOCK_WINDOW_DAYS);
  return iso >= cutoff.toISOString().slice(0, 10);
}

/**
 * <lastmod> АКТИВНОГО события: дата последнего изменения записи (updated_at),
 * а не дата сборки. Без этого каждую ночь все ~2000 URL событий объявляются
 * «обновлёнными сегодня»: сигнал свежести обесценивается, краулер переобходит
 * те же адреса, а новые страницы ждут в очереди. Нет updated_at (или он из
 * будущего) → дата сборки, как было.
 */
function activeLastmod(ev) {
  const iso = typeof ev.updated_at === 'string' ? ev.updated_at.slice(0, 10) : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && iso <= TODAY_ISO) return iso;
  // Карточки list_active_event_cards не несут updated_at: без даты снимка
  // все активные события объявлялись «изменёнными сегодня» каждую сборку.
  if (SNAPSHOT_DATA_ISO && SNAPSHOT_DATA_ISO <= TODAY_ISO) return SNAPSHOT_DATA_ISO;
  return TODAY_ISO;
}

/**
 * Все архивные события постранично (PostgREST отдаёт максимум 1000 строк).
 * Пустой ответ — не ошибка: архив может быть пуст, но молча терять страницы
 * нельзя, поэтому о размере набора пишем в лог сборки.
 *
 * ПОРЯДОК ОБЯЗАТЕЛЕН, иначе сборка «плывёт»: RPC сортирует по
 * coalesce(end_date, start_date) desc без tie-breaker, а у сотен событий одна
 * дата — при пагинации строки «прыгают» между страницами (дубли и пропуски).
 * Дубль id, попавший в rows дважды, dedupeCopies считал группой дублей
 * (list.length = 2 у ОДНОГО события) и снимал саму запись с публикации:
 * 06.11.2026 между двумя сборками так «исчезли» 234 архивные страницы.
 * Поэтому: стабильный порядок + схлопывание повторных id после загрузки.
 */
async function loadPastEvents(db) {
  const all = [];
  const seen = new Set();
  for (let from = 0; ; from += PAST_PAGE_SIZE) {
    const { data, error } = await db
      .rpc('list_past_events')
      .order('end_date', { ascending: false, nullsFirst: false })
      .order('start_date', { ascending: false })
      .order('id')
      .range(from, from + PAST_PAGE_SIZE - 1);
    if (error) {
      console.error(`seo-prerender: ошибка list_past_events: ${logErr(error)}`);
      // Тот же аварийный путь: страницы прошедших событий при недоступной БД не
      // генерируются (пустой набор), но сборка и деплой проходят.
      if (String(process.env.SEO_SNAPSHOT_FALLBACK || '') === '1') {
        const snap = archiveSnapshotEvents();
        if (snap) return snap;
        return all;
      }
      process.exit(1);
    }
    const rows = data ?? [];
    for (const row of rows) {
      const id = String(row?.id ?? '').toLowerCase();
      if (!id || seen.has(id)) continue; // повторный id — не «дубль-копия»
      seen.add(id);
      all.push(row);
    }
    if (rows.length < PAST_PAGE_SIZE) break;
  }
  return decodeEventEntitiesAll(all);
}

/**
 * Аварийный источник активного набора при недоступной БД (402 exceed_egress_quota):
 * карточки из public/data/events.json. Файл кладёт build-events-snapshot.mjs
 * (при сбое БД — качает снапшот с https://mypins.site). Включается только
 * SEO_SNAPSHOT_FALLBACK=1: страницы получаются БЕДНЕЕ живых (в снапшоте нет
 * description/photos — их дозагрузка ниже просто не сработает), поэтому это
 * осознанная деградация ради того, чтобы сборка и деплой во время блока
 * проходили, а карта не опустела.
 */
/**
 * Архив прошедших событий из снапшота (scripts/build-events-snapshot.mjs →
 * public/data/archive.json). Аварийный источник, когда RPC list_past_events
 * недоступен: без него аварийная сборка снимала с прода все архивные страницы
 * (09.11.2026 sitemap 5830 → 2790 loc, 3 028 URL отдавали 404).
 */
function archiveSnapshotEvents() {
  const file = join(ROOT, 'public/data/archive.json');
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const events = Array.isArray(raw) ? raw : raw?.events;
    const gen = Array.isArray(raw) ? '(массив без generated_at)' : raw?.generated_at;
    if (Array.isArray(events) && events.length >= 50) {
      console.warn(`seo-prerender: архив из снапшота: ${events.length} записей, generated_at ${gen}`);
      return events;
    }
    console.warn(`seo-prerender: archive-snapshot пуст (${Array.isArray(events) ? events.length : 'нет массива'}) — архивные страницы будут сняты`);
    return null;
  } catch {
    console.warn('seo-prerender: archive-snapshot отсутствует — архивные страницы будут сняты');
    return null;
  }
}

/**
 * Карточки снимка, у которых нет будущего вхождения (событие закончилось, а
 * база недоступна и в архив его не перевела). Заполняется в аварийном пути
 * loadActiveEvents(); главный поток добавляет их к архиву, чтобы они получали
 * архивную страницу (плашка «Событие прошло», noindex по окну), а не висели в
 * карте и sitemap как предстоящие. 15.11.2026 так было 370 карточек — 740 URL.
 */
const SNAPSHOT_FINISHED_PAST = [];
/** Дата снимка (generated_at, YYYY-MM-DD) — потолок lastmod в аварийном режиме. */
let SNAPSHOT_DATA_ISO = null;

function snapshotFallbackEvents(reason) {
  if (String(process.env.SEO_SNAPSHOT_FALLBACK || '') !== '1') return null;
  // Полный снимок (scripts/build-events-snapshot.mjs → events-full.json) —
  // первый выбор: только в нём есть description*, photos и website. events.json
  // — облегчённый файл для SPA, этих полей в нём нет по составу; он остаётся
  // вторым источником, если полный снимок не собрался.
  const files = [
    join(ROOT, 'public/data/events-full.json'),
    join(ROOT, 'public/data/events.json'),
  ];
  let cards = null;
  let raw = null;
  let used = null;
  let lastError = null;
  SNAPSHOT_DATA_ISO = null;
  for (const file of files) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
      const list = Array.isArray(raw) ? raw : raw?.cards;
      if (Array.isArray(list) && list.length >= 50) {
        cards = list;
        used = file;
        break;
      }
      lastError = `${file}: карточек ${list?.length ?? 0} < 50`;
    } catch (err) {
      lastError = `${file}: ${err.message}`;
    }
  }
  if (!cards) {
    console.error(`seo-prerender: фолбэк снапшота недоступен (${lastError}) — падаю как раньше.`);
    return null;
  }
  const gen = String(raw && !Array.isArray(raw) ? raw.generated_at || '' : '').slice(0, 10);
  SNAPSHOT_DATA_ISO = /^\d{4}-\d{2}-\d{2}$/.test(gen) ? gen : null;
  const meta = raw && !Array.isArray(raw) ? raw.meta : null;
  const withPhoto = cards.filter((c) => Array.isArray(c.photos) && c.photos.length).length;
  const withText = cards.filter(
    (c) => String(c.description_ru || c.description_en || c.description || '').trim().length > 0,
  ).length;
  console.warn(
    `seo-prerender: снимок ${used.split(/[\\/]/).slice(-1)[0]}: ${cards.length} карточек, ` +
      `с описанием ${withText}, с фото ${withPhoto}` +
      (meta ? `, degraded=${meta.degraded}${meta.missing?.length ? ` (нет: ${meta.missing.join(', ')})` : ''}` : ''),
  );
  const rows = cards
    .filter((c) => c && c.id && c.start_date)
    .map((c) => ({
      ...c,
      // Карточки облегчённого RPC не несут status: без него dedupeCopies не
      // считал их активными и снимал с публикации в пользу архивной копии —
      // 109 событий исчезали из sitemap (10.11.2026).
      status: c.status ?? 'active',
      // title — оригинальный заголовок. Пре-рендер пропускает карточку без
      // строкового title, поэтому подстраховываемся переводом: снимок без
      // title один раз уже дал 0 активных страниц (02.12.2026).
      title: typeof c.title === 'string' && c.title ? c.title : c.title_ru || c.title_en || '',
      description: c.description ?? '',
      description_ru: c.description_ru ?? '',
      description_en: c.description_en ?? '',
    }));
  // Разбор по будущему вхождению: закончившиеся карточки не должны публиковаться
  // как активные (startDate в прошлом, плашки «Событие прошло» нет, noindex нет).
  // «Закончилось» = последний день в прошлом. У серий с recurrence — по
  // следующему вхождению (бессрочная серия остаётся активной). Многодневное
  // событие, идущее сейчас, активным и остаётся: nextOccurrenceDate для
  // не-серийных возвращает start_date и такие события ошибочно уходили в архив.
  const isFinished = (c) => {
    const recur = c.recurrence && typeof c.recurrence === 'object';
    if (recur) {
      const next = nextOccurrenceDate(c, TODAY_ISO);
      return Boolean(next) && next < TODAY_ISO;
    }
    const last = String(c.end_date || c.start_date || '').slice(0, 10);
    return Boolean(last) && last < TODAY_ISO;
  };
  const finished = rows.filter(isFinished);
  const finishedIds = new Set(finished.map((c) => String(c.id).toLowerCase()));
  const active = rows.filter((c) => !finishedIds.has(String(c.id).toLowerCase()));
  SNAPSHOT_FINISHED_PAST.length = 0;
  // В архивном наборе статус архивный: он же решает, что Event-узел в JSON-LD
  // не выводится, а страница идёт по режиму 'past'.
  SNAPSHOT_FINISHED_PAST.push(...finished.map((c) => ({ ...c, status: 'archived' })));
  console.warn(
    `seo-prerender: БД недоступна (${logErr(reason)}) — активный набор взят из снимка: ${active.length} карточек ` +
      `(снимок от ${SNAPSHOT_DATA_ISO ?? 'дата неизвестна'}: переведено в архив ${finished.length}), английский/описания могут быть пустыми.`,
  );
  return decodeEventEntitiesAll(active);
}

/**
 * Все АКТИВНЫЕ события постранично. RPC list_active_events одним запросом
 * отдавал ровно 1000 строк (лимит PostgREST), а активных уже 1127: события с
 * поздними датами (весь декабрь 2026 и январь 2027) молча выпадали — у них не
 * было страницы /event/<id>/, они не попадали в sitemap, а карта показывала не
 * всё. Пагинация — через query-параметры limit/offset (.range(): заголовок
 * Range у POST /rest/v1/rpc игнорируется).
 * Порядок — start_date, id: по одной дате порядок строк в БД произволен, и без
 * tie-breaker строки «прыгают» между страницами (дубли и пропуски). Тот же
 * порядок задан в самой функции (миграция 20261003) и повторён в запросе —
 * так пагинация детерминирована, даже если функция отдаст строки иначе.
 * Пересечения страниц гасим по Set(id), о размере набора пишем в лог сборки.
 */
async function loadActiveEvents(db) {
  const all = [];
  const seen = new Set();
  for (let from = 0; ; from += ACTIVE_PAGE_SIZE) {
    const { data, error } = await db
      .rpc('list_active_events')
      .order('start_date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + ACTIVE_PAGE_SIZE - 1);
    if (error) {
      console.error(`seo-prerender: ошибка list_active_events: ${logErr(error)}`);
      // Аварийный путь (квота egress / недоступная БД): сборка не падает, а берёт
      // активный набор из снапшота public/data/events.json (его положил
      // build-events-snapshot.mjs, при сбое БД — прямо с прода). Включается только
      // явно (SEO_SNAPSHOT_FALLBACK=1), иначе поведение прежнее.
      const fallback = snapshotFallbackEvents(error.message);
      if (fallback) return fallback;
      process.exit(1);
    }
    const rows = data ?? [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      all.push(row);
    }
    if (rows.length < ACTIVE_PAGE_SIZE) break;
  }
  // Сущности источников («&amp;», «&#8217;») снимаем ДО экранирования: иначе
  // страница печатает их буквально (дефект dot-1255, 04.12.2026).
  return decodeEventEntitiesAll(all);
}

/**
 * Durable-кэш текстов событий — читается ОДИН раз за сборку.
 *
 * Зачем: публикуемый снимок events-full.json режет описания до 200 знаков
 * (бюджет 400 КБ gzip), а странице нужен полный текст до 600. Кэш в
 * репозитории (scripts/data/event-texts.json.gz) хранит его целиком и не
 * расходует бюджет статики. Нет файла или он битый — тихий пропуск: сборка
 * работает как раньше (тексты из снимка).
 */
let TEXTS_CACHE_READY = false;
let TEXTS_CACHE = {};

function durableTexts() {
  if (TEXTS_CACHE_READY) return TEXTS_CACHE;
  TEXTS_CACHE_READY = true;
  try {
    const cache = loadTextsCache();
    const size = Object.keys(cache).length;
    if (size) {
      const file = String(TEXTS_CACHE_FILE).split(/[\\/]/).slice(-2).join('/');
      console.log(`  тексты: durable-кэш ${size} записей (${file})`);
    }
    TEXTS_CACHE = cache;
  } catch {
    TEXTS_CACHE = {}; // битый/нечитаемый файл — молча пропускаем
  }
  return TEXTS_CACHE;
}

/** Кандидат из кэша: снять сущности источника (dot-1256), схлопнуть пробелы,
 *  усечь до 600. Пустая строка, если текста нет. */
function cacheText(value) {
  if (typeof value !== 'string') return '';
  return clampCacheText(decodeEntities(value), TEXT_CACHE_MAX);
}

/**
 * Удлинить описания активного набора текстами из durable-кэша.
 *
 * Правила (ТЗ 05.12.2026):
 *  - кэш только УДЛИНЯЕТ: короткий или равный текст не подменяет имеющийся;
 *  - RU-поле: d_ru, а если его нет — оригинал d (d_en в RU не подставляем);
 *  - EN-поле: d_en, а если его нет — оригинал d (d_ru в EN не подставляем);
 *  - порядок «снять сущности → экранировать при печати» сохраняется: esc()
 *    в eventSeoHtml выполняется позже, как и раньше.
 *
 * stats.changed (необязательный) — сколько карточек удлинено, для лога сборки.
 */
export function extendTexts(cards, cache, stats = null) {
  if (!Array.isArray(cards) || !cache) return cards;
  for (const ev of cards) {
    if (!ev || typeof ev.id !== 'string' || !ev.id) continue;
    const entry = cache[ev.id];
    if (!entry) continue;
    let changed = false;
    for (const [field, primary, secondary] of [
      ['description_ru', entry.d_ru, entry.d],
      ['description_en', entry.d_en, entry.d],
    ]) {
      const candidate = cacheText(primary) || cacheText(secondary);
      if (!candidate) continue;
      const current = typeof ev[field] === 'string' ? ev[field].trim() : '';
      if (current && candidate.length <= current.length) continue;
      ev[field] = candidate;
      changed = true;
    }
    if (changed && stats) stats.changed += 1;
  }
  return cards;
}


/**
 * Исторические URL из списка Google Search Console (scripts/data/gsc-404-urls.txt):
 * слаги менялись вместе с заголовками события, поэтому у части событий ссылка,
 * которую знает Google, отличается от текущей расчётной. Такие URL получают
 * страницу-алиас с canonical на канонический URL (редирект запрещён ТЗ).
 * Файла нет — алиасов нет (скрипт работает и без него).
 */
function loadGscEventUrls() {
  try {
    return readFileSync(join(ROOT, 'scripts/data/gsc-404-urls.txt'), 'utf8')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Прежние URL событий после смены ФОРМУЛЫ слага (scripts/data/legacy-slug-urls.txt):
 * до 07.10.2026 RU-хвост URL строился из оригинала — slugify(title), теперь из
 * перевода — title_ru (EN-хвост из title_en), поэтому у ~650 живых страниц
 * адрес изменился. Файл (его готовит scripts/legacy-slug-urls.mjs по базе)
 * перечисляет URL, которых в новой сборке больше нет: им выдаётся страница-алиас
 * с canonical на канонический URL — так же, как историческим URL из GSC. Иначе
 * Google получил бы 404 на 655 адресах из своей выдачи. Файла нет — алиасов нет.
 */
function loadLegacySlugUrls() {
  try {
    return readFileSync(join(ROOT, 'scripts/data/legacy-slug-urls.txt'), 'utf8')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Постоянный реестр страниц-алиасов (на проде — /data/alias-urls.json):
 * пути, по которым страница-алиас была написана в ПРОШЛОЙ сборке.
 *
 * Зачем отдельный источник. Алиасы в sitemap не попадают по замыслу, поэтому
 * их адреса не видны ни одному из источников выше: gsc-404-urls.txt и
 * legacy-slug-urls.txt — разовые выгрузки, которые сами не пополняются, а
 * sitemap прошлой сборки содержит только ЖИВЫЕ страницы — адрес алиаса из
 * прошлой сборки в нём уже не появится. Итог: алиас жил ровно одну сборку, а
 * публикация с keep_files:false затирала прежний файл → 404 на адрес, который
 * Google держит в индексе (потеря /en/bali/cinema/ 17.10.2026 при GSC «Submitted
 * and indexed»).
 *
 * Источники: scripts/data/alias-urls.json — «затравка», коммитится в
 * репозиторий (битый JSON в ней валит сборку: это сломанный файл в репозитории,
 * а не отсутствующий источник); env ALIAS_REGISTRY — файл с прода, скачанный
 * пайплайном (.github/workflows/rebuild-pages.yml). Недоступность/пустота/
 * битый JSON второго НЕ фатальны — в лог уходит причина.
 *
 * Формат файлов: JSON-массив путей БЕЗ домена и без ведущего слэша
 * (["en/bali/cinema", "en/event/<id>/<slug>"]). Здесь пути приводятся к виду
 * остальных источников (со слэшами); всё, что цикл алиасов не разобрал,
 * отбрасывается с записью в лог (путь, причина) — см. aliasReject ниже.
 */
const ALIAS_REGISTRY_MAX = 10000;

/**
 * Городской хаб для ИСТОРИЧЕСКОГО URL события, которого в этой сборке нет
 * вовсе (снятое/архивное задолго до окна). Цели для canonical нет, поэтому
 * раньше адрес оставался 404, хотя Google держит его в индексе и тратит на
 * него краулинг (1153: 9 из 60 GSC-URL — архивные вечера Savaya Bali).
 * Хаб вычисляется по слагу (геофокус проекта), alias → путь городской страницы.
 * Порядок важен: сначала длинные составные ключи (da-nang раньше dang), иначе
 * «da-nang» распознается как «dang»-хвост. Городки Кипра сводятся к «cyprus»:
 * отдельных страниц у них нет.
 */
const ORPHAN_HUB_KEYS = [
  ['nha-trang', 'nha-trang'], ['nhatrang', 'nha-trang'],
  ['da-nang', 'da-nang'], ['danang', 'da-nang'],
  ['koh-samui', 'bali'],
  ['ayia-napa', 'cyprus'], ['agia-napa', 'cyprus'], ['ayianapa', 'cyprus'],
  ['protaras', 'cyprus'], ['paralimni', 'cyprus'], ['famagusta', 'cyprus'],
  ['larnaca', 'larnaca'], ['limassol', 'limassol'], ['nicosia', 'nicosia'],
  ['paphos', 'paphos'], ['pafos', 'paphos'], ['cyprus', 'cyprus'],
  ['seminyak', 'bali'], ['canggu', 'bali'], ['changgu', 'bali'], ['ubud', 'bali'],
  ['nuanu', 'bali'],
  ['sanur', 'bali'], ['jimbaran', 'bali'], ['pecatu', 'bali'], ['uluwatu', 'bali'],
  ['kuta', 'bali'], ['denpasar', 'bali'], ['amed', 'bali'], ['lovina', 'bali'],
  ['bali', 'bali'],
];

/** Путь городского хаба по слагу исторического URL либо '' (не распознан). */
function orphanHubFromSlug(slug) {
  const s = `-${String(slug || '').toLowerCase()}-`;
  for (const [alias, hub] of ORPHAN_HUB_KEYS) {
    if (s.includes(`-${alias}-`)) return hub;
  }
  return '';
}

/** Путь из реестра в каноническом виде (без домена, query/hash и слэшей по
 *  краям) либо '' — если запись непригодна. */
function normalizeAliasPath(raw) {
  if (typeof raw !== 'string') return '';
  let p = raw.trim();
  if (!p) return '';
  p = p.replace(/^https?:\/\/[^/]+/i, '');
  p = p.split('#')[0].split('?')[0];
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  return p.includes('/') ? p : '';
}

/** Пути реестра: [{ path, raw }] — дедуп по пути, порядок файлов: затравка → прод. */
function loadAliasRegistry() {
  const sources = [
    { file: join(ROOT, 'scripts/data/alias-urls.json'), label: 'затравка', strict: true },
    { file: process.env.ALIAS_REGISTRY || '', label: 'прод-реестр (ALIAS_REGISTRY)', strict: false },
  ];
  const out = [];
  const seen = new Set();
  const parts = [];
  for (const src of sources) {
    const skip = (why) => {
      if (src.strict) {
        console.error(`seo-prerender: реестр алиасов: ${src.label} — ${why}`);
        process.exit(1);
      }
      console.log(`  реестр алиасов: ${src.label} недоступен (${why}) — источник пропущен`);
    };
    if (!src.file) {
      skip('путь не задан');
      continue;
    }
    let text;
    try {
      text = readFileSync(src.file, 'utf8');
    } catch (err) {
      skip(`файл не прочитать: ${err.code || err.message}`);
      continue;
    }
    if (!text.trim()) {
      skip('файл пустой');
      continue;
    }
    let arr;
    try {
      arr = JSON.parse(text);
    } catch (err) {
      skip(`битый JSON: ${err.message}`);
      continue;
    }
    if (!Array.isArray(arr)) {
      skip('ожидался JSON-массив путей');
      continue;
    }
    let added = 0;
    for (const raw of arr) {
      const p = normalizeAliasPath(raw);
      if (!p) {
        console.log(`  реестр алиасов: путь отброшен — ${String(raw)} (не путь: пустая запись или без «/»)`);
        continue;
      }
      if (seen.has(p)) continue;
      seen.add(p);
      out.push({ path: p, raw: String(raw) });
      added += 1;
    }
    parts.push(`${src.label} ${added}`);
  }
  if (out.length > ALIAS_REGISTRY_MAX) {
    console.log(
      `  реестр алиасов: путей ${out.length} > ${ALIAS_REGISTRY_MAX} — обрабатываю первые ${ALIAS_REGISTRY_MAX}`,
    );
    out.length = ALIAS_REGISTRY_MAX;
  }
  console.log(
    out.length
      ? `  реестр алиасов: путей ${out.length} (${parts.join(', ')})`
      : '  реестр алиасов: пусто — источник пропущен',
  );
  return out;
}

/**
 * URL из sitemap ПРЕДЫДУЩЕЙ опубликованной сборки: файл из env PREV_SITEMAP
 * (пайплайн скачивает прод-sitemap ДО сборки — см.
 * .github/workflows/rebuild-pages.yml). Возвращаем URL ДВУХ классов:
 *
 * 1) СОБЫТИЯ (/event/<id>/<slug>/, /en/event/<id>/<slug>/): хвост строится из
 *    перевода (RU — title_ru, EN — title_en), поэтому правка заголовка уже
 *    опубликованного события меняет адрес: прошлая сборка отдавала один URL, в
 *    новой сборке его нет — Google получает 404 на адрес из своей выдачи.
 * 2) ПОСАДОЧНЫЕ «город × категория» (RU /<city>/<cat>/, EN /en/<city>/<cat>/,
 *    city из CITY_PAGES/CITY_PAGES_EN, cat из id таблицы categories): живой
 *    счётчик ячейки может упасть ниже MIN_CATEGORY_EVENTS, и раньше файл просто
 *    не записывался (публикация keep_files:false затирает прежний) → 404 на уже
 *    проиндексированный URL. Такой URL получает страницу-алиас с canonical на
 *    живого «соседа» (RU-версия ячейки либо городская страница) — см. цикл
 *    алиасов ниже; в sitemap алиас не попадает.
 *
 * gsc-404-urls.txt и legacy-slug-urls.txt покрывают только вписанные в них
 * адреса (GSC — выгрузка, legacy — разовая смена формулы слага 07.10) и сами
 * не пополняются; sitemap прошлой сборки — единственный автоматический
 * источник прежних URL, он обновляется каждой сборкой.
 *
 * Города, статьи, блог-посты и профили организаторов отсеет регулярка цикла
 * алиасов. Алиас события получают только те прежние URL, для которых в НОВОЙ
 * сборке есть страница того же события под другим хвостом (иначе canonical
 * указывать некуда), и только при живой EN-версии — правило eventHasEn не
 * меняется.
 *
 * Файла нет / не читается / в нём нет нужных URL — источника нет, сборка идёт
 * как раньше, в лог уходит явная причина (недоступность prev-sitemap НЕ
 * фатальна).
 *
 * @param {string[]} cityPaths пути городских страниц (CITY_PAGES)
 * @param {string[]} categoryIds id категорий из таблицы categories
 */
function loadPrevSitemapUrls(cityPaths = [], categoryIds = []) {
  const file = process.env.PREV_SITEMAP;
  if (!file) {
    console.log('  prev-sitemap недоступен — алиасы по дифу пропущены (PREV_SITEMAP не задан)');
    return [];
  }
  let xml;
  try {
    xml = readFileSync(file, 'utf8');
  } catch {
    console.log(`  prev-sitemap недоступен — алиасы по дифу пропущены (файл не прочитать: ${file})`);
    return [];
  }
  const citySet = new Set(cityPaths);
  const catSet = new Set(categoryIds);
  const urls = [];
  let eventUrls = 0;
  let categoryUrls = 0;
  for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const u = m[1].trim();
    if (u.includes('/event/')) {
      urls.push(u);
      eventUrls += 1;
      continue;
    }
    const rel = u.startsWith(SITE_URL) ? u.slice(SITE_URL.length) : u;
    const mc = /^\/(en\/)?([a-z0-9-]+)\/([a-z0-9_-]+)\/$/.exec(rel);
    if (mc && citySet.has(mc[2]) && catSet.has(mc[3])) {
      urls.push(u);
      categoryUrls += 1;
    }
  }
  if (!urls.length) {
    console.log('  prev-sitemap недоступен — алиасы по дифу пропущены (URL событий и категорий в файле нет)');
    return [];
  }
  console.log(
    `  prev-sitemap прошлой сборки: URL событий ${eventUrls}, посадочных «город × категория» ${categoryUrls}`,
  );
  return urls;
}

/**
 * Снимки событий, которых УЖЕ НЕТ в базе, но чьи URL есть в списке GSC
 * (scripts/data/legacy-events.json): их страницы тоже должны отдавать 200.
 * Записи обрабатываются как прошедшие (в карту не попадают).
 */
function loadLegacyEvents() {
  try {
    const raw = readFileSync(join(ROOT, 'scripts/data/legacy-events.json'), 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** Плашка прошедшего события: «Событие прошло» — для прошедших по дате,
 *  «Событие снято с афиши» — для архивных с датой в будущем (такие архивируют
 *  вручную: дубли и снятые анонсы). */
function pastBadge(ev, lang) {
  const en = lang === 'en';
  return isPastEvent(ev)
    ? (en ? 'Event has ended' : 'Событие прошло')
    : (en ? 'Event removed from the lineup' : 'Событие снято с афиши');
}

// --- Санитария архива: тестовые записи и дубли-копии ---
//
// 1) Тестовые записи владельца («Тест колокольчика», «test») не публикуются:
//    явный список id (его видно в сборке) + строгие совпадения по названию —
//    регулярка якорная, иначе под неё попали бы реальные события с «тест» в
//    названии («тест-драйв», «contest»). Каждое исключение логируется.
const TEST_EVENT_IDS = new Set([
  '57cff55a-8a22-416b-8d27-de984560c056',
  '105efb07-6001-4b15-82a7-0e87bb8845f8',
  'a4d14e7b-f860-4908-ae90-c8d2f5b00a96',
  '3df8f2c9-b459-4177-84d6-7cff17a3df45',
  '4544fea5-ed2f-41a1-9b0d-590a5df39206',
  '6b0f487b-67bf-4bbe-bc93-51e26cf30239',
  '9391ae16-bfd9-4131-9748-cf46987e9852',
]);
const TEST_TITLE_RE = /^(test|тест|, test|тест колокольчика|тест колокольчика\.)$/;

/** Причина, по которой страница события не публикуется (тест) или null */
function testEventReason(ev) {
  if (TEST_EVENT_IDS.has(ev.id)) return 'тестовая запись (список id)';
  const t = normTitleKey(ev.title);
  if (TEST_TITLE_RE.test(t)) return `тестовая запись (название «${ev.title}»)`;
  return null;
}

/**
 * Ключ дубля-копии: название + дата начала + город (признак 1 из
 * scripts/dedupe-events.mjs — «title + start_date + city»). Копии одного
 * события различаются только id, поэтому у них один и тот же URL-путь смысла,
 * разные URL и одинаковые title/h1/canonical — прямой вред для SEO.
 */
function dupKey(ev, lang) {
  const name = lang === 'en' ? ev.title_en || ev.title : ev.title_ru || ev.title || ev.title_en;
  // Ключ нечувствителен к пунктуации и регистру: «Exhibit - A» == «Exhibit A»,
  // «Road Race & Fun Run» == «Road Race and Fun Run». Отображение названий не
  // меняется — меняется только признак «это копия одного события».
  return `${dedupeTitleKey(name)}|${(ev.start_date || '').slice(0, 10)}|${dedupeTitleKey(ev.city)}`;
}

/** Свежесть записи для выбора «главной» копии: updated_at, затем created_at */
function freshness(ev) {
  return `${ev.updated_at || ''}|${ev.created_at || ''}`;
}

/**
 * Оставляет среди дублей ОДНУ запись — с самым свежим updated_at (при
 * равенстве — created_at, затем id: выбор детерминированный). Разные названия
 * RU и EN связываются в одну группу (объединение множеств): иначе могло выйти
 * так, что русская страница одной копии ссылается по hreflang на английскую
 * страницу другой, которую мы не публикуем.
 *
 * Возвращает { dropped: Map(id → {keptId, key}), groups, freed } — dropped
 * содержит ВСЕ копии, кроме главной (страницы обеих языковых версий → 404 и
 * вне sitemap).
 */
function dedupeCopies(rows) {
  const parent = new Map();
  const find = (x) => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(x) !== r) {
      const next = parent.get(x);
      parent.set(x, r);
      x = next;
    }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const ev of rows) parent.set(ev.id, ev.id);

  const byKey = new Map(); // ключ → [id]
  for (const lang of ['ru', 'en']) {
    for (const ev of rows) {
      if (lang === 'en' && !eventHasEn(ev)) continue;
      const k = `${lang}|${dupKey(ev, lang)}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(ev.id);
    }
  }
  for (const ids of byKey.values()) {
    for (let i = 1; i < ids.length; i += 1) union(ids[0], ids[i]);
  }

  // Второй проход — «подзаголовок после разделителя». Одна и та же площадка,
  // то же известное время, а название одной карточки = название другой плюс
  // уточнение после «:» / « — »:
  //   «Exhibit - A» ↔ «Exhibit-A: Contemporary Dance Performance in Paphos».
  // Ключ с пунктуацией такие пары уже не разводит, но подзаголовок меняет весь
  // ключ. Условия жёсткие (день+город+время+место и вложение названий на
  // границе слова), поэтому это не «склейка по похожести».
  const titleOf = (ev, lang) =>
    lang === 'en' ? ev.title_en || ev.title : ev.title_ru || ev.title || ev.title_en;
  const byDayCity = new Map();
  for (const ev of rows) {
    if (!ev || typeof ev.id !== 'string') continue;
    const k = `${(ev.start_date || '').slice(0, 10)}|${dedupeTitleKey(ev.city)}`;
    if (!byDayCity.has(k)) byDayCity.set(k, []);
    byDayCity.get(k).push(ev);
  }
  const SUBTITLE_SEP = /[:：]|\s[–—-]\s/;
  // «Пустое» короткое название — это бренд площадки, а не событие: «Pangolin
  // Kids Club» при адресе «…, Pangolin Kids Club» не должен склеиваться с
  // абонементами и мастер-классами этой площадки. Если половина и больше слов
  // короткого названия есть в адресе — пара не сливается (кандидат уйдёт в
  // dry-run отчёт, решение за владельцем).
  const wordsOf = (s) => dedupeTitleKey(s).split(' ').filter((w) => w.length > 1);
  const isPlaceStub = (ev, name) => {
    const w = wordsOf(name);
    if (!w.length) return true;
    const aw = new Set(wordsOf(ev.address || ''));
    return w.filter((x) => aw.has(x)).length * 2 >= w.length;
  };
  let subtitleUnions = 0;
  for (const group of byDayCity.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        const ta = String(a.start_time || '').slice(0, 5);
        const tb = String(b.start_time || '').slice(0, 5);
        if (liveDupe.isUnknownTime(ta) || liveDupe.isUnknownTime(tb) || ta !== tb) continue;
        if (!liveDupe.samePlace(a, b)) continue;
        let hit = false;
        for (const lang of ['ru', 'en']) {
          const ka = dedupeTitleKey(titleOf(a, lang));
          const kb = dedupeTitleKey(titleOf(b, lang));
          if (!ka || !kb || ka === kb) continue;
          const [shortKey, longKey, shortEv, longEv] =
            ka.length < kb.length ? [ka, kb, a, b] : [kb, ka, b, a];
          if (!longKey.startsWith(`${shortKey} `)) continue;
          if (!SUBTITLE_SEP.test(`${titleOf(shortEv, lang)} ${titleOf(longEv, lang)}`)) continue;
          if (isPlaceStub(shortEv, titleOf(shortEv, lang))) continue;
          union(a.id, b.id);
          subtitleUnions += 1;
          hit = true;
          break;
        }
        if (hit) continue;
      }
    }
  }
  if (subtitleUnions) {
    console.log(`  дедуп: склеено пар «название + подзаголовок» при том же месте и времени: ${subtitleUnions}`);
  }

  const byRoot = new Map();
  for (const ev of rows) {
    const r = find(ev.id);
    if (!byRoot.has(r)) byRoot.set(r, []);
    byRoot.get(r).push(ev);
  }
  const dropped = new Map();
  let groups = 0;
  for (const [, list] of byRoot) {
    if (list.length < 2) continue;
    groups += 1;
    const sorted = [...list].sort((a, b) => {
      // Активное событие — всегда главное в группе: копия, заархивированная
      // дедупом, обновлена ПОЗЖЕ живого события, и «самое свежее updated_at»
      // без этой проверки снимало бы с публикации действующую карточку
      // (проверено 21.09.2026: так пропадали 192 активных события, 6 ячеек
      // категорий и страницы организаторов).
      // «Активная» карточка, у которой событие уже прошло, главной быть не
      // может: её страница всё равно не публикуется (pastOutsideArchiveWindow),
      // и группа оставалась без единой живой страницы — 109 id выпадали из
      // sitemap при сборке на аварийном снапшоте. Главной берём копию, которая
      // пойдёт в публикацию.
      const isLiveActive = (ev) => (ev.status ?? 'active') === 'active' && !pastOutsideArchiveWindow(ev);
      const actA = isLiveActive(a) ? 1 : 0;
      const actB = isLiveActive(b) ? 1 : 0;
      if (actA !== actB) return actB - actA;
      const fa = freshness(a);
      const fb = freshness(b);
      if (fa !== fb) return fb.localeCompare(fa);
      return String(a.id).localeCompare(String(b.id));
    });
    const keep = sorted[0];
    for (const ev of sorted.slice(1)) {
      dropped.set(ev.id, { keptId: keep.id, key: dupKey(ev, 'ru') });
    }
  }
  return { dropped, groups };
}

/**
 * Хронология архива: для каждой опубликованной архивной страницы — соседи по
 * дате в том же городе и языке. Это гарантия входящих внутренних ссылок:
 * до 21.09.2026 у 2626 из 2629 архивных страниц не было НИ ОДНОЙ входящей
 * ссылки, архив был достижим только через sitemap.
 */
function archiveChronoIndex(list, lang) {
  const en = lang === 'en';
  const buckets = new Map(); // путь города | 'other' → события
  for (const ev of list) {
    if (en && !eventHasEn(ev)) continue;
    const crumb = cityCrumb(ev.city);
    const key = crumb ? crumb.path : 'other';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(ev);
  }
  const byDate = (a, b) => {
    const da = eventLastDay(a) || '';
    const db = eventLastDay(b) || '';
    if (da !== db) return da.localeCompare(db);
    return String(a.id).localeCompare(String(b.id));
  };
  const index = new Map();
  const singles = [];
  for (const [key, arr] of buckets) {
    const sorted = [...arr].sort(byDate);
    const cityName =
      key === 'other' ? '' : en ? CITY_NAME_EN[key] || '' : CAT_CITY_CRUMB_RU[key] || '';
    for (let i = 0; i < sorted.length; i += 1) {
      index.set(sorted[i].id, {
        prev: i > 0 ? sorted[i - 1] : null,
        next: i < sorted.length - 1 ? sorted[i + 1] : null,
        cityName,
      });
    }
    // Город с единственным архивным событием: соседей в бакете нет — такое
    // событие (напр. удалённый снимок в Мандалае) оставалось без входящих
    // ссылок. Ему подставляем соседей по ближайшей дате среди ВСЕХ архивных
    // страниц языка — заголовок блока тогда без названия города.
    if (sorted.length === 1) singles.push(sorted[0]);
  }
  if (singles.length) {
    const global = [...list.filter((ev) => !en || eventHasEn(ev))].sort(byDate);
    for (const ev of singles) {
      const i = global.findIndex((x) => x.id === ev.id);
      const prev = i > 0 ? global[i - 1] : null;
      const next = i >= 0 && i < global.length - 1 ? global[i + 1] : null;
      index.set(ev.id, { prev, next, cityName: '', extra: [] });
      // ОБРАТНЫЕ ссылки: соседи по глобальной цепочке получают дополнительную
      // ссылку на одиночное событие — иначе у того не будет входящих ссылок
      // (проверка 21.09.2026: EN-страница снимка удалённого события в Мандалае
      // оставалась единственной архивной страницей без входящих ссылок).
      for (const nb of [prev, next]) {
        if (!nb) continue;
        const entry = index.get(nb.id);
        if (!entry) continue;
        if (!entry.extra) entry.extra = [];
        if (entry.extra.length < 2) entry.extra.push(ev);
      }
    }
  }
  return index;
}

/** Ссылка на страницу события своего языка (для блоков архива) */
function eventPageLink(ev, lang) {
  const en = lang === 'en';
  return {
    href: `${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`,
    name: en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '',
    date: eventLastDay(ev) || '',
  };
}

// --- Публичные профили организаторов: ОДНО условие на двух потребителей ---
// Условие публикации страницы /org/<id>/ обязано совпадать в двух местах:
// (1) сборка самой страницы профиля, (2) печать ссылки «Организатор» на
// страницах событий. Пока условия жили раздельно, ссылка вела в 404 — это была
// единственная битая внутренняя цель сайта (21.09.2026).
//
// Профиль публикуется, если display_name непустой И у владельца есть хотя бы
// одно ОПУБЛИКОВАННОЕ событие (активное или архивная страница) ИЛИ непустой bio.
// Владельцев с ролью не org и заблокированных get_org_profile не отдаёт вовсе
// (RPC возвращает пустую выборку), поэтому отдельной проверки роли нет.
const PUBLISHED_ORG_IDS = new Set();

/** id → display_name профиля (для строки «Организатор» на страницах событий:
 *  в таблице events поля org_display_name нет, имя берём из профиля). */
const ORG_DISPLAY_NAMES = new Map();

/** Есть ли у владельца страница профиля — единственный источник истины */
function orgProfilePublished(ownerId) {
  return typeof ownerId === 'string' && ownerId.length > 0 && PUBLISHED_ORG_IDS.has(ownerId);
}

/** Почему профиль не публикуется (для лога сборки); null — публикуется */
/**
 * Профили организаторов из снапшота (public/data/orgs.json, пишет
 * build-events-snapshot.mjs). Аварийный источник при недоступной БД: без него
 * в аварийной сборке страницы /org/<id>/ не писались и уходили в 404.
 */
function loadOrgsSnapshot() {
  const map = new Map();
  try {
    const raw = JSON.parse(readFileSync(join(ROOT, 'public/data/orgs.json'), 'utf8'));
    const list = Array.isArray(raw) ? raw : raw?.orgs;
    for (const o of Array.isArray(list) ? list : []) {
      const id = typeof o?.owner_id === 'string' ? o.owner_id : '';
      if (!id) continue;
      map.set(id, {
        id,
        display_name: o.display_name ?? null,
        bio: o.bio ?? null,
        avatar_url: o.avatar_url ?? null,
        contacts_public: o.contacts_public ?? false,
      });
    }
  } catch {
    /* снапшота нет — работаем как раньше */
  }
  return map;
}

function orgSkipReason(profile, hasEvents) {
  const name = typeof profile?.display_name === 'string' ? profile.display_name.trim() : '';
  const bio = typeof profile?.bio === 'string' ? profile.bio.trim() : '';
  if (!name) return 'нет display_name (профиль не заполнен, роль не org или владелец заблокирован)';
  if (!hasEvents && !bio) return 'нет ни событий, ни описания (пустышка)';
  return null;
}

/** Сколько событий организатора показываем на его странице */
const ORG_EVENTS_LIMIT = 20;

/** Есть ли у профиля ХОТЯ БЫ одно событие (активное или прошедшее): решает,
 *  индексируется ли страница /org/<id>/ и попадает ли она в sitemap.
 *  Профиль только с bio (0 событий) публикуется, но в индекс не идёт. */
function orgProfileHasEvents(items) {
  if (!items) return false;
  const active = Array.isArray(items.active) ? items.active.length : 0;
  const past = Array.isArray(items.past) ? items.past.length : 0;
  return active + past > 0;
}

/**
 * Блок «События организатора» на странице /org/<id>/ (RU) и /en/org/<id>/ (EN):
 * сначала БЛИЖАЙШИЕ активные события (по дате), а если их нет — ПРОШЕДШИЕ
 * (свежие сверху); показывать нечего — пустое состояние «Пока нет событий»
 * (у организации может быть заполнен профиль, но все её события архивные или
 * тестовые — тестовые записи вне публикации, см. санитарию архива).
 * Ссылки — на карточки своего языка (их генерирует пре-рендер: битых нет).
 */
function orgEventsBlockHtml(lang, activeItems, pastItems) {
  const en = lang === 'en';
  const upcoming = activeItems.slice(0, ORG_EVENTS_LIMIT);
  const pastMode = !upcoming.length && pastItems.length > 0;
  const list = upcoming.length ? upcoming : pastItems.slice(0, ORG_EVENTS_LIMIT);
  const title = pastMode
    ? en
      ? 'Past events by the organizer'
      : 'Прошедшие события организатора'
    : en
      ? 'Organizer events'
      : 'События организатора';
  const lines = [`  <h2>${esc(title)}</h2>`];
  if (!list.length) {
    lines.push(`  <p>${esc(en ? 'No events yet' : 'Пока нет событий')}</p>`);
    return lines.join('\n');
  }
  lines.push('  <ul>');
  for (const { ev, date } of list) {
    const l = eventPageLink(ev, lang);
    const when = date
      ? `<time datetime="${esc(date)}">${esc(en ? enDate(date) : ruDate(date))}</time> — `
      : '';
    lines.push(`    <li>${when}<a href="${esc(l.href)}">${esc(l.name)}</a></li>`);
  }
  lines.push('  </ul>');
  return lines.join('\n');
}

/** Города событий организатора — до 3 уникальных: «Все события: Бали, Нячанг».
 *  Ссылки своего языка (!en → /bali/, en → /en/bali/), город не распознан —
 *  пропускаем (городской страницы у него нет). Пусто — строки нет. */
function orgCitiesLineHtml(lang, items) {
  const en = lang === 'en';
  const seen = new Set();
  const links = [];
  for (const { ev } of [...items.active, ...items.past]) {
    const link = cityCrumbLink(ev.city, lang);
    if (!link || seen.has(link.path)) continue;
    seen.add(link.path);
    links.push(link);
    if (links.length === 3) break;
  }
  if (!links.length) return '';
  const anchors = links
    .map((l) => `<a href="${esc(l.href)}">${esc(l.name)}</a>`)
    .join(', ');
  return `  <p>${en ? 'All events:' : 'Все события:'} ${anchors}</p>`;
}

/** Города сайта для блока «Афиша городов» (страницы организатора без событий) */
const ORG_CITY_LINKS = ['bali', 'da-nang', 'nha-trang', 'cyprus'];

/**
 * Блок «Афиша городов» на странице организатора, у которого нет событий:
 * 4 городские страницы своего языка + вход для организатора на /for-organizers/.
 * Единственный источник внутренних ссылок у таких страниц (до правки они были
 * сиротами: 0 входящих, 0 исходящих).
 */
function orgCitiesBlockHtml(lang) {
  const en = lang === 'en';
  const anchors = ORG_CITY_LINKS.map((p) => {
    const name = en ? CITY_NAME_EN[p] : CAT_CITY_CRUMB_RU[p];
    return `<a href="${en ? `/en/${p}` : `/${p}`}/">${esc(name)}</a>`;
  }).join(', ');
  return [
    `  <h2>${esc(en ? 'City listings' : 'Афиша городов')}</h2>`,
    `  <p>${anchors}</p>`,
    `  <p><a href="${en ? '/en/for-organizers/' : '/for-organizers/'}">${esc(
      en ? 'List your event on MyPins' : 'Разместить событие на MyPins',
    )}</a></p>`,
  ].join('\n');
}

/** Данные блока хронологии для конкретного события (null — соседей нет) */
function chronoForEvent(index, ev, lang) {
  const c = index.get(ev.id);
  if (!c) return null;
  return {
    prev: c.prev ? eventPageLink(c.prev, lang) : null,
    next: c.next ? eventPageLink(c.next, lang) : null,
    cityName: c.cityName,
    extra: (c.extra ?? []).map((x) => eventPageLink(x, lang)),
  };
}

/** Блок «Прошедшие события: <город>» на городской странице: свежие архивные
 *  страницы города — вход в архив для посетителя и краулера. Пусто — блока нет. */
function cityArchiveBlockHtml(path, lang, items) {
  if (!items || !items.length) return '';
  const en = lang === 'en';
  const cityName = en ? CITY_NAME_EN[path] || path : CAT_CITY_CRUMB_RU[path] || path;
  const rows = items.map((ev) => {
    const l = eventPageLink(ev, lang);
    return `    <li><a href="${esc(l.href)}">${esc(l.name)}</a>${
      l.date
        ? ` <time datetime="${esc(l.date)}">${esc(en ? enDate(l.date) : ruDate(l.date))}</time>`
        : ''
    }</li>`;
  });
  return [
    `<div id="seo-city-archive">`,
    `  <h2>${esc(en ? `Past events: ${cityName}` : `Прошедшие события: ${cityName}`)}</h2>`,
    '  <ul>',
    ...rows,
    '  </ul>',
    '</div>',
  ].join('\n');
}


/** Группы «город × категория» по всему активному набору: Map(cellKey → события).
 * Те же требования к событию, что у посадочных категорий: распознанный город
 * (cityCrumb), заполненная категория и непустое название. */
function buildSimilarGroups(events) {
  const groups = new Map();
  for (const ev of events) {
    if (!ev || typeof ev.id !== 'string') continue;
    if (typeof ev.title !== 'string' || !ev.title) continue;
    const crumb = cityCrumb(ev.city);
    if (!crumb || typeof ev.category_id !== 'string' || !ev.category_id) continue;
    const k = cellKey(crumb.path, ev.category_id);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(ev);
  }
  return groups;
}

/**
 * Похожие события для страницы события: другие активные события того же
 * города И той же категории, кроме самого события и дат его серии (sibs —
 * они уже показаны в блоке «Другие даты серии»). Кандидаты сортируются по
 * близости даты вхождения к дате страницы (при равной разнице — более ранняя
 * дата первой), берётся не больше MAX_SIMILAR, а вывод идёт по возрастанию
 * даты (см. similarEventsHtml). Меньше MIN_SIMILAR кандидатов — пусто.
 * lang='en' — только события с EN-страницей (иначе ссылка вела бы в 404 на
 * /en/event/…). Логика зеркальна src/lib/similar.ts — менять синхронно.
 */
function similarItems(ev, lang, groups, sibs, archiveGroups = null) {
  const crumb = cityCrumb(ev.city);
  if (!crumb || typeof ev.category_id !== 'string' || !ev.category_id) return [];
  const en = lang === 'en';
  const skip = new Set((sibs ?? []).map((s) => s.id));
  const own = occurrence(ev);
  const cell = cellKey(crumb.path, ev.category_id);
  const byProximity = (a, b) => {
    const da = Math.abs(dayGap(a.occ, own));
    const db = Math.abs(dayGap(b.occ, own));
    if (da !== db) return da - db;
    return a.occ.localeCompare(b.occ);
  };
  const pick = (list) =>
    (list ?? [])
      .filter(
        (o) =>
          o &&
          o.id !== ev.id &&
          !skip.has(o.id) &&
          (!en || eventHasEn(o)),
      )
      .map((o) => ({ ev: o, occ: occurrence(o) }))
      .sort(byProximity)
      .map((x) => x.ev);
  // Активные соседи — приоритет; архивные (archiveGroups) — только ДОБОР, когда
  // активных не хватает до гейта: иначе архивные страницы остаются без единой
  // входящей ссылки (архив достижим лишь через sitemap). Лимит MAX_SIMILAR
  // общий — активные всегда попадают в него первыми.
  const active = pick(groups.get(cell));
  const archived = archiveGroups ? pick(archiveGroups.get(cell)) : [];
  const combined = [...active, ...archived].slice(0, MAX_SIMILAR);
  if (combined.length < MIN_SIMILAR) return [];
  return combined.sort((a, b) => occurrence(a).localeCompare(occurrence(b)));
}

/**
 * Блок «Похожие события»/«Similar events» — h2 + <ul><li><a><time> (разметка
 * как у блока «Другие даты серии»): название события-цели и дата его
 * ближайшего вхождения. Ссылки относительные своего языка (/event/… и
 * /en/event/…) — все ведут на существующие страницы (гейт MIN_SIMILAR + фильтр
 * EN-версии в similarItems). Пусто — блока нет.
 */
function similarEventsHtml(items, lang = 'ru') {
  const en = lang === 'en';
  if (!items || !items.length) return '';
  const rows = items.map((s) => {
    const date = occurrence(s);
    const slug = eventSlug(s, en ? 'en' : 'ru');
    const href = en ? `/en/event/${s.id}/${slug}/` : `/event/${s.id}/${slug}/`;
    const name = en
      ? s.title_en || s.title || ''
      : s.title_ru || s.title || s.title_en || '';
    const text = en ? enDate(date) : ruDate(date);
    return `    <li><a href="${esc(href)}">${esc(name)} <time datetime="${esc(date)}">${esc(text)}</time></a></li>`;
  });
  return [
    `  <h2>${en ? 'Similar events' : 'Похожие события'}</h2>`,
    '  <ul>',
    ...rows,
    '  </ul>',
  ].join('\n');
}

/** Есть ли EN-версия страницы ячейки: EN-событий (title_en непуст ИЛИ
 *  source_lang='en') в ячейке >= MIN_CATEGORY_EVENTS. ОДНО условие на все
 *  потребители (запись EN-страницы, ссылки с городской страницы и со страницы
 *  события): иначе ссылка вела бы на несуществующий URL. Для восстановленных
 *  ячеек EN-страница не создаётся при недоборе EN-событий (RESTORED_CELLS —
 *  RU-URL из GSC). */
function cellHasEnPage(cell) {
  return (
    cell.items.filter(({ ev }) => eventHasEn(ev)).length >=
    MIN_CATEGORY_EVENTS
  );
}

/** Блок перелинковки на городской странице: «Категории в городе» — ссылки на
 * посадочные категорий, прошедшие гейт (только существующие страницы, все
 * отдают 200). На EN-странице города — только ячейки с EN-версией страницы.
 * Пусто → блока нет. */
function cityCategoriesHtml(path, lang, cells) {
  const en = lang === 'en';
  const list = [...cells.values()].filter(
    (c) => c.path === path && (!en || cellHasEnPage(c)),
  );
  if (!list.length) return { text: '', html: null };
  const title = categoriesBlockTitle(path, lang);
  const links = list
    .map((c) => {
      const label = `${typeof c.cat.emoji === 'string' ? c.cat.emoji : ''} ${
        en ? c.cat.name_en : c.cat.name_ru
      }`.trim();
      return `<a href="${esc(`${en ? '/en' : ''}/${path}/${c.cat.id}/`)}">${esc(label)}</a>`;
    })
    .join(' · ');
  // «Категории по месяцам»: ссылки на посадочные «город × категория × месяц»
  // (батч 1) — только опубликованные и только своего языка. Даёт новым
  // страницам третью входящую ссылку (месячная, категорийная, хаб).
  const cmLinks = [];
  for (const [cmKey, cmFlags] of CATMONTH_READY) {
    const [cmCity, cmCatId, cmMonth] = cmKey.split('|');
    if (cmCity !== path) continue;
    if (en ? !cmFlags.en : !cmFlags.ru) continue;
    const cmCell = cells.get(cellKey(path, cmCatId));
    if (!cmCell || (en && !cellHasEnPage(cmCell))) continue;
    const label = `${typeof cmCell.cat.emoji === 'string' ? cmCell.cat.emoji : ''} ${
      en ? cmCell.cat.name_en : cmCell.cat.name_ru
    } — ${monthLabel(cmMonth, lang, 'plain')}`.trim();
    cmLinks.push({
      href: `${en ? '/en' : ''}/${path}/${cmCatId}/${cmMonth}/`,
      label,
    });
  }
  const cmTitle = en ? 'Categories by month' : 'Категории по месяцам';
  const cmHtml = cmLinks.length
    ? `  <section class="seo-category-links">\n  <h2>${esc(cmTitle)}</h2>\n  <p>${cmLinks
        .map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`)
        .join(' · ')}</p>\n  </section>`
    : '';
  return {
    text: `${title}:`,
    // <section class="seo-category-links"> — якорь для content-visibility на
    // интро-экране (мелкий блок, но правило общее с .seo-more).
    html: `  <section class="seo-category-links">\n  <h2>${esc(title)}</h2>\n  <p>${links}</p>\n  </section>${cmHtml ? `\n${cmHtml}` : ''}`,
  };
}

/**
 * Видимая хлебная крошка страницы события: <nav> с ТОЙ ЖЕ иерархией, что
 * BreadcrumbList в JSON-LD этой же страницы — «Главная/Home» > город (только
 * если cityCrumb его распознал) > название события (текст, не ссылка);
 * разделитель «›». Ссылки относительные (/ , /en/ , /<path>/ , /en/<path>/) —
 * как у блока «Другие даты серии». Дополнительно (город распознан) — строка
 * «Ещё события в <город>: <a>афиша</a>» со ссылкой на афишу города.
 * Город не распознан → крошка из 2 звеньев, ссылка только на главную своего
 * языка; ссылок на несуществующие городские страницы не бывает.
 */
function eventBreadcrumbHtml(ev, lang = 'ru', name = '', catLink = null) {
  const txt = lang === 'en' ? CRUMB_TEXT.en : CRUMB_TEXT.ru;
  const home = { name: txt.home, href: lang === 'en' ? '/en/' : '/' };
  const city = cityCrumbLink(ev.city, lang);
  const chain = [home, ...(city?.parent ? [city.parent] : []), ...(city ? [city] : [])];
  const links = chain
    .map((i) => `<a href="${esc(i.href)}">${esc(i.name)}</a>`)
    .join(' <span aria-hidden="true">›</span> ');
  const title = String(name ?? '').trim();
  const lines = [
    `  <nav aria-label="${esc(txt.aria)}">`,
    `    <p>${links}${title ? ` <span aria-hidden="true">›</span> <span>${esc(title)}</span>` : ''}</p>`,
  ];
  if (city) {
    // Город в строке «Ещё события …»: RU — предложный падеж из
    // CITY_NAME_RU_LOCATIVE («в Нячанге», «на Бали»), EN — как раньше
    // (предлог в CRUMB_TEXT.en, имя города из CITY_NAME_EN).
    const cityMore = lang === 'en' ? city.name : CITY_NAME_RU_LOCATIVE[city.path] || city.name;
    // Ссылка на посадочную категории ЭТОГО события (/bali/party/ или
    // /en/bali/party/) — только если страница пары существует (тот же гейт
    // MIN_CATEGORY_EVENTS); иначе ссылку не выводим (битых быть не должно)
    const more = catLink
      ? `${esc(txt.more)} ${esc(cityMore)}: <a href="${esc(city.href)}">${esc(txt.poster)}</a> · <a href="${esc(catLink.href)}">${esc(catLink.label)}</a>`
      : `${esc(txt.more)} ${esc(cityMore)}: <a href="${esc(city.href)}">${esc(txt.poster)}</a>`;
    lines.push(`    <p>${more}</p>`);
  }
  lines.push('  </nav>');
  return lines.join('\n');
}

// --- Фактовое описание события (meta description + видимый абзац) ---
// Правило: локализованный текст события после trim короче FACTS_MIN_TEXT
// знаков (или пуст) → описание собирается ТОЛЬКО из фактов записи (название,
// категория, город, дата/время, площадка, цена) + закрывающая фраза сайта.
// Ничего не выдумываем и ничего не переводим машинно: все значения — поля
// записи и существующие локализаторы (cityLabel/placeLabel/ruDate/enDate/
// localizedDateTime). Длина 120–160 знаков: короче — добираем шаблонной
// фразой сайта, длиннее — snippet(..., 160). Одна и та же строка идёт в meta
// description, og:description, видимый абзац статики (p.event-facts) и абзац
// карточки SPA (src/lib/seo.ts: eventFactsText — ЗЕРКАЛО, менять оба файла).
const FACTS_MIN_TEXT = 40;
const FACTS_MIN_LEN = 120;
const FACTS_MAX_LEN = 160;
// Итоговое описание короче — тоже повод взять фактовое: 67–69 знаков в выдаче
// выглядят обрезком (приёмка: ни одной страницы события с description < 70).
const FACTS_MIN_DESC = 70;

const FACTS_TEXT = {
  ru: {
    place: 'Место',
    price: 'Вход',
    donation: 'Донат',
    free: 'Бесплатно',
    close: [
      'Подробности и афиша — на MyPins.',
      'Смотрите на карте событий MyPins.',
      'Дата и место — на MyPins.',
    ],
    padLong:
      'Другие события города — даты, места и цены в афише: фильтры по категориям и датам.',
    padShort: 'Афиша города — с датами, местами и ценами.',
  },
  en: {
    place: 'Venue',
    price: 'Entry',
    donation: 'Donation',
    free: 'Free',
    close: [
      'Details and listings on MyPins.',
      'See it on the MyPins events map.',
      'Date and venue are on MyPins.',
    ],
    padLong:
      'More events in the city with dates, venues and prices: filter by category and date.',
    padShort: 'More events in the city with dates, venues and prices.',
  },
};

/** Детерминированный выбор варианта закрывающей фразы по id события: шаблон
 * не должен быть одинаковым у всех страниц. Хеш тот же в SPA (seo.ts). */
function factsVariant(id, count) {
  const s = String(id ?? '');
  let h = 7;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 100003;
  return count > 0 ? h % count : 0;
}

/** Склейка фактовых частей: разделитель-точка добавляется, только если
 *  предыдущая часть не кончается знаком конца предложения (иначе в названии
 *  вида «…цивилизаций?» получалось «?. »). */
function factsJoin(parts) {
  let out = '';
  for (const raw of parts) {
    const p = String(raw ?? '').trim();
    if (!p) continue;
    if (!out) {
      out = p;
      continue;
    }
    out += `${/[.!?…]$/.test(out) ? '' : '.'} ${p}`;
  }
  return out;
}

// Самый маленький бюджет шапки: ниже него название всё равно режем, иначе
// дата/место/цена не попадут в описание (название занимало все 160 знаков).
const FACTS_MIN_HEADER = 40;
// Сколько максимум отдаём шапке (категория + город + название): остальное —
// фактам. Длинные названия режутся до этого бюджета, дата/место/цена целы.
const FACTS_NAME_MAX = 90;
// Страна-хвост площадки: EN-адрес приходит как «Limassol, Cyprus», а город в
// шапке — «Limassol»; без снятия хвоста город дублировался в «Venue».
const FACTS_COUNTRY_TAIL =
  /\s*[,\s]\s*(кипр|кипра|кипре|cyprus|греция|greece|турция|turkey|вьетнам|vietnam|таиланд|thailand|индонезия|indonesia|россия|russia)\s*$/i;

/** Ключ площадки для сравнения «адрес == город»: снимаем страну-хвост
 *  («, Кипр» / «, Cyprus»), предлог и хвостовую пунктуацию. */
function factsPlaceKey(s) {
  return String(s ?? '')
    .toLowerCase()
    .trim()
    .replace(FACTS_COUNTRY_TAIL, '')
    .replace(/^(в|на|in|the)\s+/i, '')
    .replace(/[\s,.;:!?—–-]+$/g, '')
    .trim();
}

/**
 * Фактовое описание события одной строкой (см. FACTS_TEXT выше).
 * opts.category — локализованное имя категории (categories.name_ru/name_en)
 * из уже загруженного списка; нет — часть «категория» опускается.
 * Порядок: «категория в городе: название» → дата/время → «Место: адрес» →
 * «Вход: цена» → закрывающая фраза. Адрес, совпадающий с городом, не
 * дублируется (город уже в первой части).
 */
function eventFactsText(ev, lang, opts = {}) {
  const en = lang === 'en';
  const t = en ? FACTS_TEXT.en : FACTS_TEXT.ru;
  const name = cleanText(
    en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '',
  );
  const cat = cleanText(opts.category || '');
  const cityRaw = typeof ev.city === 'string' ? ev.city.trim() : '';
  const cityRu = en ? '' : cityLocativeRu(cityRaw);
  const cityEn = en ? cityEnLabel(cityRaw) || '' : '';
  const cityPart = en ? cityEn : cityRu;

  const parts = [];
  // 2. дата и время (ближайшее вхождение — как в title/JSON-LD страницы)
  const sd = nextOccurrenceDate(ev, TODAY_ISO);
  const time = typeof ev.start_time === 'string' ? ev.start_time.trim() : '';
  const dateText = sd
    ? time
      ? localizedDateTime(sd, time, lang)
      : en
        ? enDate(sd)
        : ruDate(sd)
    : '';
  // 3. площадка: адрес; пусто — город; совпадает с городом — не дублируем
  const address = typeof ev.address === 'string' ? ev.address.trim() : '';
  const place = cleanText(
    en ? (address ? placeLabel(address, ev, 'en') : cityEn) : address || cityRaw,
  );
  // Адрес, который и есть город, не дублируем. RU сравнивал адрес с сырым
  // ev.city (совпадает), а EN получает «Limassol, Cyprus» против «Limassol» —
  // сравнение не ловилось, и город повторялся в «Venue» (23 события/27 стр.).
  // Сравниваем ключи без страны-хвоста; RU-ветка — прежняя, без изменений.
  const placeIsCity = en
    ? !place || factsPlaceKey(place) === factsPlaceKey(cityPart)
    : place.toLowerCase() === cityRaw.toLowerCase();
  // 4. цена — та же семантика, что в eventSeoHtml; валюту не выдумываем
  const price = ev.price != null ? Number(ev.price) : null;
  const currency = typeof ev.currency === 'string' && ev.currency ? ev.currency.toUpperCase() : '';
  let priceVal = '';
  if (price != null && price > 0) priceVal = `${price} ${currency}`.trim();
  else if (Boolean(ev.donation)) priceVal = t.donation;
  else if (price === 0) priceVal = t.free;
  // Хвост описания: дата, место, цена. Дата и цена не режутся никогда —
  // бюджет шапки считается от них, а не наоборот.
  let placePart = place && !placeIsCity ? `${t.place}: ${place}` : '';
  const pricePart = priceVal ? `${t.price}: ${priceVal}` : '';
  let tailParts = [dateText, placePart, pricePart].filter(Boolean);
  let tailBody = factsJoin(tailParts);
  // Сам хвост не влезает (длинный адрес) — сжимаем адрес, сохраняя дату/цену.
  if (tailBody.length > FACTS_MAX_LEN - FACTS_MIN_HEADER - 3 && placePart) {
    placePart = `${t.place}: ${snippet(place, 55)}`;
    tailParts = [dateText, placePart, pricePart].filter(Boolean);
    tailBody = factsJoin(tailParts);
  }
  // 1. категория + город + название. Если название уже содержит город
  // («Би-2 в Лимасоле»), город в шапку не повторяем — он есть в названии.
  const cityBare = cityPart.replace(/^(в|на)\s+/i, '').toLowerCase();
  const nameHasCity = Boolean(cityBare) && name.toLowerCase().includes(cityBare);
  let header = '';
  if (name) {
    if (cat && cityPart && !nameHasCity) {
      header = `${cat} ${en ? `in ${cityPart}` : cityPart}: ${name}`;
    } else if (cat) header = `${cat}: ${name}`;
    else if (cityPart && !nameHasCity) header = `${name} — ${cityPart}`;
    else header = name;
  }
  // Длинное название не должно вытеснять факты из 160 знаков (было:
  // «…211 Т.П. ЭЛ.ДИ.К., суббота…» — 6 страниц без даты и места). Режем
  // только название, до FACTS_NAME_MAX знаков; префикс «категория в городе:»
  // сохраняется. Закрывающая фраза при длинном названии просто не добавляется
  // (её выбирает closeFor ниже по остатку места).
  const headerRoom = FACTS_MAX_LEN - tailBody.length - (tailBody ? 2 : 0);
  const headerBudget = Math.min(headerRoom, FACTS_NAME_MAX);
  if (header && header.length > headerBudget) {
    const keep = Math.max(FACTS_MIN_HEADER, headerBudget - 1);
    if (header.length > keep) header = snippet(header, keep);
  }
  if (header) parts.push(header);
  for (const p of tailParts) parts.push(p);

  const body = factsJoin(parts);
  const sep = body && !/[.!?…]$/.test(body) ? '.' : '';
  const base = body ? `${body}${sep}` : '';
  // Закрывающая фраза подбирается по остатку места: обрыв вида
  // «See it on the MyPins…» в выдаче выглядит хуже, чем короткая фраза.
  const closeFor = (room) => {
    const fits = t.close.filter((c) => room >= c.length + 1);
    return fits.length ? fits[factsVariant(ev.id, fits.length)] : '';
  };
  // Кандидаты по убыванию качества: с закрывающей фразой, с добором, без них.
  const variants = [];
  const firstClose = closeFor(FACTS_MAX_LEN - base.length);
  if (firstClose) variants.push(`${base} ${firstClose}`);
  for (const p of [t.padShort, t.padLong]) {
    const head = `${base} ${p}`;
    const c = closeFor(FACTS_MAX_LEN - head.length);
    if (c) variants.push(`${head} ${c}`);
    variants.push(head);
  }
  variants.push(base);
  let text = variants.find((v) => v.length >= FACTS_MIN_LEN && v.length <= FACTS_MAX_LEN);
  if (!text) {
    const fitting = variants.filter((v) => v.length <= FACTS_MAX_LEN);
    text = fitting.length ? fitting.reduce((a, b) => (b.length > a.length ? b : a)) : base;
  }
  // Верхняя граница: snippet(cut, 159) + «…» = не больше 160 знаков
  return text.length > FACTS_MAX_LEN ? snippet(text, FACTS_MAX_LEN - 1) : text;
}

/**
 * Текст-заглушка «из одних фактов»: «Venue: X. Address: Y. Start: 15:00» /
 * «Место проведения: X. Адрес: Y. Начало: 15:00» (плюс Organizer). Такой
 * текст приходит из кэша/дампа вместо описания события и, если его печатать,
 * meta description страницы состоит только из адреса и времени. Считаем его
 * отсутствием описания — дальше сработает фактовое описание (eventFactsText).
 */
import { isFactsPlaceholder } from './facts-placeholder.mjs';

/** Описание RU-страницы события: текст короче FACTS_MIN_TEXT → фактовое
 * описание (eventFactsText), иначе — прежняя формула «город, дата. текст».
 * Возвращает и фактовый текст для видимого абзаца (пусто — fallback не нужен). */
function eventDescriptionRu(ev, text, category) {
  const city = typeof ev.city === 'string' ? ev.city.trim() : '';
  const prefix = [city, ruDate(ev.start_date)].filter(Boolean).join(', ');
  const own = isFactsPlaceholder(text) ? '' : text;
  const plain = snippet(prefix ? `${prefix}. ${own}` : own, 160);
  if (cleanText(own).length < FACTS_MIN_TEXT || plain.length < FACTS_MIN_DESC) {
    const facts = eventFactsText(ev, 'ru', { category });
    return { description: snippet(facts, FACTS_MAX_LEN), facts };
  }
  return { description: plain, facts: '' };
}

/** EN-версия eventDescriptionRu (Кипр — город и страна в префиксе,
 * см. enCityPrefixParts). Возвращает описание и фактовый текст. */
function eventDescriptionEn(ev, text, category) {
  const prefixEn = [...enCityPrefixParts(ev.city), enDate(ev.start_date)]
    .filter(Boolean)
    .join(', ');
  const own = isFactsPlaceholder(text) ? '' : text;
  const plain = snippet(prefixEn ? `${prefixEn}. ${own}` : own, 160);
  if (cleanText(own).length < FACTS_MIN_TEXT || plain.length < FACTS_MIN_DESC) {
    const facts = eventFactsText(ev, 'en', { category });
    return { description: snippet(facts, FACTS_MAX_LEN), facts };
  }
  return { description: plain, facts: '' };
}

/**
 * Статический SEO-блок события для вставки в <body> рядом с #root: ровно
 * один h1 = название события (локализованное для RU — title_ru, иначе title,
 * иначе title_en; для EN — title_en, иначе title — как localizedText в
 * src/lib/translate.ts) и под ним — дата/время, место, цена, описание и
 * строка «Организатор:»/«Organizer:» со ссылкой на профиль (по заполненности
 * полей; без фото). Дата — ближайшее БУДУЩЕЕ вхождение повторяющегося
 * события, как в eventJsonLd (nextOccurrenceDate). Блок виден краулеру без
 * JS; при живом React SPA удаляет его (main.tsx) и рисует карточку события
 * сама — на странице остаётся ровно один h1.
 * lang='en' (для /en/event/...): EN-имя/описание, EN-даты (12-часовое время),
 * «Free»/«Donation», «Organizer:», ссылка на RU-профиль /org/<id>/.
 * sibs — соседи серии (другие даты того же события, см. buildSeries): в конце
 * блока добавляется список «Другие даты серии»/«Other dates in this series»
 * со ссылками на их страницы.
 * similar — похожие события (тот же город + та же категория, см. similarItems):
 * после серии добавляется блок «Похожие события»/«Similar events» со ссылками
 * на них; пусто — блока нет.
 */
function eventSeoHtml(ev, url, lang = 'ru', sibs = [], catLink = null, similar = [], past = false, chrono = null, facts = '', photo = '') {
  const en = lang === 'en';
  const name = en
    ? ev.title_en || ev.title || ''
    : ev.title_ru || ev.title || ev.title_en || '';
  const sd = nextOccurrenceDate(ev, TODAY_ISO);
  const time = typeof ev.start_time === 'string' ? ev.start_time.trim() : '';
  // Город для видимого блока места: RU — как в данных, EN — английское имя
  // (Нячанг→Nha Trang, Дананг→Da Nang, Бали/районы→Bali), см. cityLabel.
  const cityL = cityLabel(ev.city, lang);
  const address = typeof ev.address === 'string' ? ev.address.trim() : '';
  const price = ev.price != null ? Number(ev.price) : null;
  const currency = typeof ev.currency === 'string' && ev.currency ? ev.currency.toUpperCase() : '';
  const donation = Boolean(ev.donation);
  const text = en
    ? ev.description_en || ev.description || ev.description_ru || ''
    : ev.description_ru || ev.description || ev.description_en || '';
  const orgName =
    typeof ev.org_display_name === 'string' ? ev.org_display_name.trim() : '';
  const ownerId = typeof ev.owner_id === 'string' ? ev.owner_id.trim() : '';

  const lines = ['<div id="seo-event-block">'];
  if (name) lines.push(`  <h1>${esc(name)}</h1>`);
  // Плашка прошедшего события (страницы архивных событий; в SPA та же плашка —
  // EventCard pastMode). Текст: «Событие прошло» либо «Событие снято с афиши»
  // для архивных с датой в будущем; дата — последний день события.
  if (past) {
    const last = eventLastDay(ev);
    const badge = pastBadge(ev, lang);
    lines.push(
      `  <p class="event-past"><strong>${esc(badge)}</strong>${
        last ? ` — <time datetime="${esc(last)}">${esc(en ? enDate(last) : ruDate(last))}</time>` : ''
      }</p>`,
    );
  }
  // Видимое фото события: og:image отдавал картинку только соцсетям, на самой
  // странице тегов <img> не было (замер 1147). photo — уже проверенный живой
  // URL из eventImage(); логотип-фолбэк и небезопасные URL отсекает
  // eventPhotoHtml (scripts/event-photo.mjs), alt = название события.
  const photoHtml = eventPhotoHtml(name, photo, LOGO_URL);
  if (photoHtml) lines.push(photoHtml);
  if (sd) {
    const dateText = time ? localizedDateTime(sd, time, lang) : (en ? enDate(sd) : ruDate(sd));
    const datetime = time ? `${sd}T${time}` : sd;
    lines.push(`  <p><time datetime="${esc(datetime)}">${esc(dateText)}</time></p>`);
  }
  // Место: адрес и город, если заполнены (страна в событиях — код, не
  // название). Логика адреса — placeLabel: RU-страницы как раньше; EN —
  // RU-названия стран внутри адреса → EN, EN-город не дублируется
  // («…, Indonesia, Bali» → «…, Indonesia»), при остаточной кириллице и
  // распознанном городе выводится только EN-имя города. Тот же результат идёт
  // в JSON-LD (eventJsonLd: location.name / streetAddress).
  let place = address ? placeLabel(address, ev, lang) : '';
  if (!place) {
    place = cityL;
  }
  if (place) lines.push(`  <address>${esc(place)}</address>`);
  // Цена: платная — «{price} {currency}»; price 0 (или не указана) + donation —
  // «Донат»/«Donation»; 0 — «Бесплатно»/«Free»; не указана (null) — строку не
  // выводим (в SPA «Цену уточняйте у организатора» — см. card.priceUnknown)
  let priceText = '';
  if (price != null && price > 0) {
    priceText = `${price} ${currency}`;
  } else if (donation) {
    priceText = en ? 'Donation' : 'Донат';
  } else if (price === 0) {
    priceText = en ? 'Free' : 'Бесплатно';
  }
  if (priceText) lines.push(`  <p>${esc(priceText)}</p>`);
  if (text) lines.push(`  <p>${esc(text)}</p>`);
  if (ownerId && orgProfilePublished(ownerId)) {
    // Ссылка «событие → организатор» — только на собранную страницу профиля
    // (orgProfilePublished = то же условие, что у публикации /org/<id>/; набор
    // считается ДО страниц событий). Профиль не опубликован — строку не
    // печатаем совсем, ссылок на 404 нет. Имя: org_display_name события, иначе
    // display_name профиля (в таблице events поля org_display_name нет).
    const resolved = orgName || ORG_DISPLAY_NAMES.get(ownerId) || '';
    if (resolved) {
      const label = en ? 'Organizer:' : 'Организатор:';
      const href = `${en ? '/en' : ''}/org/${encodeURIComponent(ownerId)}/`;
      lines.push(`  <p>${label} <a href="${esc(href)}">${esc(resolved)}</a></p>`);
    }
  }
  // Видимая хлебная крошка (Главная > город > событие) — та же иерархия, что
  // BreadcrumbList в JSON-LD этой страницы; вставляется перед блоком серии.
  lines.push(eventBreadcrumbHtml(ev, lang, name, catLink));
  // Фактовое описание — тот же абзац, что в meta description, только когда
  // своего текста у события нет (fallback, см. eventFactsText). У событий с
  // нормальным описанием блок не меняется.
  if (facts) lines.push(`  <p class="event-facts">${esc(facts)}</p>`);
  // Путь к источнику/билетам: у живой карточки в SPA кнопка есть (EventCard →
  // events.website), а в статике ссылки не было вовсе — посетитель и поисковик
  // не видели, откуда событие. Блок появляется только при непустом и
  // безопасном адресе (см. scripts/source-link.mjs).
  const srcLink = sourceLinkHtml(ev, lang);
  if (srcLink) lines.push(srcLink);
  const series = seriesDatesHtml(sibs, lang);
  if (series) lines.push(series);
  // Похожие события (тот же город + та же категория) — после блока серии
  const similarHtml = similarEventsHtml(similar, lang);
  if (similarHtml) lines.push(similarHtml);
  // Хронология архива: ссылки на предыдущее/следующее прошедшее событие того же
  // города (chrono). Каждая архивная страница получает хотя бы ОДНУ входящую
  // внутреннюю ссылку от соседей по хронологии — иначе архив достижим только
  // через sitemap (до 21.09.2026 так было у 2626 страниц из 2629).
  if (past && chrono && (chrono.prev || chrono.next)) {
    const citySuffix = chrono.cityName ? `: ${esc(chrono.cityName)}` : '';
    const rows = [];
    if (chrono.prev) {
      rows.push(
        `    <li>${en ? 'Previous' : 'Предыдущее'}: <a href="${esc(chrono.prev.href)}">${esc(
          chrono.prev.name,
        )}</a>${chrono.prev.date ? ` <time datetime="${esc(chrono.prev.date)}">${esc(
          en ? enDate(chrono.prev.date) : ruDate(chrono.prev.date),
        )}</time>` : ''}</li>`,
      );
    }
    if (chrono.next) {
      rows.push(
        `    <li>${en ? 'Next' : 'Следующее'}: <a href="${esc(chrono.next.href)}">${esc(
          chrono.next.name,
        )}</a>${chrono.next.date ? ` <time datetime="${esc(chrono.next.date)}">${esc(
          en ? enDate(chrono.next.date) : ruDate(chrono.next.date),
        )}</time>` : ''}</li>`,
      );
    }
    for (const x of chrono.extra ?? []) {
      rows.push(
        `    <li>${en ? 'Also in the archive' : 'Также в архиве'}: <a href="${esc(x.href)}">${esc(
          x.name,
        )}</a>${x.date ? ` <time datetime="${esc(x.date)}">${esc(
          en ? enDate(x.date) : ruDate(x.date),
        )}</time>` : ''}</li>`,
      );
    }
    lines.push(
      `  <nav class="event-past-chrono">`,
      `    <h2>${en ? 'Archive chronology' : 'Хронология прошедших событий'}${citySuffix}</h2>`,
      '    <ul>',
      ...rows,
      '    </ul>',
      '  </nav>',
    );
  }
  // CTA страницы прошедшего события: ближайшие события города (или карта, если
  // город не распознан) — посетитель не должен упираться в тупик на архивной
  // странице. Ссылка ведёт на существующую страницу своего языка.
  if (past) {
    const crumb = cityCrumb(ev.city);
    const cityName = crumb ? (en ? CITY_NAME_EN[crumb.path] || crumb.name : crumb.name) : '';
    const ctaHref = crumb ? `${en ? '/en' : ''}/${crumb.path}/` : (en ? '/en/' : '/');
    const ctaText = crumb
      ? (en ? `Upcoming events in ${cityName}` : `Ближайшие события: ${cityName}`)
      : (en ? 'Open the events map' : 'Открыть карту событий');
    lines.push(`  <p class="event-past-cta"><a href="${esc(ctaHref)}">${esc(ctaText)}</a></p>`);
  }
  lines.push('</div>', '');
  return lines.join('\n');
}

/**
 * Мета страницы события (title/description/canonical/og/JSON-LD/hreflang/body) —
 * вынесена для страниц ПРОШЕДШИХ событий и их алиасов: у алиаса исторического
 * слага та же мета (canonical остаётся на каноническом URL — редирект запрещён,
 * canonical снимает дубликат). Формулы title/description ПОСИМВОЛЬНО те же, что
 * в основном цикле страниц активных событий (искать «События: URL должен
 * совпадать») — при правке менять в обоих местах.
 *
 * opts = { url, enUrl, hasEn, image, similar, catLink, past }.
 */
function eventPageMetaFor(ev, lang, opts) {
  const en = lang === 'en';
  const { url, enUrl, hasEn, image, similar, catLink, past, chrono, category } = opts;
  const sibs = [];
  // JSON-LD архивной страницы: прошедшая дата — узла Event нет, архивная с
  // будущей датой («снято с афиши») — Event без offers (см. eventJsonLd mode).
  // «Снято с афиши» (архивная запись с будущей датой) и архив старше окна
  // индексируемости: страница отдаёт 200, но noindex,follow (решение 06.11.2026).
  const noindex = Boolean(past) && !archiveIndexable(ev);
  const mode = past ? (isPastEvent(ev) ? 'past' : 'removed') : 'active';
  if (en) {
    const nameEn = ev.title_en || ev.title || '';
    // EN-имя города: Кипр → город (fallback «Cyprus»), прочие — CITY_NAME_EN.
    const cityEn = cityEnLabel(ev.city);
    const enText = ev.description_en || ev.description || ev.description_ru || '';
    // Нет своего текста (после trim < 40 знаков) — описание собирается из
    // фактов записи (eventDescriptionEn → eventFactsText); тот же абзац идёт
    // в видимый блок страницы (bodySeo).
    const { description: descriptionEn, facts: factsEn } = eventDescriptionEn(
      ev,
      enText,
      category,
    );
    const archiveIso = archiveDateIso(ev);
    const titleEn =
      eventTitle(nameEn, enDate(archiveIso), cityEn, 'en', cityEn, enDateShort(archiveIso)) ||
      'Event';
    return {
      lang: 'en',
      title: titleEn,
      description: descriptionEn,
      canonical: url,
      ogTitle: titleEn,
      ogDescription: descriptionEn,
      ogUrl: url,
      ogImage: image,
      jsonLd: eventJsonLd(ev, url, 'en', image, mode),
      noindex,
      hreflang: [
        { hreflang: 'en', href: url },
        { hreflang: 'ru', href: enUrl },
        { hreflang: 'x-default', href: `${SITE_URL}/en/` },
      ],
      bodySeo: eventSeoHtml(ev, url, 'en', sibs, catLink, similar, Boolean(past), chrono, factsEn, image),
    };
  }
  // Заголовок/описание RU-версии — тем же правилом, что localizedText (SPA):
  // перевод, иначе оригинал (если он русский), иначе EN-перевод. Иначе у
  // греческих афиш Кипра в <title> и описании стоял греческий текст.
  const nameRu = ev.title_ru || (ev.source_lang === 'en' ? ev.title : ev.title_en) || ev.title;
  const cityRu = typeof ev.city === 'string' ? ev.city.trim() : '';
  // Короткая подпись города — шаг 3 каскада (см. eventTitle): у «Печату
  // (Улувату), Bali» длинный город съедал различитель в названии. Формула
  // выбора — в общем модуле.
  const cityRuShort = cityCrumb(cityRu)?.name || cityRu;
  const archiveRuIso = archiveDateIso(ev);
  const title =
    eventTitle(
      nameRu,
      ruDate(archiveRuIso),
      cityRu,
      'ru',
      cityRuShort,
      ruDateShort(archiveRuIso),
    ) || 'Событие';
  const ruText =
    ev.description_ru || (ev.source_lang === 'ru' ? ev.description : ev.description_en) || ev.description || '';
  // Нет своего текста — фактовое описание (см. eventDescriptionRu)
  const { description, facts: factsRu } = eventDescriptionRu(ev, ruText, category);
  return {
    title,
    description,
    canonical: url,
    ogTitle: title,
    ogDescription: description,
    ogUrl: url,
    ogImage: image,
    jsonLd: eventJsonLd(ev, url, 'ru', image, mode),
    noindex,
    // hreflang есть ВСЕГДА: у парного события 3 аннотации (ru/en + x-default
    // на /en/), у события БЕЗ перевода — две self-аннотации (ru + x-default на
    // собственный canonical), как в sitemap.xml (pairLinks, ветка «НЕПАРНАЯ
    // страница») и как у RU-only ячеек. Иначе у непарного <url> в карте две
    // xhtml:link, а в head — ни одной, и SPA снимал бы теги при гидратации.
    hreflang: hasEn
      ? [
          { hreflang: 'ru', href: url },
          { hreflang: 'en', href: enUrl },
          { hreflang: 'x-default', href: `${SITE_URL}/en/` },
        ]
      : [
          { hreflang: 'ru', href: url },
          { hreflang: 'x-default', href: url },
        ],
    bodySeo: eventSeoHtml(ev, url, 'ru', sibs, catLink, similar, Boolean(past), chrono, factsRu, image),
  };
}

// --- Посадочные страницы «город × категория» (/<city>/<category>/, Фаза 4) ---
// Единый источник текстов и формул — src/lib/categoryPages.ts (SPA): здесь
// ПОСИМВОЛЬНАЯ копия (обычный JS, импорт TS невозможен). При правке текстов,
// формул title/description или порядка вариантов менять ОБА файла —
// расхождение ловится скриптом scripts/check-category-pages.py скилла
// events-map-site (паритет текстов статики и SPA + все критерии приёмки).
//
// Гейт: страница пары (город, категория) существует, только если в городе
// >= MIN_CATEGORY_EVENTS активных событий этой категории (тот же набор
// list_active_events, что грузит SPA) — иначе страницы нет, она вне sitemap.
const MIN_CATEGORY_EVENTS = 3;   // синхронно с src/lib/categoryPages.ts

/**
 * ВОССТАНОВЛЕННЫЕ ячейки «город × категория» (21.09.2026, промпт Лёхи):
 * 13 URL из списка 404 Google Search Console — страницы существовали, попали в
 * индекс, а затем исчезли из статики, когда активных событий этой категории в
 * городе стало меньше MIN_CATEGORY_EVENTS (SPA на такие URL отдаёт 404, пре-рендер
 * их не писал). Для этих пар страница отдаётся ВСЕГДА (200) и попадает в sitemap:
 * порог остаётся только для НОВЫХ ячеек (тонких страниц не плодим), а у
 * восстановленных наполнение добирается блоком «Прошедшие события этой категории
 * в <городе>» (до RESTORED_ARCHIVE_LIMIT, свежие сверху) + h1/интро/FAQ.
 * Список ЗАФИКСИРОВАН: ячейки не должны снова пропадать.
 * ЗЕРКАЛО: src/lib/categoryPages.ts (RESTORED_CELLS) — менять ОБА файла,
 * рассинхрон останавливает сборку (assertRestoredCellsSync, exit 1).
 */
const RESTORED_CELLS = [
  'bali|cinema',
  'bali|exhibition',
  'bali|food',
  'bali|speaking',
  'da-nang|concert',
  'da-nang|festival',
  'da-nang|lecture',
  'da-nang|speaking',
  'da-nang|sport',
  'da-nang|theatre',
  'nha-trang|concert',
  'nha-trang|lecture',
  'nha-trang|party',
];
const RESTORED_CELL_SET = new Set(RESTORED_CELLS);
/** Сколько прошедших событий показывает блок архива восстановленной страницы
 *  (та же величина в SPA — src/lib/categoryPages.ts: RESTORED_ARCHIVE_LIMIT) */
const RESTORED_ARCHIVE_LIMIT = 20;

/** Ячейка восстановлена принудительно (страница есть даже ниже порога) */
function isRestoredCell(path, categoryId) {
  return RESTORED_CELL_SET.has(cellKey(path, categoryId));
}

/**
 * Синхронность списка восстановленных ячеек со SPA (src/lib/categoryPages.ts).
 * Рассинхрон = «страница есть в статике, а SPA отдаёт 404» (или наоборот) —
 * для проиндексированных URL это регресс, поэтому сборка падает.
 */
function assertRestoredCellsSync() {
  const rel = 'src/lib/categoryPages.ts';
  let src;
  try {
    src = readFileSync(join(ROOT, rel), 'utf8');
  } catch (e) {
    console.error(`seo-prerender: не читается ${rel} (${e.message}) — синхронность RESTORED_CELLS не проверить.`);
    process.exit(1);
  }
  const block = /export\s+const\s+RESTORED_CELLS[^=]*=\s*\[([^\]]*)\]/.exec(src);
  if (!block) {
    console.error(`seo-prerender: в ${rel} не найден 'export const RESTORED_CELLS = [...]' — синхронность не проверить.`);
    process.exit(1);
  }
  const spa = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  const here = [...RESTORED_CELLS].sort();
  if (spa.length !== here.length || spa.some((k, i) => k !== here[i])) {
    console.error(
      `seo-prerender: РАССИНХРОН RESTORED_CELLS: ${rel} = ${spa.length} ячеек, scripts/seo-prerender.mjs = ${here.length}.`,
    );
    console.error(`seo-prerender: только в TS: ${spa.filter((k) => !here.includes(k)).join(', ') || '—'}`);
    console.error(`seo-prerender: только в JS: ${here.filter((k) => !spa.includes(k)).join(', ') || '—'}`);
    console.error('seo-prerender: списки обязаны совпадать — сборка остановлена.');
    process.exit(1);
  }
  console.log(
    `  восстановленные ячейки «город × категория»: ${RESTORED_CELLS.length} (синхронно с ${rel})`,
  );
}

/**
 * Синхронность порога с SPA-модулем src/lib/categoryPages.ts.
 * Значения обязаны совпадать: статика (этот скрипт) решает, какие ячейки
 * «город × категория» получают физическую страницу и запись в sitemap, а SPA
 * по своей константе решает, что показать на этом URL. При расхождении
 * получается либо soft-404 (страницы нет в статике, но SPA её рисует), либо
 * тонкие страницы с 1–2 событиями (правка порога 3→1 в одном файле прошла
 * незамеченной — так в проде и появились 26 таких страниц). Поэтому при
 * рассинхроне сборка падает (exit 1), а не печатает предупреждение.
 */
function assertMinCategoryEventsSync() {
  const rel = 'src/lib/categoryPages.ts';
  let src;
  try {
    src = readFileSync(join(ROOT, rel), 'utf8');
  } catch (e) {
    console.error(`seo-prerender: не читается ${rel} (${e.message}) — синхронность порога категорийных страниц не проверить.`);
    process.exit(1);
  }
  const m = src.match(/export\s+const\s+MIN_CATEGORY_EVENTS\s*=\s*(\d+)/);
  if (!m) {
    console.error(`seo-prerender: в ${rel} не найден 'export const MIN_CATEGORY_EVENTS = <число>' — синхронность порога не проверить.`);
    process.exit(1);
  }
  const spaValue = Number(m[1]);
  if (spaValue !== MIN_CATEGORY_EVENTS) {
    console.error(
      `seo-prerender: РАССИНХРОН порога категорийных страниц: ${rel} = ${spaValue}, scripts/seo-prerender.mjs = ${MIN_CATEGORY_EVENTS}.`,
    );
    console.error('seo-prerender: значения обязаны совпадать (статика и SPA) — сборка остановлена.');
    process.exit(1);
  }
  console.log(
    `  порог категорийных страниц MIN_CATEGORY_EVENTS: ${MIN_CATEGORY_EVENTS} (синхронно с ${rel})`,
  );
}

/** RU/EN названия городов по пути (как в JSON-LD и городских страницах) */
const CAT_CITY_NAME_EN = { bali: 'Bali', 'da-nang': 'Da Nang', 'nha-trang': 'Nha Trang', cyprus: 'Cyprus', nicosia: 'Nicosia', limassol: 'Limassol', larnaca: 'Larnaca', paphos: 'Paphos' };
/** Предлог + город в предложном падеже (RU): «на Бали», «в Дананге» */
const CAT_CITY_WHERE_RU = { bali: 'на Бали', 'da-nang': 'в Дананге', 'nha-trang': 'в Нячанге', cyprus: 'на Кипре', nicosia: 'в Никосии', limassol: 'в Лимасоле', larnaca: 'в Ларнаке', paphos: 'в Пафосе' };
/** RU-имя города для крошки/ссылок (как CITY_PAGES) */
const CAT_CITY_CRUMB_RU = { bali: 'Бали', 'da-nang': 'Дананг', 'nha-trang': 'Нячанг', cyprus: 'Кипр', nicosia: 'Никосия', limassol: 'Лимасол', larnaca: 'Ларнака', paphos: 'Пафос' };

/** «на Бали» / «в Дананге» (RU), «in Bali» (EN) */
function catWhere(path, lang) {
  return lang === 'en' ? `in ${CAT_CITY_NAME_EN[path]}` : CAT_CITY_WHERE_RU[path];
}

/** Ключ ячейки «город × категория» */
function cellKey(path, categoryId) {
  return `${path}|${categoryId}`;
}

/** Стабильный «отпечаток» ячейки (0..999) — выбор вариантов шаблонных фраз */
function cellSeed(path, categoryId) {
  const key = cellKey(path, categoryId);
  let sum = 0;
  for (let i = 0; i < key.length; i += 1) sum = (sum * 31 + key.charCodeAt(i)) % 997;
  return sum;
}

/** Вариант фразы номер k для ячейки (3 варианта в каждом наборе) */
function cellVariant(seed, k) {
  return (seed + k * 7) % 3;
}

/** «2026-09-11» → «11 сентября 2026» (как ruDate) */
function catRuDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = RU_MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : iso;
}

/** «2026-09-11» → «September 11, 2026» (как enDate) */
function catEnDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = EN_MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : iso;
}

function catDay(iso, lang) {
  return lang === 'en' ? catEnDay(iso) : catRuDay(iso);
}

/** Короткая дата (день и месяц, без года) для списка ближайших */
function catShortDay(iso, lang) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  return lang === 'en'
    ? `${EN_MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`
    : `${Number(m[3])} ${RU_MONTHS[Number(m[2]) - 1]}`;
}

/** Русское склонение: 3 события, 5 событий */
function catPluralRu(n, forms) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b > 1 && b < 5) return forms[1];
  if (b === 1) return forms[0];
  return forms[2];
}

/** «5 событий» / «5 events» */
function catEventsWord(n, lang) {
  return lang === 'en'
    ? `${n} ${n === 1 ? 'event' : 'events'}`
    : `${n} ${catPluralRu(n, ['событие', 'события', 'событий'])}`;
}

/** Название для текста: обрезка по границе слова (без разрыва суррогатной пары) */
function catShortName(title, max = 46) {
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const i = cut.lastIndexOf(' ');
  let head = i > max * 0.6 ? cut.slice(0, i) : cut;
  const code = head.charCodeAt(head.length - 1);
  if (code >= 0xd800 && code <= 0xdbff) head = head.slice(0, -1);
  return `${head.replace(/[\s,.;:—–-]+$/, '')}…`;
}

/** Городская справка: 3 КОРОТКИХ варианта на город (выбор — cellVariant, k=0).
 * Основную уникальность дают факты ячейки, поэтому общий текст держим минимальным */
const CAT_CITY_BLURB = {
  bali: {
    ru: [
      'Бали — событийный остров Юго-Восточной Азии.',
      'На Бали афиша не затихает круглый год.',
      'Бали живёт событиями: Чангу, Убуд, Семиньяк и Кута.',
    ],
    en: [
      'Bali is the busiest events island in Southeast Asia.',
      'In Bali the listings never stop all year round.',
      'Bali runs on events: Canggu, Ubud, Seminyak and Kuta.',
    ],
  },
  'da-nang': {
    ru: [
      'Дананг — компактный город у моря.',
      'Дананг небольшой, и всё событийное рядом.',
      'В Дананге события собраны в центре, Ми Ане и на набережной.',
    ],
    en: [
      'Da Nang is a compact city by the sea.',
      'Da Nang is small, and everything happens nearby.',
      'Da Nang events cluster in the centre, My An and the riverside.',
    ],
  },
  'nha-trang': {
    ru: [
      'Нячанг — курортная столица юга Вьетнама.',
      'В Нячанге события идут вдоль набережной.',
      'Нячанг живёт у моря: набережная и север города.',
    ],
    en: [
      'Nha Trang is the resort capital of southern Vietnam.',
      'In Nha Trang events run along the promenade.',
      'Nha Trang lives by the sea: the promenade and the north.',
    ],
  },
  nicosia: {
    ru: [
      'Никосия — столица Кипра: театр, концерты и выставки круглый год.',
      'В Никосии события идут в Старом городе и районах Строволос и Лация.',
      'Никосия живёт культурой: сцены, галереи и лекции весь сезон.',
    ],
    en: [
      'Nicosia is the capital of Cyprus: theatre, concerts and exhibitions all year.',
      'Nicosia events run in the Old Town and in Strovolos and Latsia.',
      'Nicosia runs on culture: stages, galleries and talks all season.',
    ],
  },
  limassol: {
    ru: [
      'Лимасол — самый событийный город кипрского побережья.',
      'В Лимасоле афиша не пустует: Молос, старый порт и марина.',
      'Лимасол живёт фестивалями: набережная, порт и Гермасойя.',
    ],
    en: [
      'Limassol is the busiest events city on the Cyprus coast.',
      'Limassol listings never stop: Molos, the old port and the marina.',
      'Limassol runs on festivals: the promenade, the port and Germasogeia.',
    ],
  },
  larnaca: {
    ru: [
      'Ларнака — город на набережной Финикудес у моря.',
      'В Ларнаке события идут вдоль берега и в культурных центрах.',
      'Ларнака живёт у моря: Финикудес, Маккензи и Декелия.',
    ],
    en: [
      'Larnaca is the city on the Finikoudes promenade by the sea.',
      'Larnaca events run along the coast and in the cultural centres.',
      'Larnaca runs by the sea: Finikoudes, Mackenzie and Dhekelia.',
    ],
  },
  paphos: {
    ru: [
      'Пафос — курортная столица западного Кипра с античным одеоном.',
      'В Пафосе события идут у гавани и на курортах западного берега.',
      'Пафос живёт историей и фестивалями: Като Пафос, Корал-Бэй, Пейя.',
    ],
    en: [
      'Paphos is the resort capital of western Cyprus with an ancient Odeon.',
      'Paphos events run at the harbour and along the western coast resorts.',
      'Paphos runs on history and festivals: Kato Paphos, Coral Bay, Peyia.',
    ],
  },
  cyprus: {
    ru: [
      'Кипр — остров с афишей по всему побережью.',
      'На Кипре события идут от Лимасола до Ая-Напы.',
      'Кипр живёт событиями: Лимасол, Никосия, Ларнака, Пафос.',
    ],
    en: [
      'Cyprus keeps an event calendar along the whole coast.',
      'In Cyprus events run from Limassol to Ayia Napa.',
      'Cyprus runs on events: Limassol, Nicosia, Larnaca, Paphos.',
    ],
  },
};

/** Категорийный блок (по id категории; неизвестная — CAT_DEFAULT_BLURB) */
const CAT_BLURB = {
  party: {
    ru: 'Вечеринки — главный ночной жанр: клубные ночи, пляжные сеты и вечеринки с диджеями.',
    en: 'Parties are the main night genre: club nights, beach sets and DJ evenings.',
  },
  concert: {
    ru: 'Концерты — живые выступления: акустика в кафе, большие сцены и джем-сейшены.',
    en: 'Concerts bring live music: acoustic sets in cafes, big stages and jam sessions.',
  },
  wellness: {
    ru: 'Йога и здоровье — утренние практики, дыхательные сессии, звуковые ванны и ретриты.',
    en: 'Yoga and wellness: morning practices, breathwork, sound baths and retreats.',
  },
  workshop: {
    ru: 'Мастер-классы — практические занятия: гончарное дело, кулинария, танцы и ремёсла.',
    en: 'Workshops are hands-on classes: pottery, cooking, dance and crafts with local makers.',
  },
  festival: {
    ru: 'Фестивали — многодневные события с музыкой, едой, маркетами и локальной культурой.',
    en: 'Festivals are multi-day events with music, food, markets and local culture.',
  },
  games: {
    ru: 'Игры и квизы — командные квизы, настолки, вечера мафии и турниры.',
    en: 'Games and quizzes: team quizzes, board games, mafia nights and tournaments.',
  },
  theatre: {
    ru: 'Театры и шоу — сценические постановки, национальные танцы, огненные шоу.',
    en: 'Theatres and shows: stage productions, traditional dance and fire shows.',
  },
  show: {
    ru: 'Шоу и представления — сценические программы: танцы, музыка, огонь и костюмы.',
    en: 'Shows and performances: stage programmes with dance, music, fire and costumes.',
  },
  meetup: {
    ru: 'Встречи и нетворкинг — неформальные сходы экспатов, языковые обмены и сообщества.',
    en: 'Meetups and networking: informal get-togethers of expats, language exchanges and communities.',
  },
  exhibition: {
    ru: 'Выставки — живопись, фотография, инсталляции и арт-пространства художников.',
    en: 'Exhibitions: painting, photography, installations and art spaces of local artists.',
  },
  sport: {
    ru: 'Спорт — забеги, тренировки, единоборства, футбол и активные выходные.',
    en: 'Sports: runs, training sessions, martial arts, football and active weekends.',
  },
  tour: {
    ru: 'Экскурсии и туры — поездки к водопадам, в джунгли, на острова и в парки с гидом.',
    en: 'Tours and excursions: guided trips to waterfalls, jungles, islands and nature parks.',
  },
  speaking: {
    ru: 'Разговорный клуб — практика английского и других языков в кафе и коворкингах.',
    en: 'Speaking clubs: English and other language practice in cafes and coworkings.',
  },
  cinema: {
    ru: 'Киноклуб — показы классики и новых фильмов, документальное кино и обсуждения.',
    en: 'Cinema clubs: classics and new releases, documentaries and after-screening talks.',
  },
  food: {
    ru: 'Еда и напитки — гастро-ужины, дегустации, кулинарные вечера и маркеты.',
    en: 'Food and drink: tasting dinners, cooking nights and markets with local produce.',
  },
  lecture: {
    ru: 'Лекции — разговоры об истории, науке, технологиях и путешествиях со спикерами.',
    en: 'Lectures: talks on history, science, technology and travel with invited speakers.',
  },
  conference: {
    ru: 'Конференции — деловые встречи, воркшопы и нетворкинг для специалистов.',
    en: 'Conferences: business meetups, workshops and networking for professionals.',
  },
};

/** Блок категории по умолчанию (id без своего текста) */
const CAT_DEFAULT_BLURB = {
  ru: 'Афиша этой категории обновляется организаторами каждый день: даты, места и цены — в карточках.',
  en: 'This category is refreshed by organizers every day: dates, venues and prices are in the event cards.',
};

/** Служебные слова, по которым сегмент адреса не считается названием места */
const CAT_PLACE_SKIP = [
  'индонезия', 'indonesia', 'вьетнам', 'vietnam', 'бали', 'bali', 'дананг', 'da nang',
  'нячанг', 'nha trang', 'малайзия', 'malaysia', 'таиланд', 'thailand',
  'камбоджа', 'сингапур', 'филиппины', 'центр', 'район', 'city', 'город', 'улица',
  'кипр', 'cyprus',
];

/** Первое слово сегмента — признак улицы/адреса, а не названия места */
const CAT_STREET_WORDS = /^(jl|jalan|gang|gg|duong|đường|street|str|st|улица|ул|проспект|пер)[.\s]/i;

/** Название площадки одного события (та же фильтрация, что у catTopVenues).
 *  lang='en' — строка с кириллицей отбрасывается: русское название площадки
 *  или района в видимый текст EN-страницы не попадает (как в SPA). */
function catVenueOf(ev, lang) {
  const raw = String(ev.address ?? '').split(',')[0]?.trim() ?? '';
  if (!raw) return '';
  if (lang === 'en' && CYRILLIC_RE.test(raw)) return '';
  if (raw.length < 4 || raw.length > 48) return '';
  if (/\d/.test(raw) || /[:()"°]/.test(raw) || raw.endsWith('.')) return '';
  if (!/[A-Za-z\u0400-\u04FF]/.test(raw)) return '';
  if (!/[A-ZА-ЯЁ]/.test(raw) || !/[a-zа-яё]/.test(raw)) return '';
  if (CAT_STREET_WORDS.test(raw)) return '';
  const low = raw.toLowerCase();
  if (CAT_PLACE_SKIP.some((w) => low === w || low.startsWith(`${w} `))) return '';
  return raw;
}

/** Названия площадок из адресов ячейки (до 3, порядок стабильный) */
function catTopVenues(items, lang) {
  const out = [];
  const seen = new Set();
  for (const { ev } of items) {
    const raw = catVenueOf(ev, lang);
    if (!raw) continue;
    const low = raw.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(raw);
    if (out.length >= 3) break;
  }
  return out;
}

/** Число с разделителем тысяч: 100000 → «100 000» */
function catFmtNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Фрагмент описания для текста блока: без HTML и переносов, обрезка по слову */
function catShortText(text, max = 150) {
  const clean = String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const i = cut.lastIndexOf(' ');
  let head = i > max * 0.6 ? cut.slice(0, i) : cut;
  const code = head.charCodeAt(head.length - 1);
  if (code >= 0xd800 && code <= 0xdbff) head = head.slice(0, -1);
  return `${head.replace(/[\s,.;:—–-]+$/, '')}…`;
}

/** Факты ячейки — основа уникального текста (числа, даты, названия, цены) */
function catCellFacts(items, lang) {
  const evs = items.map((i) => i.ev);
  const dates = items.map((i) => i.date).filter(Boolean).sort();
  const priced = evs.filter((e) => e.price != null && Number(e.price) > 0);
  const prices = priced.map((e) => Number(e.price));
  // Диапазон цены печатается только когда ВСЕ платные события ячейки в ОДНОЙ
  // известной валюте: иначе «от 200 000 до 40» склеивает донги с евро, а дефолт
  // USD объявлял вьетнамские суммы долларами (класс 1186/1187).
  const known = [
    ...new Set(
      priced
        .map((e) => (typeof e.currency === 'string' && e.currency ? e.currency.toUpperCase() : ''))
        .filter(Boolean),
    ),
  ];
  const hasUnknown = priced.some((e) => !(typeof e.currency === 'string' && e.currency));
  const singleKnown = !hasUnknown && known.length === 1 && prices.length > 0;
  const nameOf = (ev) =>
    lang === 'en'
      ? ev.title_en || ev.title || ''
      : ev.title_ru || ev.title || ev.title_en || '';
  const textOf = (ev) =>
    lang === 'en'
      ? ev.description_en || ev.description || ev.description_ru || ''
      : ev.description_ru || ev.description || ev.description_en || '';
  const upcoming = items.slice(0, 8).map((i) => ({
    name: catShortName(nameOf(i.ev)),
    date: i.date,
    venue: catVenueOf(i.ev, lang),
  }));
  const lastItem = items[items.length - 1];
  const first = items[0];
  return {
    count: evs.length,
    nearest: dates[0] ?? '',
    last: dates[dates.length - 1] ?? '',
    freeCount: evs.filter((e) => !(e.price != null && Number(e.price) > 0)).length,
    priceFrom: singleKnown ? Math.min(...prices) : null,
    priceTo: singleKnown ? Math.max(...prices) : null,
    priceMixed: prices.length > 0 && !singleKnown,
    currency: singleKnown ? known[0] : '',
    venues: catTopVenues(items, lang),
    upcoming,
    lastName: lastItem ? catShortName(nameOf(lastItem.ev)) : '',
    nearestText: first ? catShortText(textOf(first.ev)) : '',
  };
}

/** Фраза с датами афиши: 3 варианта (k=1) */
function catDatesPhrase(f, lang, v) {
  const en = lang === 'en';
  const d1 = catDay(f.nearest, lang);
  const d2 = catDay(f.last, lang);
  const single = !f.nearest || !f.last || f.last === f.nearest;
  if (en) {
    if (single) {
      return [
        ` The next one is on ${d1}.`,
        ` The next event is on ${d1}.`,
        ` Every event here is on ${d1}.`,
      ][v];
    }
    return [
      ` The next one is on ${d1}, the last one in this list on ${d2}.`,
      ` The listing runs from ${d1} to ${d2}.`,
      ` The first event in the list is on ${d1} and the last one on ${d2}.`,
    ][v];
  }
  if (single) {
    return [` Ближайшее — ${d1}.`, ` Ближайшее событие — ${d1}.`, ` Все события подборки — ${d1}.`][v];
  }
  return [
    ` Ближайшее — ${d1}, последнее в подборке — ${d2}.`,
    ` Первое событие списка — ${d1}, последнее — ${d2}.`,
    ` Афиша охватывает период с ${d1} по ${d2}.`,
  ][v];
}

/** Фраза о ценах: 3 варианта (k=2) */
function catPricePhrase(f, lang, v) {
  const en = lang === 'en';
  const free = ` ${f.freeCount} ${en ? 'of' : 'из'} ${f.count} ${en ? 'events are' : 'событий'} ${
    en ? 'free or donation-based.' : 'бесплатные или за донат.'
  }`;
  if (f.priceMixed) {
    return en
      ? [
          ' Prices differ between events: the exact amount is always shown in the event card.',
          ' Each event has its own price — check the card.',
          ' The amount depends on the event; it is written in the event card.',
        ][v]
      : [
          ' Цены различаются по событиям: точная сумма всегда указана в карточке.',
          ' У каждого события своя цена — смотрите карточку.',
          ' Сумма зависит от события; она написана в карточке события.',
        ][v];
  }
  if (f.priceFrom == null) {
    return en
      ? [
          ' Entry is free or donation-based; the exact price is always shown in the event card.',
          ' You do not have to pay: entry is free or donation-based.',
          ' Admission is free or by donation — details are in the event card.',
        ][v]
      : [
          ' Вход бесплатный или за донат; точная цена всегда указана в карточке события.',
          ' Платить не обязательно: вход бесплатный или за донат.',
          ' Вход свободный или за донат — подробности в карточке события.',
        ][v];
  }
  if (f.freeCount === f.count) {
    return en
      ? [
          ' All of them are free or donation-based.',
          ' None of them is paid: free entry and donations only.',
          ' Every event here is free or donation-based.',
        ][v]
      : [
          ' Все события бесплатные или за донат.',
          ' Платных среди них нет: только свободный вход и донат.',
          ' Каждое событие — бесплатное или за донат.',
        ][v];
  }
  if (f.priceFrom === f.priceTo) {
    const p = `${catFmtNum(f.priceFrom)} ${f.currency}`;
    return en
      ? [` Tickets are ${p},${free}`, ` The ticket price is ${p};${free}`, ` Admission costs ${p}.${free}`][v]
      : [` Билеты — ${p},${free}`, ` Цена билета — ${p};${free}`, ` Вход стоит ${p}.${free}`][v];
  }
  const range = `${catFmtNum(f.priceFrom)}–${catFmtNum(f.priceTo)} ${f.currency}`;
  const rangeText = en
    ? `${catFmtNum(f.priceFrom)} to ${catFmtNum(f.priceTo)} ${f.currency}`
    : `от ${catFmtNum(f.priceFrom)} до ${catFmtNum(f.priceTo)} ${f.currency}`;
  return en
    ? [
        ` Tickets cost from ${rangeText},${free}`,
        ` Prices for tickets range from ${rangeText};${free}`,
        ` Tickets are ${range}.${free}`,
      ][v]
    : [
        ` Билеты — от ${catFmtNum(f.priceFrom)} до ${catFmtNum(f.priceTo)} ${f.currency},${free}`,
        ` Цены на билеты — ${rangeText};${free}`,
        ` Билеты стоят ${range}.${free}`,
      ][v];
}

/** Вступление ячейки (>=300 знаков) — те же строки, что categoryIntro в SPA.
 *  Восстановленная ячейка БЕЗ активных событий (count === 0): фразы про
 *  «ближайшее» событие и его даты бессмысленны — свой текст (см.
 *  src/lib/categoryPages.ts, categoryIntro). Он зависит только от названий
 *  города/категории, поэтому SPA и статика совпадают посимвольно. Порядок
 *  вариантов фиксирован: k=1 — «новых дат нет», k=4 — концовка. */
function categoryIntro(cat, path, lang, f) {
  const en = lang === 'en';
  const seed = cellSeed(path, cat.id);
  const name = en ? cat.name_en : cat.name_ru;
  const blurb = (CAT_BLURB[cat.id] ?? CAT_DEFAULT_BLURB)[en ? 'en' : 'ru'];
  const city = CAT_CITY_BLURB[path][en ? 'en' : 'ru'][cellVariant(seed, 0)];
  const where = catWhere(path, lang);
  const price = catPricePhrase(f, lang, cellVariant(seed, 2));
  if (f.count === 0) {
    const head = `${name} ${where}: ${
      en ? 'no upcoming events right now.' : 'ближайших событий в афише сейчас нет.'
    }`;
    const none = en
      ? [
          ' New dates appear here as soon as organizers publish them; meanwhile look at how the previous ones went.',
          ' The category is empty for now: the next dates are not announced yet.',
          ' Organizers have not announced new dates yet — the category is waiting for the next event.',
        ][cellVariant(seed, 1)]
      : [
          ' Новые даты появятся здесь, как только организаторы их опубликуют; а пока посмотрите, как это было в прошлые разы.',
          ' Сейчас категория пуста: ближайшие даты ещё не объявлены.',
          ' Организаторы ещё не опубликовали новые даты — категория ждёт следующего события.',
        ][cellVariant(seed, 1)];
    const closing = en
      ? [
          ' Past events of the category are collected below, and the city listings and the map are updated every day.',
          ' The past events of this category are listed below; the live city listings and the map hold the freshest dates, venues and prices.',
          ' Look through the past events below and follow the city listings on the map — organizers refresh them every day.',
        ][cellVariant(seed, 4)]
      : [
          ' Прошедшие события категории собраны ниже, а афиша города и карта обновляются каждый день.',
          ' Прошедшие события этой категории — в списке ниже; свежие даты, места и цены всегда есть в афише города на карте.',
          ' Загляните в прошедшие события ниже и следите за афишей города на карте — организаторы обновляют её каждый день.',
        ][cellVariant(seed, 4)];
    return `${head} ${blurb} ${city}${none}${closing}${price}`.replace(/\s{2,}/g, ' ');
  }
  const head = `${name} ${where}: ${catEventsWord(f.count, lang)} ${en ? 'on the map.' : 'в афише.'}`;
  const venues = f.venues.length
    ? en
      ? [
          ` Most events take place at ${f.venues.join(', ')}.`,
          ` The usual venues: ${f.venues.join(', ')}.`,
          ` You will find them at ${f.venues.join(', ')}.`,
        ][cellVariant(seed, 3)]
      : [
          ` Чаще всего события проходят здесь: ${f.venues.join(', ')}.`,
          ` Обычные площадки: ${f.venues.join(', ')}.`,
          ` Ждём вас здесь: ${f.venues.join(', ')}.`,
        ][cellVariant(seed, 3)]
    : '';
  const dates = catDatesPhrase(f, lang, cellVariant(seed, 1));
  const lead = en
    ? [' Coming up:', ' Next events:', ' On the schedule:'][cellVariant(seed, 4)]
    : [' События на ближайшие дни:', ' Ближайшие события:', ' Что происходит в ближайшие дни:'][
        cellVariant(seed, 4)
      ];
  const upcoming = f.upcoming.length
    ? ` ${lead} ${f.upcoming
        .map((u) =>
          en
            ? `“${u.name}” on ${catShortDay(u.date, lang)}${u.venue ? ` (${u.venue})` : ''}`
            : `«${u.name}» — ${catShortDay(u.date, lang)}${u.venue ? ` (${u.venue})` : ''}`,
        )
        .join(', ')}.`
    : '';
  const details = f.nearestText
    ? en
      ? ` Details: ${f.nearestText}`
      : ` Подробности: ${f.nearestText}`
    : '';
  return `${head} ${blurb} ${city}${venues}${dates}${upcoming}${details}${price}`.replace(/\s{2,}/g, ' ');
}

/** Вопросы-ответы ячейки (3 шт.) — те же строки, что categoryFaq в SPA */
function categoryFaq(cat, path, lang, f) {
  const en = lang === 'en';
  const seed = cellSeed(path, cat.id);
  const name = en ? cat.name_en : cat.name_ru;
  const where = catWhere(path, lang);
  const next = f.upcoming[0];
  const v0 = cellVariant(seed, 5);
  const v1 = cellVariant(seed, 6);
  const v2 = cellVariant(seed, 7);
  const q1 = en
    ? [
        `How many ${name} events are there ${where} right now?`,
        `How many ${name} events can I find ${where}?`,
        `What is on in the ${name} category ${where}?`,
      ][v0]
    : [
        `Сколько событий в категории «${name}» ${where} сейчас?`,
        `Сколько событий категории «${name}» ${where}?`,
        `Что сейчас идёт в категории «${name}» ${where}?`,
      ][v0];
  // Восстановленная ячейка без активных событий (count === 0): обычные ответы
  // построены на ближайших событиях и их датах — отвечать нечем, поэтому свой
  // набор (тот же расчёт в SPA, src/lib/categoryPages.ts: categoryFaq). Текст не
  // зависит от данных → статика и SPA совпадают посимвольно.
  if (f.count === 0) {
    const aZero = en
      ? `There are none right now: no upcoming ${name} events are announced ${where}. Organizers publish dates themselves, so new ones appear here right away.`
      : `Сейчас их нет: ближайшие события категории «${name}» ${where} ещё не объявлены. Даты публикуют сами организаторы — новые появятся здесь сразу после публикации.`;
    const qNext = en
      ? [
          `When will new ${name} events appear?`,
          `Are new dates coming for the ${name} category?`,
          `How do I find out about new ${name} events?`,
        ][v1]
      : [
          `Когда появятся новые события категории «${name}»?`,
          `Будут ли новые даты в категории «${name}»?`,
          `Как узнать о новых событиях категории «${name}»?`,
        ][v1];
    const aNext = en
      ? `Follow the city listings and the MyPins map: new events show up there as soon as an organizer publishes them.`
      : `Следите за афишей города и картой MyPins: новые события появляются там сразу после публикации организатором.`;
    const qPriceZero = en
      ? ['Are these events free?', 'Do I need to buy a ticket?', 'Is entry free?'][v2]
      : ['Есть ли бесплатные события?', 'Нужно ли покупать билет?', 'Вход бесплатный?'][v2];
    const aPriceZero = en
      ? `Entry is usually free or donation-based; the exact price is always shown in the event card.`
      : `Вход на такие события обычно бесплатный или за донат; точная цена указана в карточке события.`;
    return [
      { q: q1, a: aZero },
      { q: qNext, a: aNext },
      { q: qPriceZero, a: aPriceZero },
    ];
  }
  const a1 = en
    ? `There are ${catEventsWord(f.count, 'en')}: from “${next ? next.name : ''}” on ${
        next ? catShortDay(next.date, 'en') : ''
      } to “${f.lastName}” on ${catShortDay(f.last, 'en')}.`
    : `Сейчас ${catEventsWord(f.count, 'ru')}: от «${next ? next.name : ''}» ${
        next ? catShortDay(next.date, 'ru') : ''
      } до «${f.lastName}» ${catShortDay(f.last, 'ru')}.`;
  const q2 = next
    ? en
      ? [
          `When is the next ${name} event?`,
          `When does the next ${name} event take place?`,
          `What is the nearest ${name} event?`,
        ][v1]
      : [
          `Когда ближайшее событие в категории «${name}»?`,
          `Когда проходит ближайшее событие категории «${name}»?`,
          `Какое событие категории «${name}» ближайшее?`,
        ][v1]
    : null;
  const a2 = next
    ? en
      ? `“${next.name}” on ${catShortDay(next.date, 'en')}${f.venues[0] ? `, ${f.venues[0]}` : ''}.`
      : `«${next.name}» — ${catShortDay(next.date, 'ru')}${f.venues[0] ? `, ${f.venues[0]}` : ''}.`
    : null;
  const q3 =
    (f.priceFrom == null && !f.priceMixed) || f.freeCount === f.count
      ? en
        ? ['Are these events free?', 'Do I need to buy a ticket?', 'Is entry free?'][v2]
        : ['Есть ли бесплатные события?', 'Нужно ли покупать билет?', 'Вход бесплатный?'][v2]
      : en
        ? ['How much do tickets cost?', 'What are the ticket prices?', 'How much is entry?'][v2]
        : ['Сколько стоит вход?', 'Какие цены на билеты?', 'Сколько стоят билеты?'][v2];
  const a3 =
    f.priceMixed && f.freeCount !== f.count
      ? en
        ? 'Prices differ between events — the exact amount is shown in each event card.'
        : 'Цены различаются по событиям — точная сумма указана в карточке каждого события.'
      : f.priceFrom == null || f.freeCount === f.count
      ? en
        ? 'Entry is free or donation-based; the exact price is always shown in the event card.'
        : 'Вход бесплатный или за донат; точная цена всегда указана в карточке события.'
      : f.priceFrom === f.priceTo
        ? en
          ? `${catFmtNum(f.priceFrom)} ${f.currency}; ${f.freeCount} of ${f.count} events are free or donation-based.`
          : `${catFmtNum(f.priceFrom)} ${f.currency}; ${f.freeCount} из ${f.count} событий бесплатные или за донат.`
        : en
          ? `From ${catFmtNum(f.priceFrom)} to ${catFmtNum(f.priceTo)} ${f.currency}; ${f.freeCount} of ${f.count} events are free or donation-based.`
          : `От ${catFmtNum(f.priceFrom)} до ${catFmtNum(f.priceTo)} ${f.currency}; ${f.freeCount} из ${f.count} событий бесплатные или за донат.`;
  const list = [{ q: q1, a: a1 }, q2 && a2 ? { q: q2, a: a2 } : null, { q: q3, a: a3 }];
  return list.filter(Boolean);
}

/** h1 ячейки: «Вечеринки на Бали: афиша событий» / «Parties in Bali: what's on» */
function categoryH1(cat, path, lang) {
  return lang === 'en'
    ? `${cat.name_en} in ${CAT_CITY_NAME_EN[path]}: what's on`
    : `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]}: афиша и мероприятия`;
}

/** Длина строки ПОСЛЕ HTML-экранирования (esc: & → &amp;, ' → &#39;,
 * " → &quot;, < > → &lt;/&gt;) — лимиты title/description считаются по ней. */
function catEscLen(s) {
  let n = s.length;
  for (const ch of s) {
    if (ch === '&' || ch === "'") n += 4;
    else if (ch === '"') n += 5;
    else if (ch === '<' || ch === '>') n += 3;
  }
  return n;
}

/** title страницы (<=60 знаков; длинное имя категории — короткий шаблон) */
function categoryTitle(cat, path, lang) {
  if (lang === 'en') {
    const full = `${cat.name_en} in ${CAT_CITY_NAME_EN[path]}: what's on | MyPins`;
    if (catEscLen(full) <= 60) return full;
    return `${cat.name_en} in ${CAT_CITY_NAME_EN[path]} | MyPins`;
  }
  const full = `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]}: афиша и куда сходить | MyPins`;
  if (catEscLen(full) <= 60) return full;
  return `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]}: афиша событий | MyPins`;
}

/** Концовки и добивки description (140–160 знаков) — как в SPA */
const CAT_DESC_TAILS_RU = [
  ' Афиша обновляется каждый день, а события публикуют сами организаторы.',
  ' Даты, места и цены — на живой карте MyPins.',
  ' Даты и цены — в карточках событий.',
];
const CAT_DESC_FILL_RU = [
  ' Смотрите даты, места и цены в карточках.',
  ' События публикуют сами организаторы.',
  ' Выбирайте дату и место на карте.',
  ' Даты и цены в карточках.',
  ' Все события на карте.',
  ' Живая афиша MyPins.',
];
const CAT_DESC_TAILS_EN = [
  ' The map is updated every day by the organizers themselves.',
  ' Dates, venues and prices are on the live MyPins map.',
  ' Dates and prices are in the event cards.',
];
const CAT_DESC_FILL_EN = [
  ' See dates, venues and prices in the event cards.',
  ' Organizers publish their events themselves.',
  ' Pick a date and a venue on the map.',
  ' Dates and prices in the cards.',
  ' All events on the map.',
  ' The live MyPins map.',
];

/** Добивает строку до 140–160 знаков (обе границы — по длине ПОСЛЕ
 * HTML-экранирования: сырой meta content тоже обязан в них укладываться) */
function catFitDescription(lead, tails, fills) {
  const delta = catEscLen(lead) - lead.length;
  const maxLen = 160 - delta;
  let out = lead;
  for (const t of tails) {
    if ((lead + t).length <= maxLen) {
      out = lead + t;
      break;
    }
  }
  for (const f of fills) {
    if (out.length >= 140) break;
    if ((out + f).length <= maxLen) out += f;
  }
  if (out.length > maxLen) out = out.slice(0, maxLen).replace(/\s+\S*$/, '');
  return out;
}

/** description страницы ячейки (140–160 знаков) */
function categoryDescription(cat, path, lang, f) {
  // Восстановленная ячейка без активных событий (count === 0) — свой лид:
  // «0 событий» в сниппете выглядит как пустая страница (см.
  // src/lib/categoryPages.ts, categoryDescription). Текст не зависит от данных.
  if (lang === 'en') {
    const lead =
      f.count === 0
        ? `${cat.name_en} in ${CAT_CITY_NAME_EN[path]}: past events of this category and the city listings.`
        : `${cat.name_en} in ${CAT_CITY_NAME_EN[path]}: ${catEventsWord(f.count, 'en')} and what is on this month.`;
    return catFitDescription(lead, CAT_DESC_TAILS_EN, CAT_DESC_FILL_EN);
  }
  const lead =
    f.count === 0
      ? `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]}: прошедшие события категории и афиша мероприятий города.`
      : `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]}: ${catEventsWord(f.count, 'ru')} и афиша мероприятий с датами, местами и ценами.`;
  return catFitDescription(lead, CAT_DESC_TAILS_RU, CAT_DESC_FILL_RU);
}

/** Заголовок блока перелинковки на городской странице */
function categoriesBlockTitle(path, lang) {
  return lang === 'en' ? `Categories in ${CAT_CITY_NAME_EN[path]}` : `Категории ${CAT_CITY_WHERE_RU[path]}`;
}

/** Категории из БД тем же anon-ключом, что RPC. Ошибка сети/прав — страницы
 * категорий просто не генерируются (сборка НЕ падает, как с превью картинок) */
/** Категории из того же снапшота, что и карточки (public/data/events.json,
 *  его пишет build-events-snapshot.mjs). Аварийный источник: при блокировке
 *  базы по квоте страницы «город × категория» не должны пропадать. */
function snapshotCategories() {
  try {
    const raw = JSON.parse(readFileSync(join(ROOT, 'public/data/events.json'), 'utf8'));
    const cats = Array.isArray(raw?.categories) ? raw.categories : [];
    return cats.filter((c) => c && typeof c.id === 'string');
  } catch {
    return [];
  }
}

async function loadCategories(db) {
  try {
    const { data, error } = await db.from('categories').select('*').order('id');
    if (error) throw new Error(error.message);
    return Array.isArray(data) ? data : [];
  } catch (e) {
    const fromSnapshot = snapshotCategories();
    if (fromSnapshot.length) {
      console.warn(
        `seo-prerender: категории взяты из снапшота (${fromSnapshot.length}) — база недоступна по квоте.`,
      );
      return fromSnapshot;
    }
    console.warn(`seo-prerender: категории недоступны (${logErr(e)}) — страницы категорий пропущены.`);
    return [];
  }
}

/**
 * Ячейки «город × категория» для публикации: Map ключ cellKey(path, categoryId)
 * → { path, cat, items, restored } (items — отсортированы по ближайшему
 * вхождению, как в SPA: nextOccurrenceDate).
 *
 * Гейт MIN_CATEGORY_EVENTS действует только для НЕвосстановленных ячеек.
 * Восстановленные (RESTORED_CELLS — 13 URL из списка 404 GSC) публикуются
 * всегда: их наполняет блок прошедших событий (categoryArchiveBlockHtml).
 */
function buildCategoryCells(events, categories) {
  const cells = new Map();
  for (const c of CITY_PAGES) {
    for (const cat of categories) {
      if (!cat || typeof cat.id !== 'string' || !cat.id) continue;
      const items = events
        .filter(
          (ev) =>
            ev &&
            typeof ev.id === 'string' &&
            typeof ev.title === 'string' &&
            ev.title &&
            cityCrumb(ev.city)?.path === c.path &&
            ev.category_id === cat.id,
        )
        .map((ev) => ({ ev, date: String(nextOccurrenceDate(ev, TODAY_ISO) ?? '') }))
        .sort((a, b) => a.date.localeCompare(b.date));
      const restored = isRestoredCell(c.path, cat.id);
      if (!restored && items.length < MIN_CATEGORY_EVENTS) continue;
      cells.set(cellKey(c.path, cat.id), { path: c.path, cat, items, restored });
    }
  }
  return cells;
}

/** Ссылка на посадочную категории события для его страницы (null — пары нет) */
function eventCategoryLink(ev, lang, cells) {
  const crumb = cityCrumb(ev.city);
  if (!crumb || !ev.category_id) return null;
  const cell = cells.get(cellKey(crumb.path, ev.category_id));
  if (!cell) return null;
  const en = lang === 'en';
  // EN-страницы ячейки может не быть (EN-событий меньше порога; у
  // восстановленных ячеек её нет по построению) — тогда ссылку не выводим.
  if (en && !cellHasEnPage(cell)) return null;
  const name = en ? cell.cat.name_en : cell.cat.name_ru;
  const emoji = typeof cell.cat.emoji === 'string' ? cell.cat.emoji : '';
  return {
    href: `${en ? '/en' : ''}/${crumb.path}/${cell.cat.id}/`,
    label: `${emoji} ${name}`.trim(),
  };
}

/** Статический SEO-блок страницы «город × категория» (id=seo-category-block):
 * видимая крошка «Главная › город › категория», h1, интро (>=300 знаков),
 * строка обновления, ПОЛНЫЙ список активных событий ячейки (<time datetime> +
 * ссылка на карточку своего языка + цена), FAQ по ячейке (3 <details>) и
 * ссылки на другие категории города, прошедшие гейт. Виден краулеру без JS;
 * SPA удаляет блок (main.tsx) и рисует свой из тех же текстов. */
function categorySeoHtml(cell, lang, cells) {
  const en = lang === 'en';
  const { path, cat, items } = cell;
  const f = catCellFacts(items, lang);
  const txt = CRUMB_TEXT[en ? 'en' : 'ru'];
  const catName = en ? cat.name_en : cat.name_ru;
  const faq = categoryFaq(cat, path, lang, f)
    .map((q) => `    <details><summary>${esc(q.q)}</summary><p>${esc(q.a)}</p></details>`)
    .join('\n');
  const lines = [
    '<div id="seo-category-block">',
    // Видимая крошка «Главная › Кипр › Никосия › Киноклуб» (у городов ЮВА
    // короче) — та же иерархия, что BreadcrumbList в JSON-LD (categoryJsonLd):
    // оба строятся из одного pageCrumbChain.
    crumbNavHtml(
      pageCrumbChain({
        path,
        lang,
        last: catName,
        lastItem: `${SITE_URL}${en ? '/en' : ''}/${path}/${cat.id}/`,
      }),
      txt.aria,
    ),
    `  <h1>${esc(categoryH1(cat, path, lang))}</h1>`,
    `  <p>${esc(categoryIntro(cat, path, lang, f))}</p>`,
    `  <p class="seo-updated">${
      en ? 'Updated' : 'Афиша обновлена'
    }: <time datetime="${TODAY_ISO}">${en ? enDate(TODAY_ISO) : ruDate(TODAY_ISO)}</time></p>`,
    // Кнопка «Открыть карту» (beta 2.12): на мобильной ширине (#seo-category-block
    // до первого действия — первый экран, SPA в main.tsx отложен) — вход в карту.
    // Текст и классы — как у кнопки статического интро-оверлея хабов.
    introOpenButtonHtml(MAP_INTRO_TEXT[en ? 'en' : 'ru'].open),
  ];
  // Полный список активных событий ячейки: своя дата ближайшего вхождения,
  // ссылка на карточку СВОЕГО языка (обе версии сгенерированы пре-рендером —
  // битых ссылок нет) и цена/«Бесплатно»/«Донат»
  // Список витрины «Ближайшие события»: завершённые события ячейки отсекаем,
  // а идущее многодневное печатаем интервалом. Без гейта блок заполняли
  // прошедшие даты (28.11.2026: /bali/exhibition/ — «10 октября», /cyprus/festival/
  // — «21 ноября», /bali/lecture/ — «27 ноября»), причём однодневная подпись
  // скрывала, что выставка идёт до 29 ноября. Та же правка, что в citySeoHtml (1129).
  const shown = items.filter(({ ev }) => isUpcomingOrOngoing(ev, TODAY_ISO));
  if (shown.length) {
    lines.push(`  <h2>${en ? `Upcoming events: ${esc(catName)}` : `Ближайшие события: ${esc(catName)}`}</h2>`, '  <ul>');
    for (const { ev, date } of shown) {
      const slug = eventSlug(ev, en ? 'en' : 'ru');
      const url = `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${slug}/`;
      const name = en
        ? ev.title_en || ev.title || ''
        : ev.title_ru || ev.title || ev.title_en || '';
      const price = ev.price != null ? Number(ev.price) : null;
      // Валюта неизвестна -> код не печатаем вовсе (было 'usd': «200000 USD» у вьетнамских карточек)
      const currency =
        typeof ev.currency === 'string' && ev.currency
          ? ev.currency.toUpperCase()
          : '';
      let priceText = '';
      if (price != null && price > 0) priceText = currency ? `${price} ${currency}` : String(price);
      else if (Boolean(ev.donation)) priceText = en ? 'Donation' : 'Донат';
      else if (price === 0) priceText = en ? 'Free' : 'Бесплатно';
      const parts = [];
      // Идущее многодневное событие (начало в прошлом, конец в будущем) —
      // интервалом: одна дата начала читается как «уже прошло».
      const lastDay = typeof ev.end_date === 'string' ? ev.end_date.slice(0, 10) : '';
      if (date && date.slice(0, 10) < TODAY_ISO && lastDay >= TODAY_ISO) {
        parts.push(
          `<time datetime="${esc(date)}">${esc(en ? enDate(date) : ruDate(date))}</time> – <time datetime="${esc(lastDay)}">${esc(en ? enDate(lastDay) : ruDate(lastDay))}</time>`,
        );
      } else if (date) {
        parts.push(
          `<time datetime="${esc(date)}">${esc(en ? enDate(date) : ruDate(date))}</time>`,
        );
      }
      if (name) parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
      if (priceText) parts.push(`<span>${esc(priceText)}</span>`);
      lines.push(`    <li>${parts.join(' — ')}</li>`);
    }
    lines.push('  </ul>');
  }
  // «По месяцам»: посадочные «город × категория × месяц» этой ячейки (батч 1).
  // Только опубликованные (CATMONTH_READY) и только своего языка — 404-ссылок нет.
  {
    const cmMonths = [];
    for (const [cmKey, cmFlags] of CATMONTH_READY) {
      const [cmCity, cmCatId, cmMonth] = cmKey.split('|');
      if (cmCity !== path || cmCatId !== cat.id) continue;
      if (en ? !cmFlags.en : !cmFlags.ru) continue;
      cmMonths.push(cmMonth);
    }
    cmMonths.sort((a, b) =>
      String(monthWindow(a)?.start || '').localeCompare(String(monthWindow(b)?.start || '')),
    );
    if (cmMonths.length) {
      lines.push(
        `  <h2>${esc(en ? 'By month' : 'По месяцам')}</h2>`,
        `  <p>${cmMonths
          .map(
            (mk) =>
              `<a href="${esc(`${en ? '/en' : ''}/${path}/${cat.id}/${mk}/`)}">${esc(
                monthLabel(mk, lang, en ? 'plain' : 'plain'),
              )}</a>`,
          )
          .join(' · ')}</p>`,
      );
    }
  }
  lines.push(`  <h2>${en ? 'FAQ' : 'Частые вопросы'}</h2>`, faq);
  lines.push(`  <script>${introOpenBoot('seo-category-block')}</script>`, '</div>', '');
  return lines.join('\n');
}

/** Блок «Прошедшие события этой категории в <городе>» на ВОССТАНОВЛЕННОЙ
 *  посадочной (id=seo-category-archive, отдельный блок рядом с
 *  #seo-category-block): наполнение страницы, у которой активных событий
 *  меньше порога, + вход в архив ячейки для посетителя и краулера.
 *  items — ОПУБЛИКОВАННЫЕ прошедшие события ячейки, свежие сверху, до
 *  RESTORED_ARCHIVE_LIMIT (тестовые записи и дубли-копии исключены санитарией
 *  архива — иначе ссылка вела бы в 404). Пусто — блока нет: сводка, список и
 *  ссылки на афишу города/карту. В SPA тот же блок рисуется из RPC
 *  list_past_cell_events (та же сортировка и лимит). */
function categoryArchiveBlockHtml(cell, lang, items) {
  if (!items || !items.length) return '';
  const en = lang === 'en';
  const { path, cat } = cell;
  const cityName = en ? CAT_CITY_NAME_EN[path] : CAT_CITY_CRUMB_RU[path];
  const catName = en ? cat.name_en : cat.name_ru;
  const where = catWhere(path, lang);
  const cityHref = `${en ? '/en' : ''}/${path}/`;
  const days = items.map((i) => i.date).filter(Boolean).sort();
  const first = days[0] ?? '';
  const last = days[days.length - 1] ?? '';
  const period =
    first && last
      ? first === last
        ? `${catDay(first, lang)}`
        : en
          ? `from ${catDay(first, lang)} to ${catDay(last, lang)}`
          : `с ${catDay(first, lang)} по ${catDay(last, lang)}`
      : '';
  const summary = en
    ? `${items.length} ${items.length === 1 ? 'past event' : 'past events'} of the ${catName} category ${where}${
        period ? `, ${period}` : ''
      }: the freshest first. Open a card to see the venue, the programme and the price.`
    : `В подборке ${catEventsWord(items.length, 'ru')} категории «${catName}» ${where}${
        period ? ` — ${period}` : ''
      }, свежие сверху. Откройте карточку, чтобы посмотреть площадку, программу и цену.`;
  const rows = items.map(({ ev, date }) => {
    const l = eventPageLink(ev, lang);
    const when = date
      ? `<time datetime="${esc(date)}">${esc(en ? enDate(date) : ruDate(date))}</time> — `
      : '';
    return `    <li>${when}<a href="${esc(l.href)}">${esc(l.name)}</a></li>`;
  });
  return [
    '<div id="seo-category-archive">',
    `  <h2>${esc(
      en ? `Past ${catName} events ${where}` : `Прошедшие события: ${catName} ${where}`,
    )}</h2>`,
    `  <p>${esc(summary)}</p>`,
    '  <ul>',
    ...rows,
    '  </ul>',
    `  <p class="seo-category-links"><a href="${esc(cityHref)}">${esc(
      en ? `${cityName} event listings` : `Афиша ${cityName}`,
    )}</a> · <a href="${esc(en ? '/en/' : '/')}">${esc(
      en ? 'Events map MyPins' : 'Карта событий MyPins',
    )}</a></p>`,
    '</div>',
    '',
  ].join('\n');
}

/** JSON-LD страницы «город × категория»: @graph [CollectionPage, ItemList
 * (позиции → URL ВСЕХ активных событий ячейки), BreadcrumbList «Главная >
 * Город > Категория»] — та же иерархия, что у видимой крошки; на EN-версии
 * inLanguage=en. */
function categoryJsonLd(cell, lang) {
  const en = lang === 'en';
  const { path, cat, items } = cell;
  const url = `${SITE_URL}${en ? '/en' : ''}/${path}/${cat.id}/`;
  const catName = en ? cat.name_en : cat.name_ru;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        url,
        name: categoryH1(cat, path, lang),
        inLanguage: en ? 'en' : 'ru',
        isPartOf: {
          '@type': 'WebSite',
          name: 'MyPins',
          url: `${SITE_URL}${en ? '/en' : ''}/`,
        },
      },
      {
        '@type': 'ItemList',
        numberOfItems: items.length,
        itemListOrder: 'https://schema.org/ItemListOrderAscending',
        itemListElement: items.map((item, i) => {
          const ev = item.ev;
          const slug = eventSlug(ev, en ? 'en' : 'ru');
          const name = en
            ? ev.title_en || ev.title || ''
            : ev.title_ru || ev.title || ev.title_en || '';
          return {
            '@type': 'ListItem',
            position: i + 1,
            name,
            url: `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${slug}/`,
          };
        }),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbLdItems(
          pageCrumbChain({ path, lang, last: catName, lastItem: url }),
        ),
      },
    ],
  };
}

// --- «Город × категория × месяц» (батч 1: январь/февраль 2027) ------------
// URL: /<city>/<cat>/<monthKey>/ и /en/<city>/<cat>/<monthKey>/.
// Гейт: >= CATMONTH_MIN_EVENTS (3) активных событий ячейки (город × категория)
// с ближайшим вхождением в окне месяца (monthWindow). EN-версия — только если
// >= 3 EN-событий (как cellHasEnPage у категорийных). Ячейка < 3 → 404.
// Батч — месяцы горизонта месячных БЕЗ текущего: текущий идёт и батч под него
// не успевает (декабрь 2026 в батч 1 не входит).
const CATMONTH_MIN_EVENTS = MIN_CATEGORY_EVENTS;
const CATMONTH_LIST_LIMIT = 50;
/** Длина фрагмента описания события в строке списка (батч 152/153): реальные
 *  данные снимают схожесть страниц с коротким списком (гейт 0.60 по набору). */
const CATMONTH_DESC_CHARS = 240;
/** Публикация батча: key `${path}|${catId}|${monthKey}` → { ru, en } */
const CATMONTH_READY = new Map();

function catMonthKeyOf(path, catId, monthKey) {
  return `${path}|${catId}|${monthKey}`;
}

/** Месяцы батча «город × категория × месяц»: ВЕСЬ горизонт, включая текущий.
 *  31.12.2026 (ТЗ 1905): раньше текли месяцы «без текущего» — при смене месяца
 *  страницы только что начавшегося месяца исчезали из сборки и отдавали 404
 *  (1 января так пропали 100 URL января: /<city>/<cat>/january-2027/). Теперь
 *  страницы месяца живут весь месяц, а гистерезис (catmonth-ready.json) держит
 *  опубликованные ячейки. */
function catMonthKeys() {
  return monthHorizonKeys();
}

/** Видимый текст SEO-блока (без тегов и скриптов) — для гейта уникальности. */
function seoBlockText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Схожесть текстов = difflib.SequenceMatcher(None, a, b, autojunk=False).ratio():
 *  сумма длин совпавших блоков (get_matching_blocks) * 2 / (|a| + |b|).
 *  Порт алгоритма CPython difflib: find_longest_match → рекурсия по краям.
 *  Раньше здесь был точный LCS-DP — он давал цифры выше difflib (0.62 против
 *  0.54 на том же тексте) и отсекал страницы, которые по difflib проходят
 *  порог. Порог 0.60 и сравнение по всему набору своего языка не меняются. */
function smMatchingBlocks(a, b) {
  const n = a.length;
  const m = b.length;
  // Позиции каждого символа в b (типизированные массивы: скорость).
  const posTmp = new Map();
  for (let j = 0; j < m; j += 1) {
    const c = b.charCodeAt(j);
    const arr = posTmp.get(c);
    if (arr) arr.push(j);
    else posTmp.set(c, [j]);
  }
  const pos = new Map();
  for (const [c, arr] of posTmp) pos.set(c, Int32Array.from(arr));

  const bufA = new Int32Array(m + 1);
  const bufB = new Int32Array(m + 1);
  let prev = bufA;
  let cur = bufB;
  let prevTouched = [];
  const blocks = [];
  const stack = [[0, n, 0, m]];
  while (stack.length) {
    const [alo, ahi, blo, bhi] = stack.pop();
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    prevTouched = [];
    for (let i = alo; i < ahi; i += 1) {
      const idxs = pos.get(a.charCodeAt(i));
      const curTouched = [];
      if (idxs) {
        for (let t = 0; t < idxs.length; t += 1) {
          const j = idxs[t];
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j > 0 ? prev[j - 1] : 0) + 1;
          cur[j] = k;
          curTouched.push(j);
          if (k > bestsize) {
            besti = i - k + 1;
            bestj = j - k + 1;
            bestsize = k;
          }
        }
      }
      // старую строку гасим только по затронутым позициям
      for (let t = 0; t < prevTouched.length; t += 1) prev[prevTouched[t]] = 0;
      const tmp = prev;
      prev = cur;
      cur = tmp;
      prevTouched = curTouched;
    }
    for (let t = 0; t < prevTouched.length; t += 1) prev[prevTouched[t]] = 0;
    prevTouched = [];
    while (besti > alo && bestj > blo && a.charCodeAt(besti - 1) === b.charCodeAt(bestj - 1)) {
      besti -= 1;
      bestj -= 1;
      bestsize += 1;
    }
    while (
      besti + bestsize < ahi &&
      bestj + bestsize < bhi &&
      a.charCodeAt(besti + bestsize) === b.charCodeAt(bestj + bestsize)
    ) {
      bestsize += 1;
    }
    if (bestsize) {
      blocks.push([besti, bestj, bestsize]);
      stack.push([alo, besti, blo, bestj]);
      stack.push([besti + bestsize, ahi, bestj + bestsize, bhi]);
    }
  }
  blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged = [];
  let i1 = 0;
  let j1 = 0;
  let k1 = 0;
  for (const [i2, j2, k2] of blocks) {
    if (i1 + k1 === i2 && j1 + k1 === j2) {
      k1 += k2;
    } else {
      if (k1) merged.push([i1, j1, k1]);
      i1 = i2;
      j1 = j2;
      k1 = k2;
    }
  }
  if (k1) merged.push([i1, j1, k1]);
  return merged;
}

function textSimilarity(a, b) {
  if (!a || !b) return 0;
  let m = 0;
  for (const [, , k] of smMatchingBlocks(a, b)) m += k;
  return (2 * m) / (a.length + b.length);
}

/** Симметричная схожесть: difflib.SequenceMatcher несимметричен (порядок
 *  аргументов менял ratio с 0.602 на 0.590 на одной и той же паре). Гейт
 *  берёт максимум из двух направлений — так пара не проскочит по случайному
 *  направлению, и цифра совпадает с любой проверкой difflib. */
function textSimilaritySym(a, b) {
  if (!a || !b) return 0;
  return Math.max(textSimilarity(a, b), textSimilarity(b, a));
}

/** Уже принятые тексты батча «город × категория × месяц» (ключ — язык):
 *  гейт уникальности сравнивает новую страницу со ВСЕМ набором своего языка
 *  (ТЗ, критерий 5: max схожесть ≤ 0.60 по всему набору). */
const CATMONTH_TEXTS = new Map();
const CATMONTH_SIM_LIMIT = 0.6;

/** Манифест гистерезиса набора «город × категория × месяц»: ключи
 *  path|cat|month → {ru, en, since}. Живёт в репозитории (его коммитит CI),
 *  чтобы набор страниц не зависел от порядка обхода и дневных колебаний
 *  данных между сборками. Нет файла/битый — набор определяем заново. */
const CATMONTH_MANIFEST_FILE = join(ROOT, 'scripts/data/catmonth-ready.json');
function readCatMonthManifest() {
  try {
    const j = JSON.parse(readFileSync(CATMONTH_MANIFEST_FILE, 'utf8'));
    if (j && typeof j === 'object' && j.items && typeof j.items === 'object') return j;
  } catch {
    /* первого прогона файла нет — это норма */
  }
  return { generated_at: '', items: {} };
}

/** События ячейки (город × категория) в окне месяца; EN — только с EN-версией. */
function catMonthEvents(allEvents, cityPath, catId, monthKey, lang = 'ru') {
  const w = monthWindow(monthKey);
  if (!w) return [];
  const en = lang === 'en';
  return (allEvents || [])
    .filter((ev) => {
      if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string' || !ev.title) return false;
      const crumb = cityCrumb(ev.city);
      // Строго по пути крошки (как buildCategoryCells): агрегат cyprus — это
      // города БЕЗ своей посадочной (Ая-Напа, Фамагуста, Паралимни, Дериния…),
      // а не все кипрские города (у Никосии/Лимасола/Ларнаки/Пафоса свои страницы).
      if (crumb?.path !== cityPath) return false;
      if (ev.category_id !== catId) return false;
      const next = nextOccurrenceDate(ev, TODAY_ISO);
      if (!next || next < w.start || next > w.end) return false;
      if (en && !eventHasEn(ev)) return false;
      return true;
    })
    .sort((a, b) => {
      const da = String(nextOccurrenceDate(a, TODAY_ISO) ?? '');
      const db = String(nextOccurrenceDate(b, TODAY_ISO) ?? '');
      return da.localeCompare(db) || String(a.id).localeCompare(String(b.id));
    })
    .map((ev) => ({ ev, date: String(nextOccurrenceDate(ev, TODAY_ISO) ?? '') }));
}

/** h1: «Вечеринки на Бали в январе 2027» / «Parties in Bali in January 2027» */
function catMonthH1(cat, path, lang, monthKey) {
  return lang === 'en'
    ? `${cat.name_en} in ${CAT_CITY_NAME_EN[path]} in ${monthLabel(monthKey, 'en')}`
    : `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]} в ${monthLabel(monthKey, 'ru', 'prep')}`;
}

/** title: полный суффикс; если > 70 знаков — короткий («: афиша | MyPins»). */
function catMonthTitle(cat, path, lang, monthKey) {
  const h1 = catMonthH1(cat, path, lang, monthKey);
  // EN: длинные h1 («Meetups & Networking in Nha Trang in January 2027») с
  // хвостом «: what's on | MyPins» вылезали за 70 знаков — короткие варианты.
  if (lang === 'en') {
    const full = `${h1}: what's on | MyPins`;
    if (catEscLen(full) <= 70) return full;
    const short = `${h1} | MyPins`;
    if (catEscLen(short) <= 70) return short;
    return `${catShortName(h1, 56)} | MyPins`;
  }
  const full = `${h1}: афиша и куда сходить | MyPins`;
  if (catEscLen(full) <= 70) return full;
  return `${h1}: афиша | MyPins`;
}

/** description 140–160: факты ячейки за месяц (число, площадки) + добивка. */
function catMonthDescription(cat, path, lang, f, monthKey) {
  const en = lang === 'en';
  const month = monthLabel(monthKey, en ? 'en' : 'ru', en ? 'plain' : 'prep');
  const head = en
    ? `${cat.name_en} in ${CAT_CITY_NAME_EN[path]} in ${month}: ${catEventsWord(f.count, 'en')}`
    : `${cat.name_ru} ${CAT_CITY_WHERE_RU[path]} в ${month}: ${catEventsWord(f.count, 'ru')}`;
  const venues = f.venues.length
    ? en
      ? ` Venues: ${f.venues.join(', ')}.`
      : ` Площадки: ${f.venues.join(', ')}.`
    : en
      ? ' The venue is shown on each card.'
      : ' Площадка указана в карточке события.';
  const lead = `${head}${en ? ' with dates, venues and prices.' : ' с датами, площадками и ценами.'}${venues}`;
  return catFitDescription(
    lead,
    en ? CAT_DESC_TAILS_EN : CAT_DESC_TAILS_RU,
    en ? CAT_DESC_FILL_EN : CAT_DESC_FILL_RU,
  );
}

/** Даты месяца кратко: «5 января, 12 января» / «January 5, January 12» (до 5). */
function catMonthDatesText(dates, lang) {
  const out = (dates || []).filter(Boolean).slice(0, 5).map((d) => catDay(d, lang));
  return out.join(', ');
}

/** Расписание месяца по неделям: «1-я — 1 событие, 2-я — 2, …» (уникализирует
 *  страницы разных месяцев одной ячейки — difflib ≤ 0.60). */
function catMonthWeeksText(dates, lang) {
  const counts = [0, 0, 0, 0, 0];
  for (const d of dates || []) {
    const m = /^\d{4}-\d{2}-(\d{2})/.exec(String(d));
    if (!m) continue;
    const wk = Math.min(4, Math.floor((Number(m[1]) - 1) / 7));
    counts[wk] += 1;
  }
  return counts;
}

/** Семя месяца ячейки — варианты фраз выбираются по нему (hash path|cat|monthKey),
 *  чтобы страницы разных месяцев одной ячейки не совпадали дословно (difflib ≤ 0.60). */
function catMonthSeed(path, catId, monthKey) {
  let h = 0;
  for (const ch of `${path}|${catId}|${monthKey}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Интро месяца: свои фразы (3 варианта по семени месяца) + факты ячейки +
 *  расписание по неделям и даты месяца. ЗЕРКАЛО categoryMonthIntro (SPA). */
function catMonthIntro(cat, path, lang, f, monthKey, list, totalCount, dates = []) {
  const en = lang === 'en';
  const seed = catMonthSeed(path, cat.id, monthKey);
  const v = (k) => cellVariant(seed, k);
  const name = en ? cat.name_en : cat.name_ru;
  const where = en ? `in ${CAT_CITY_NAME_EN[path]}` : CAT_CITY_WHERE_RU[path];
  const month = monthLabel(monthKey, lang, en ? 'plain' : 'prep');
  const n = f.count;
  const capFirst = (x) => (x ? x.charAt(0).toUpperCase() + x.slice(1) : x);
  const parts = [];
  // Число событий ячейки — короткая фраза, без повторов «даты, площадки и цены»
  // (площадки/даты дальше идут отдельными предложениями).
  if (en) {
    parts.push(
      [
        `${catEventsWord(n, 'en')} ${where} in ${month}.`,
        `What is on ${where} in ${month}: ${name}, ${catEventsWord(n, 'en')}.`,
        `The ${month} ${name} listing ${where}: ${catEventsWord(n, 'en')}.`,
      ][v(0)],
    );
  } else {
    parts.push(
      [
        `${capFirst(name)} ${where} в ${month}: ${catEventsWord(n, 'ru')}.`,
        `Афиша в ${month}: ${name} ${where} — ${catEventsWord(n, 'ru')}.`,
        `Что посмотреть ${where} в ${month}: ${name}, ${catEventsWord(n, 'ru')}.`,
      ][v(0)],
    );
  }
  const d1 = f.nearest ? catDay(f.nearest, lang) : '';
  const d2 = f.last ? catDay(f.last, lang) : '';
  if (d1) {
    const same = !d2 || d2 === d1;
    if (en) {
      parts.push(
        same
          ? [` All on ${d1}.`, ` The date is ${d1}.`, ` One date: ${d1}.`][v(1)]
          : [` From ${d1} to ${d2}.`, ` Dates span ${d1} – ${d2}.`, ` Runs ${d1} – ${d2}.`][v(1)],
      );
    } else {
      parts.push(
        same
          ? [` Все — ${d1}.`, ` Дата — ${d1}.`, ` Одна дата: ${d1}.`][v(1)]
          : [` Даты — с ${d1} по ${d2}.`, ` С ${d1} по ${d2}.`, ` Период: ${d1} – ${d2}.`][v(1)],
      );
    }
  }
  // Площадки/бесплатные/недели/серии — в абзаце «Главное о месяце» (catMonthGlance),
  // чтобы не дублировать одни и те же факты дважды.
  if (totalCount > list.length) {
    parts.push(
      en
        ? ` Showing the ${list.length} nearest of ${totalCount} events this month.`
        : ` Показаны ${list.length} ближайших из ${totalCount} событий месяца.`,
    );
  }
  return parts.join('');
}

function catMonthFaq(cat, path, lang, f, monthKey, dates = []) {
  const en = lang === 'en';
  const seed = catMonthSeed(path, cat.id, monthKey);
  const v = (k) => (seed + k * 7) % 4;
  const name = en ? cat.name_en : cat.name_ru;
  const where = catWhere(path, lang);
  const month = monthLabel(monthKey, lang, en ? 'plain' : 'prep');
  const ven = f.venues.length ? f.venues.join(', ') : '';
  // Два коротких вопроса (ТЗ 152/153): сколько событий и какие даты/площадки.
  // FAQPage в JSON-LD строится из этого же массива.
  if (en) {
    return [
      {
        q: [
          `How many ${name} events ${where} in ${month}?`,
          `How many ${name} events are listed for ${month}?`,
          `How many ${name} events can I find ${where} in ${month}?`,
          `How many ${name} events take place ${where} in ${month}?`,
        ][v(0)],
        a: `${catEventsWord(f.count, 'en')}.`,
      },
      {
        q: ['When and where?', 'What dates and venues?', 'Which days and places?', 'Where does it happen?'][v(1)],
        a: ven ? `Venues: ${ven}.` : 'See the event cards.',
      },
    ];
  }
  return [
    {
      q: [
        `Сколько событий ${name} ${where} в ${month}?`,
        `Что в программе ${where} в ${month}: ${name}?`,
        `Какая программа ${name} ${where} в ${month}?`,
        `Сколько ${name} ${where} в ${month}?`,
      ][v(0)],
      a: `${catEventsWord(f.count, 'ru')}.`,
    },
    {
      q: ['Когда и где?', 'Какие даты и площадки?', 'На какие числа и куда идти?', 'Где это проходит?'][v(1)],
      a: ven ? `Площадки: ${ven}.` : 'Подробности — в карточках событий.',
    },
  ];
}

/** Абзац «Главное о <месяце>» / «<Month> at a glance»: месячно-специфичные
 *  факты ячейки — число событий, период, площадки, бесплатные/платные, недели
 *  месяца, повторяющиеся серии с числом дат. Только данные ячейки.
 *  ЗЕРКАЛО monthGlance (SPA). */
function catMonthGlance(lang, monthKey, items, f, cityPath, catId) {
  const en = lang === 'en';
  // Вариант формулировок и порядок реплик: база — хеш ячейки (path|cat), месяц
  // сдвигает вариант. Разные ячейки одного месяца и соседние месяцы одной
  // ячейки получают разные формулировки (гейт 0.60 в обе стороны), факты те же.
  // ЗЕРКАЛО monthGlance (SPA).
  const mIdx = Math.max(0, MONTHS_EN_LOWER.indexOf(String(monthKey).split('-')[0]));
  // Вариант формулировки — свой для КАЖДОГО предложения: индекс берётся из
  // битов хеша ячейки (path|cat) + номер месяца. Тогда две разные ячейки
  // совпадают разве что в одном предложении из семи, а у jan/feb одной
  // ячейки формулировки разные во всех (гейт 0.60 в обе стороны).
  const cellHash = catMonthSeed(cityPath, catId, '');
  const vsel = (k) => ((cellHash >>> (k * 3)) + mIdx) % 4;
  const dates = items.map((it) => it.date).filter(Boolean).sort();
  const first = dates[0] || '';
  const last = dates[dates.length - 1] || '';
  const n = items.length;
  const weeks = catMonthWeeksText(dates, lang);
  const weekDates = [[], [], [], [], []];
  for (const d of dates) {
    const m = /^\d{4}-(\d{2})-(\d{2})/.exec(String(d));
    if (!m) continue;
    weekDates[Math.min(4, Math.floor((Number(m[2]) - 1) / 7))].push(catShortDay(d, lang));
  }
  // Недели — только счётчиками (ТЗ 1904): перечисление дат по неделям давало
  // у двух 4-событийных ячеек на 4 вторниках общий блок 91 знак → 0.654.
  // Даты месяца уже есть в «Период» и «Серии»; здесь — распределение.
  const wkNums = weeks.map((n) => String(n));
  // Время начала (реальные данные): у ячеек с одинаковыми датами/числом событий
  // разные часы дают своё (09:00 у выставок, 18:15 у мастер-классов) — ТЗ 1904.
  const timeMap = new Map();
  for (const { ev } of items) {
    const t = typeof ev.start_time === 'string' ? ev.start_time.slice(0, 5) : '';
    if (/^\d{2}:\d{2}$/.test(t)) timeMap.set(t, (timeMap.get(t) || 0) + 1);
  }
  const timeList = [...timeMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const timeTxt = timeList.length > 1 ? timeList.map(([t, c]) => `${t} (${c})`).join(', ') : timeList[0]?.[0] || '';
  const S = {};
  if (en) {
    S.count = [`Events: ${n}.`, `${n} events in the month.`, `Total: ${n} events.`, `The month has ${n} events.`][vsel(1)];
    if (first) {
      S.dates =
        first === last
          ? [`Date: ${catDay(first, 'en')}.`, `Only date: ${catDay(first, 'en')}.`, `It all happens on ${catDay(first, 'en')}.`, `Single date: ${catDay(first, 'en')}.`][vsel(2)]
          : [`Dates: ${catDay(first, 'en')} – ${catDay(last, 'en')}.`, `Runs from ${catDay(first, 'en')} to ${catDay(last, 'en')}.`, `From ${catDay(first, 'en')} until ${catDay(last, 'en')}.`, `The window is ${catDay(first, 'en')} – ${catDay(last, 'en')}.`][vsel(2)];
    }
    if (f.venues.length) S.venues = [`Venues: ${f.venues.join(', ')}.`, `Where: ${f.venues.join(', ')}.`, `Places: ${f.venues.join(', ')}.`, `Happening at: ${f.venues.join(', ')}.`][vsel(3)];
    S.free = [`Free: ${f.freeCount}, ticketed: ${n - f.freeCount}.`, `Free entry: ${f.freeCount}; paid: ${n - f.freeCount}.`, `Prices: ${f.freeCount} free, ${n - f.freeCount} ticketed.`, `No charge for ${f.freeCount}; ${n - f.freeCount} ticketed.`][vsel(4)];
    S.weeks = [
      `By week: ${wkNums.join(', ')}.`,
      `Week counts: ${wkNums.join('/')}.`,
      `Per week (5 weeks): ${wkNums.join(' ')}.`,
      `Spread by week: ${wkNums.map((v, i) => `w${i + 1}:${v}`).join(' ')}.`,
    ][vsel(5)];
    if (timeTxt) S.times = [`Start: ${timeTxt}.`, `Starts at ${timeTxt}.`, `Time: ${timeTxt}.`, `Kick-off: ${timeTxt}.`][vsel(10)];
  } else {
    S.count = [`Событий: ${n}.`, `Всего ${catEventsWord(n, 'ru')}.`, `В месяце ${catEventsWord(n, 'ru')}.`, `Насчитали ${catEventsWord(n, 'ru')}.`][vsel(1)];
    if (first) {
      S.dates =
        first === last
          ? [`Дата: ${catDay(first, 'ru')}.`, `Единственная дата: ${catDay(first, 'ru')}.`, `Всё проходит ${catDay(first, 'ru')}.`, `Одна дата: ${catDay(first, 'ru')}.`][vsel(2)]
          : [`Период: ${catDay(first, 'ru')} – ${catDay(last, 'ru')}.`, `Даты: с ${catDay(first, 'ru')} по ${catDay(last, 'ru')}.`, `С ${catDay(first, 'ru')} до ${catDay(last, 'ru')}.`, `Длится с ${catDay(first, 'ru')} по ${catDay(last, 'ru')}.`][vsel(2)];
    }
    if (f.venues.length) S.venues = [`Площадки: ${f.venues.join(', ')}.`, `Где: ${f.venues.join(', ')}.`, `Локации: ${f.venues.join(', ')}.`, `Проводят: ${f.venues.join(', ')}.`][vsel(3)];
    S.free = [
      `Бесплатных: ${f.freeCount}, платных: ${n - f.freeCount}.`,
      `Вход свободный у ${f.freeCount}, по билетам — ${n - f.freeCount}.`,
      `Цены: ${f.freeCount} бесплатных, ${n - f.freeCount} платных.`,
      `Свободный вход у ${f.freeCount}, билеты — ${n - f.freeCount}.`,
    ][vsel(4)];
    S.weeks = [
      `По неделям: ${wkNums.join(', ')}.`,
      `Числа по неделям: ${wkNums.join('/')}.`,
      `Недели (5): ${wkNums.join(' ')}.`,
      `Расклад по неделям: ${wkNums.map((v, i) => `н${i + 1}:${v}`).join(' ')}.`,
    ][vsel(5)];
    if (timeTxt) S.times = [`Начало: ${timeTxt}.`, `Старт: ${timeTxt}.`, `Время: ${timeTxt}.`, `Начало в ${timeTxt}.`][vsel(10)];
  }
  // Повторяющиеся серии: одна серия может идти несколькими записями (разные id
  // с тем же названием) — группируем по нормализованному названию и копим даты.
  // Дни недели серии — в тексте (ТЗ 1904): «по понедельникам» / «Mondays».
  const WDFullRu = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
  const WDFullEn = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const WDPlRu = ['понедельникам', 'вторникам', 'средам', 'четвергам', 'пятницам', 'субботам', 'воскресеньям'];
  const wdOf = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return -1;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
    return (d + 6) % 7;
  };
  const byId = new Map();
  for (const { ev, date } of items) {
    const name = en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '';
    const key = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!key) continue;
    let cur = byId.get(key);
    if (!cur) {
      cur = { n: 0, name: catShortName(name, 44), dates: [], wds: new Set() };
      byId.set(key, cur);
    }
    cur.n += 1;
    if (date) {
      cur.dates.push(catShortDay(date, lang));
      const w = wdOf(date);
      if (w >= 0) cur.wds.add(w);
    }
  }
  const wdText = (wds) => {
    const a = [...wds].sort((x, y) => x - y);
    if (!a.length) return '';
    if (en) {
      if (a.length === 1) {
        const W = WDFullEn[a[0]];
        return [`, on ${W}s`, `, every ${W}`, `, ${W}s`, `, weekly on ${W}`][vsel(9)];
      }
      return `, days: ${a.map((i) => WDFullEn[i].slice(0, 3)).join(', ')}`;
    }
    if (a.length === 1) {
      const P = WDPlRu[a[0]];
      return [`, по ${P}`, `, регулярно по ${P}`, `, еженедельно по ${P}`, `, каждую неделю по ${P}`][vsel(9)];
    }
    return `, дни недели: ${a.map((i) => WDFullRu[i]).join(', ')}`;
  };
  const series = [...byId.values()]
    .filter((r) => r.n >= 2)
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .slice(0, 5);
  if (series.length) {
    S.series =
      en
        ? [`Series: `, `Repeating series: `, `Recurring: `, `Dates of the series: `][vsel(6)] +
          series.map((r) => `“${r.name}” — ${r.n} dates${wdText(r.wds)}`).join('; ') + '.'
        : [`Серии: `, `Повторяющиеся серии: `, `Регулярные события: `, `Даты серий: `][vsel(6)] +
          series
            .map((r) => `«${r.name}» — ${r.n} ${catPluralRu(r.n, ['дата', 'даты', 'дат'])}${wdText(r.wds)}`)
            .join('; ') + '.';
  }
  const wnd = monthWindow(monthKey);
  if (wnd) {
    const daysInMonth = Number(String(wnd.end).slice(8, 10));
    const daySet = new Set(dates.map((x) => String(x).slice(0, 10)));
    S.days = en
      ? [`Days with events: ${daySet.size} of ${daysInMonth}.`, `Events fall on ${daySet.size} days of ${daysInMonth}.`, `Active days: ${daySet.size} out of ${daysInMonth}.`, `There are events on ${daySet.size} days of ${daysInMonth}.`][vsel(7)]
      : [`Дней с событиями: ${daySet.size} из ${daysInMonth}.`, `События идут ${daySet.size} ${catPluralRu(daySet.size, ['день', 'дня', 'дней'])} из ${daysInMonth}.`, `Активных дней: ${daySet.size} из ${daysInMonth}.`, `Задействовано ${daySet.size} ${catPluralRu(daySet.size, ['день', 'дня', 'дней'])} из ${daysInMonth}.`][vsel(7)];
  }
  const ov = vsel(8);
  const order =
    ov === 0
      ? ['count', 'dates', 'times', 'venues', 'free', 'weeks', 'series', 'days']
      : ov === 1
        ? ['count', 'venues', 'free', 'weeks', 'series', 'days', 'times', 'dates']
        : ov === 2
          ? ['count', 'dates', 'weeks', 'times', 'venues', 'free', 'series', 'days']
          : ['count', 'dates', 'free', 'times', 'weeks', 'venues', 'series', 'days'];
  return order.map((k) => S[k]).filter(Boolean).join(' ');
}

/** Крошка «Главная › Город › Категория › Месяц год» (категория — ссылка). */
function catMonthCrumbChain({ path, cat, lang, monthKey, url }) {
  const en = lang === 'en';
  const catName = en ? cat.name_en : cat.name_ru;
  const catHref = `${en ? '/en' : ''}/${path}/${cat.id}/`;
  const base = pageCrumbChain({
    path,
    lang,
    last: catName,
    lastItem: `${SITE_URL}${catHref}`,
    cityIsLink: true,
  });
  const withCatLink = base.map((c, i) => (i === base.length - 1 ? { ...c, href: catHref } : c));
  return [
    ...withCatLink,
    { name: monthLabel(monthKey, lang, en ? 'plain' : 'cap'), href: null, item: url },
  ];
}

/** Ключ названия для группировки серий (нормализованный). */
function cmSeriesKey(t) {
  return String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Названия, которые в этой ячейке (город × категория × язык) встречаются
 *  в ≥2 месяцах горизонта: это повторяющиеся события, их описание в списке не
 *  печатаем (как у серий внутри месяца) — иначе один и тот же фрагмент шёл и
 *  в январской, и в февральской странице (0.617 у nicosia|exhibition EN).
 *  ЗЕРКАЛО CityCategoryMonth.tsx (crossTitles). */
const CM_CROSS_CACHE = new Map();
function catMonthCrossTitles(events, cityPath, catId, lang) {
  const ck = `${cityPath}|${catId}|${lang}`;
  if (CM_CROSS_CACHE.has(ck)) return CM_CROSS_CACHE.get(ck);
  const seen = new Map();
  for (const mk of catMonthKeys()) {
    for (const { ev } of catMonthEvents(events, cityPath, catId, mk, lang)) {
      const t = lang === 'en' ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '';
      const k = cmSeriesKey(t);
      if (!k) continue;
      const s = seen.get(k) || new Set();
      s.add(mk);
      seen.set(k, s);
    }
  }
  const out = new Set();
  for (const [k, s] of seen) if (s.size >= 2) out.add(k);
  CM_CROSS_CACHE.set(ck, out);
  return out;
}

/** Видимый блок #seo-catmonth-block. */
function catMonthPageHtml({ cityPath, cat, lang, monthKey, items, total, crossTitles }) {
  const en = lang === 'en';
  const list = items.slice(0, CATMONTH_LIST_LIMIT);
  const totalCount = Number.isFinite(total) ? total : items.length;
  const truncated = totalCount > list.length;
  const f = catCellFacts(items, lang);
  const catName = en ? cat.name_en : cat.name_ru;
  const loc = en ? CAT_CITY_NAME_EN[cityPath] || cityPath : CITY_NAME_RU_LOCATIVE[cityPath];
  const url = `${SITE_URL}${en ? '/en' : ''}/${cityPath}/${cat.id}/${monthKey}/`;
  const catHref = `${en ? '/en' : ''}/${cityPath}/${cat.id}/`;
  const hubHref = `${en ? '/en' : ''}/${cityPath}/`;
  const monthHref = `${en ? '/en' : ''}/${cityPath}/${monthKey}/`;
  const monthText = monthLabel(monthKey, en ? 'en' : 'ru', en ? 'plain' : 'prep');
  const crumbChain = catMonthCrumbChain({ path: cityPath, cat, lang, monthKey, url });
  const cmDates = [...new Set(items.map((i) => i.date).filter(Boolean))].sort();
  const faq = catMonthFaq(cat, cityPath, lang, f, monthKey, cmDates);
  const faqHtml = faq
    .map((q) => `    <details><summary>${esc(q.q)}</summary><p>${esc(q.a)}</p></details>`)
    .join('\n');
  // Описание в списке печатается один раз на уникальное событие (ТЗ 156):
  // у повторов серии (одно название идёт в месяце несколько раз — в том числе
  // отдельными записями с разными id) и у того же текста описания — только
  // дата/время, название, цена и площадка. Название серии и число дат — в
  // «Главном о месяце» (Серии:).
  const seriesNorm = (t) =>
    String(t ?? '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const cellTitleCount = new Map();
  for (const { ev } of items) {
    const t = en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '';
    const k = seriesNorm(t);
    if (k) cellTitleCount.set(k, (cellTitleCount.get(k) || 0) + 1);
  }
  const descSeen = new Set();
  // Повторы серии (ТЗ 1904): первое вхождение серии в списке — как обычно
  // (дата/время — название-ссылка — цена — площадка), второе и далее — только
  // дата/время (ссылка на событие — сама дата) и площадка, без названия,
  // цены и описания: одинаковые названия серий у январской и февральской
  // страниц давали схожесть 0.605 > 0.60.
  const seriesSeen = new Set();
  const rows = list.map(({ ev, date }) => {
    const slug = eventSlug(ev, en ? 'en' : 'ru');
    const href = `${en ? '/en' : ''}/event/${ev.id}/${slug}/`;
    const name = en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '';
    const price = ev.price != null ? Number(ev.price) : null;
    const currency =
      typeof ev.currency === 'string' && ev.currency ? ev.currency.toUpperCase() : '';
    let priceText = '';
    if (price != null && price > 0) priceText = currency ? `${price} ${currency}` : String(price);
    else if (Boolean(ev.donation)) priceText = en ? 'Donation' : 'Донат';
    else if (price === 0) priceText = en ? 'Free' : 'Бесплатно';
    // Реальные данные события в строке списка (ТЗ 152/153): площадка и
    // фрагмент описания (до 180 знаков) — уникальность страницы держится на
    // данных, а не на шаблоне. ЗЕРКАЛО CityCategoryMonth.tsx (тот же порядок:
    // дата — ссылка — цена — площадка — описание).
    const rawDesc = en
      ? ev.description_en || ev.description || ''
      : ev.description_ru || ev.description || '';
    // Ключ дедупа — уже обрезанный текст: у двух описаний, различающихся после
    // 240-го знака, на странице был бы один и тот же фрагмент дважды.
    const descKey = catShortText(rawDesc, CATMONTH_DESC_CHARS);
    const titleKey = seriesNorm(name);
    const crossMonth = Boolean(crossTitles && crossTitles.has(titleKey));
    const isSeries = (cellTitleCount.get(titleKey) || 0) >= 2 || crossMonth;
    const seriesRepeat = isSeries && seriesSeen.has(titleKey);
    if (isSeries) seriesSeen.add(titleKey);
    const linkName = name;
    // Описание: у серии внутри месяца — один раз (первое вхождение), у повторов
    // серии — никогда; у названий, встречающихся в другом месяце горизонта
    // (crossMonth) — тоже никогда, иначе один текст идёт в двух страницах.
    const firstOccurrence =
      !crossMonth && !seriesRepeat && !descSeen.has(String(ev.id)) && (!descKey || !descSeen.has('t:' + descKey));
    if (firstOccurrence) {
      descSeen.add(String(ev.id));
      if (descKey) descSeen.add('t:' + descKey);
    }
    const descText = firstOccurrence ? descKey : '';
    const venue = catVenueOf(ev, lang);
    // Время начала (ЧЧ:ММ) — в той же <time>, что и дата: строка «5 января
    // 2027, 20:00 — Название — …» (ЗЕРКАЛО CityCategoryMonth.tsx).
    const startTime = typeof ev.start_time === 'string' ? ev.start_time.slice(0, 5) : '';
    const parts = [];
    if (date) {
      const dateText = `${catShortDay(date, lang)}${startTime ? `, ${startTime}` : ''}`;
      const timeHtml = `<time datetime="${esc(date)}">${esc(dateText)}</time>`;
      parts.push(seriesRepeat ? `<a href="${esc(href)}">${timeHtml}</a>` : timeHtml);
    } else if (seriesRepeat && name) {
      parts.push(`<a href="${esc(href)}">${esc(catShortName(name, 44))}</a>`);
    }
    if (!seriesRepeat && name) parts.push(`<a href="${esc(href)}">${esc(linkName)}</a>`);
    if (!seriesRepeat && priceText) parts.push(`<span>${esc(priceText)}</span>`);
    if (venue) parts.push(`<span>${esc(venue)}</span>`);
    if (!seriesRepeat && descText) parts.push(`<span class="seo-catmonth-desc">${esc(descText)}</span>`);
    return `    <li>${parts.join(' — ')}</li>`;
  });
  const lines = [
    '<div id="seo-catmonth-block">',
    crumbNavHtml(crumbChain, en ? 'Breadcrumbs' : 'Хлебные крошки'),
    `  <h1>${esc(catMonthH1(cat, cityPath, lang, monthKey))}</h1>`,
    `  <p>${esc(catMonthIntro(cat, cityPath, lang, f, monthKey, list, totalCount, cmDates))}</p>`,
    introOpenButtonHtml(DATE_OPEN_TEXT[en ? 'en' : 'ru']),
    `  <h2>${esc(en ? `Events: ${catName}, ${monthText}` : `События: ${catName} в ${monthText}`)}</h2>`,
    '  <ul>',
    ...rows,
    '  </ul>',
  ];
  // «Главное о месяце» — ВСЕМ ячейкам (ТЗ 1904): абзац с фактами месяца
  // (число, период, площадки, бесплатные/платные, недели, серии, дни) даёт
  // странице уникальность против соседнего месяца той же ячейки. Раньше был
  // только у ячеек ≤6 событий — крупные ячейки расходились гейтом 0.60
  // (nicosia|exhibition jan↔feb 0.634).
  lines.push(
    `  <h2>${esc(en ? `${monthLabel(monthKey, 'en')} at a glance` : `Главное о ${monthLabel(monthKey, 'ru', 'prep')}`)}</h2>`,
    `  <p class="seo-catmonth-glance">${esc(catMonthGlance(lang, monthKey, items, f, cityPath, cat.id))}</p>`,
  );
  if (truncated) {
    lines.push(
      `  <p class="seo-catmonth-more">${
        en
          ? `The remaining ${totalCount - list.length} of ${totalCount} events are on the city map:`
          : `Остальные ${totalCount - list.length} из ${totalCount} событий — на карте города:`
      } <a href="${esc(hubHref)}">${esc(en ? `all events in ${loc}` : `все события ${loc}`)}</a></p>`,
    );
  }
  lines.push(
    `  <p class="seo-catmonth-links"><a href="${esc(catHref)}">${esc(
      `${catName} ${loc}`,
    )}</a> · <a href="${esc(`${en ? '/en' : ''}/${cityPath}/${monthKey}/`)}">${esc(
      en ? monthLabel(monthKey, 'en') : monthLabel(monthKey, 'ru', 'cap'),
    )}</a> · <a href="${esc(hubHref)}">${esc(
      en ? `All events in ${loc}` : `Все события ${loc}`,
    )}</a></p>`,
    '  <section class="seo-catmonth-faq">',
    faqHtml,
    '  </section>',
    `  <script>${introOpenBoot('seo-catmonth-block')}</script>`,
    '</div>',
    '',
  );
  return { html: lines.join('\n'), faq };
}

/** JSON-LD страницы «город × категория × месяц»: @graph [CollectionPage,
 *  ItemList (список на странице), BreadcrumbList из 5 звеньев, FAQPage]. */
function catMonthJsonLd({ cityPath, cat, lang, monthKey, items, total, url, name, description, faq }) {
  const en = lang === 'en';
  const catName = en ? cat.name_en : cat.name_ru;
  const totalCount = Number.isFinite(total) ? total : items.length;
  const graph = [
    {
      '@type': 'CollectionPage',
      url,
      name,
      description,
      inLanguage: en ? 'en' : 'ru',
      isPartOf: {
        '@type': 'WebSite',
        name: 'MyPins',
        url: `${SITE_URL}${en ? '/en' : ''}/`,
      },
    },
    {
      '@type': 'ItemList',
      numberOfItems: items.length,
      itemListOrder: 'https://schema.org/ItemListOrderAscending',
      itemListElement: items.map(({ ev }, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '',
        url: `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`,
      })),
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: crumbLdItems(
        catMonthCrumbChain({ path: cityPath, cat, lang, monthKey, url }),
      ),
    },
    {
      '@type': 'FAQPage',
      mainEntity: (faq || []).map((q) => ({
        '@type': 'Question',
        name: q.q,
        acceptedAnswer: { '@type': 'Answer', text: q.a },
      })),
    },
  ];
  return { '@context': 'https://schema.org', '@graph': graph };
}

// --- Главный ход ---



/**
 * Гард внутренних ссылок статей блога.
 *
 * 14.11.2026 статья «События на Кипре» держала 8 ссылок на посадочные
 * /cyprus/party/, /cyprus/sport/, /cyprus/tour/, /cyprus/exhibition/ — гейт
 * MIN_CATEGORY_EVENTS=3 их не публикует, ссылки отдавали 404 (то же в EN).
 *
 * Правило: при сборке ссылка на внутренний путь, которого в этой сборке нет,
 * уводится на городской хаб того же языка (/cyprus/ → /en/cyprus/). Если и
 * хаба нет — ссылка снимается, текст остаётся. Работает по фактическим файлам
 * dist, поэтому покрывает любые статьи и любые внутренние ссылки, а не только
 * кипрские. Внешние ссылки и якоря не трогаем.
 *
 * Карта переписываний уходит в dist/data/article-link-map.json — её читает SPA
 * (src/pages/Blog.tsx), иначе рендер в браузере разошёлся бы со статикой.
 */
function fixArticleLinks() {
  const map = new Map();
  const pageExists = (href) => {
    let rel = String(href).replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0];
    if (!rel.startsWith('/')) return true;
    if (rel.endsWith('/')) rel += 'index.html';
    else if (!/\.[a-z0-9]+$/i.test(rel)) rel += '/index.html';
    return existsSync(join(DIST, rel));
  };
  const resolve = (href, lang) => {
    if (!href.startsWith('/')) return href; // внешние и якоря
    if (pageExists(href)) return href;
    const seg = href.split(/[?#]/)[0].split('/').filter(Boolean);
    const en = lang === 'en';
    const city = en ? seg[1] : seg[0];
    if (city) {
      const hub = en ? `/en/${city}/` : `/${city}/`;
      if (pageExists(hub)) return hub;
    }
    return null;
  };
  const files = [];
  for (const dir of ['blog', 'en/blog']) {
    const root = join(DIST, dir);
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const file = name === 'index.html' ? join(root, name) : join(root, name, 'index.html');
      if (existsSync(file)) files.push(file);
    }
  }
  let rewritten = 0;
  let removed = 0;
  for (const file of files) {
    const lang = file.split(/[\\/]/).includes('en') ? 'en' : 'ru';
    const html = readFileSync(file, 'utf8');
    const next = html.replace(/<a href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g, (whole, href, attrs, label) => {
      const target = resolve(href, lang);
      if (target === href) return whole;
      map.set(href, target);
      if (target) {
        rewritten += 1;
        return `<a href="${target}"${attrs}>${label}</a>`;
      }
      removed += 1;
      return label;
    });
    if (next !== html) writeFileSync(file, next);
  }
  const payload = { generated_at: new Date().toISOString(), links: Object.fromEntries(map) };
  writeFileSync(join(DIST, 'data/article-link-map.json'), JSON.stringify(payload));
  try {
    writeFileSync(join(ROOT, 'public/data/article-link-map.json'), JSON.stringify(payload));
  } catch {
    /* public/data нет — не критично */
  }
  console.log(`  ссылки статей: переписано ${rewritten}, снято ${removed}`);
}

// --- Посадочные «город × месяц» (Фаза 4, батч 2; §4.1.7/§4.2) ------------
// Слаг месяца английский и одинаковый для RU/EN (november-2026), заголовок и
// текст — на языке страницы. Горизонт публикации: текущий месяц и два
// следующих; гейт ≥3 события города с ближайшим вхождением в этом месяце.
// Прошедшие месяцы и ячейки <3 не публикуются вовсе (URL отдаёт 404).
const MONTH_MIN_EVENTS = 3;
const MONTH_LIST_LIMIT = 50;
const MONTH_HORIZON = 3;
// Окно алиасов для завершившихся месяцев: страница месяца, который уже
// прошёл, отдаёт 200 с canonical на хаб, а не 404 — иначе Google получит 404
// на URL, которые сам же получил в индекс (и IndexNow их рассылает).
// Окно — ровно один предыдущий месяц: так с 1 декабря ноябрьские адреса
// остаются живыми, а более старые (сентябрь и раньше, они никогда не
// публиковались) по-прежнему отдают 404 — это и проверяет приёмка.
const PAST_MONTH_ALIAS_WINDOW = 1;
const MONTHS_EN_LOWER = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const RU_MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];
// «в ноябре 2026»
const RU_MONTHS_PREP = [
  'январе', 'феврале', 'марте', 'апреле', 'мае', 'июне',
  'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре',
];
/** Города → опубликованные месячные слаг-ключи (для перелинковки с хаба). */
const MONTH_READY = new Map();

function monthKeyOf(year, monthIdx0) {
  return `${MONTHS_EN_LOWER[monthIdx0]}-${year}`;
}

/** Список месяцев горизонта: текущий и два следующих (UTC). */
function monthHorizonKeys() {
  const [y, m] = TODAY_ISO.split('-').map(Number);
  const out = [];
  for (let i = 0; i < MONTH_HORIZON; i += 1) {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    out.push(monthKeyOf(d.getUTCFullYear(), d.getUTCMonth()));
  }
  return out;
}

/** Ключи завершившихся месяцев в окне алиасов (3 назад, от старого к новому). */
function monthPastKeys() {
  const [y, m] = TODAY_ISO.split('-').map(Number);
  const out = [];
  for (let i = PAST_MONTH_ALIAS_WINDOW; i >= 1; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(monthKeyOf(d.getUTCFullYear(), d.getUTCMonth()));
  }
  return out;
}

/** Границы месяца по ключу: { year, idx0, start: 'YYYY-MM-01', end: 'YYYY-MM-DD' }. */
function monthWindow(monthKey) {
  const m = /^([a-z]+)-(\d{4})$/.exec(String(monthKey));
  if (!m) return null;
  const idx0 = MONTHS_EN_LOWER.indexOf(m[1]);
  if (idx0 < 0) return null;
  const year = Number(m[2]);
  const start = `${year}-${String(idx0 + 1).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(year, idx0 + 1, 0)).getUTCDate();
  const end = `${year}-${String(idx0 + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { year, idx0, start, end };
}

/** Подпись месяца: RU «ноябрь 2026» / «Ноябрь 2026», EN «November 2026». */
function monthLabel(monthKey, lang = 'ru', mode = 'plain') {
  const w = monthWindow(monthKey);
  if (!w) return monthKey;
  if (lang === 'en') return `${EN_MONTHS_FULL[w.idx0]} ${w.year}`;
  // mode: 'plain' — «ноябрь 2026», 'prep' — «ноябре 2026» (после «в»),
  // 'cap'/true — «Ноябрь 2026» (крошка). Раньше третий аргумент был boolean
  // cap, и monthLabel(..., 'prep') возвращал «Ноябрь».
  if (mode === 'prep') return `${RU_MONTHS_PREP[w.idx0]} ${w.year}`;
  if (mode === 'cap' || mode === true) return `${RU_MONTHS_NOM[w.idx0]} ${w.year}`;
  return `${RU_MONTHS_NOM[w.idx0].toLowerCase()} ${w.year}`;
}

/** События города, у которых ближайшее вхождение попадает в месяц. */
function monthCityEvents(allEvents, cityPath, monthKey, lang = 'ru') {
  const w = monthWindow(monthKey);
  if (!w) return [];
  const en = lang === 'en';
  return (allEvents || [])
    .filter((ev) => {
      if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string' || !ev.title) return false;
      const crumb = cityCrumb(ev.city);
      const sameCity =
        cityPath === 'cyprus' ? CYPRUS_PAGE_PATHS.has(crumb?.path) : crumb?.path === cityPath;
      if (!sameCity) return false;
      const next = nextOccurrenceDate(ev, TODAY_ISO);
      if (!next || next < w.start || next > w.end) return false;
      if (en && !eventHasEn(ev)) return false;
      return true;
    })
    .sort((a, b) => {
      const da = String(nextOccurrenceDate(a, TODAY_ISO));
      const db = String(nextOccurrenceDate(b, TODAY_ISO));
      return da.localeCompare(db) || String(a.id).localeCompare(String(b.id));
    });
}

/** Факты месяца для интро/описания: события, площадки, бесплатные, категории. */
function monthFacts(list, lang, cells, cityPath, catById) {
  const en = lang === 'en';
  const venues = [];
  for (const ev of list) {
    const short = String(placeLabel(ev.address, ev, lang) || '').split(',')[0].trim();
    if (short && !venues.includes(short)) venues.push(short);
    if (venues.length >= 4) break;
  }
  const free = list.filter((ev) => ev.price != null && Number(ev.price) === 0).length;
  const catIds = [...new Set(list.map((ev) => ev.category_id).filter(Boolean))];
  const catNames = catIds
    .map((id) => {
      const cat = catById?.get?.(id);
      return cat ? (en ? cat.name_en || cat.name_ru : cat.name_ru) : null;
    })
    .filter(Boolean)
    .slice(0, 3);
  const cellLinks = [...(cells?.values?.() ?? [])]
    .filter((cell) => cell.path === cityPath && catIds.includes(cell.cat.id) && (!en || cellHasEnPage(cell)))
    .slice(0, 6);
  return { venues, free, catNames, cellLinks };
}

/**
 * Интро месяца — только факты ячейки: сколько событий, какие даты (первое и
 * последнее), площадки, бесплатные, категории, сколько в первую неделю.
 * Фразы выбираются детерминированно по hash(город+месяц), поэтому соседние
 * ячейки не повторяют друг друга дословно (гайдлайн: уникальность ≥40%).
 */
function monthIntro(facts, list, monthKey, cityPath, lang, total) {
  const en = lang === 'en';
  // n — РЕАЛЬНОЕ число событий месяца (до среза до MONTH_LIST_LIMIT); список
  // на странице может быть короче — тогда ниже добавляем фразу о выборке.
  const totalCount = Number.isFinite(total) ? total : list.length;
  const label = monthLabel(monthKey, lang);
  const labelPrep = monthLabel(monthKey, lang, 'prep');
  const loc = en ? CAT_CITY_NAME_EN[cityPath] || cityPath : CITY_NAME_RU_LOCATIVE[cityPath];
  const n = totalCount;
  const dates = list.map((ev) => nextOccurrenceDate(ev, TODAY_ISO)).filter(Boolean).sort();
  const first = dates[0] || '';
  const last = dates[dates.length - 1] || '';
  const w = monthWindow(monthKey);
  const weekEnd = w ? addDaysIso(w.start, 6) : '';
  const firstWeek = dates.filter((d) => d <= weekEnd).length;
  const venues = facts.venues.join(', ');
  const cats = facts.catNames.join(', ');
  let hash = 0;
  for (const ch of `${cityPath}|${monthKey}`) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const variant = hash % 3;
  if (en) {
    const heads = [
      `${n} events are scheduled in ${loc} in ${label}.`,
      `The ${label} programme for ${loc} lists ${n} events.`,
      `${n} events are already announced in ${loc} for ${label}.`,
    ];
    const parts = [heads[variant]];
    if (first && last) parts.push(`The season runs from ${enDate(first)} to ${enDate(last)}.`);
    if (firstWeek) parts.push(`${firstWeek} of them happen in the first week.`);
    if (venues) parts.push(`Venues include ${venues}.`);
    if (cats) parts.push(`Most often: ${cats}.`);
    parts.push(
      facts.free > 0
        ? `${facts.free} events are free to attend.`
        : 'All events are ticketed; prices are shown on each card.',
    );
    if (totalCount > list.length) {
      parts.push(`Showing the ${list.length} nearest of ${totalCount} events this month.`);
    }
    parts.push('The list is rebuilt daily from the live event feed — new events appear here and on the city map.');
    return parts.join(' ');
  }
  const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  const heads = [
    `${capFirst(loc)} в ${labelPrep} запланировано ${n} событий.`,
    `Афиша ${loc}: ${label} — ${n} событий.`,
    `В ${labelPrep} ${loc} уже объявлено ${n} событий.`,
  ];
  const parts = [heads[variant]];
  if (first && last) parts.push(`Период — с ${ruDate(first)} по ${ruDate(last)}.`);
  if (firstWeek) parts.push(`В первую неделю месяца проходит ${firstWeek} из них.`);
  if (venues) parts.push(`Площадки: ${venues}.`);
  if (cats) parts.push(`Чаще всего встречаются категории: ${cats}.`);
  parts.push(
    facts.free > 0
      ? `Бесплатно можно попасть на ${facts.free} событий.`
      : 'Все события по билетам, цена указана в карточке.',
  );
  if (totalCount > list.length) {
    parts.push(`Показаны ${list.length} ближайших из ${totalCount} событий месяца.`);
  }
  parts.push('Список пересобирается каждый день из живой афиши: новые события сразу появляются здесь и на карте города.');
  return parts.join(' ');
}

/** Ключи соседних опубликованных месяцев города для блока «Другие месяцы». */
function monthSiblingKeys(cityPath, monthKey, lang, allEvents) {
  return (MONTH_READY.get(cityPath) || [])
    .filter((key) => key !== monthKey)
    .filter(
      (key) =>
        lang !== 'en' ||
        monthCityEvents(allEvents, cityPath, key, 'en').length >= MONTH_MIN_EVENTS,
    )
    .sort((a, b) => String(monthWindow(a)?.start || '').localeCompare(String(monthWindow(b)?.start || '')))
    .slice(0, 5);
}

/** Видимый блок #seo-month-block: крошка, h1, интро, список, FAQ, ссылки. */
function monthPageHtml({ cityPath, monthKey, lang, list, cells, catById, total, past = false, siblingKeys = [] }) {
  const en = lang === 'en';
  const totalCount = Number.isFinite(total) ? total : list.length;
  // Потолок MONTH_LIST_LIMIT: на странице только ближайшие 50 из totalCount.
  // Текст страницы (интро, FAQ, ссылка «остальные на карте») обязан это называть,
  // иначе GET-пара «Полный список — на этой странице» врёт при >50 событиях.
  const truncated = totalCount > list.length;
  const loc = en ? CAT_CITY_NAME_EN[cityPath] || cityPath : CITY_NAME_RU_LOCATIVE[cityPath];
  const label = monthLabel(monthKey, lang);
  // «в ноябре 2026» — предложный падеж для RU (EN не меняется)
  const labelIn = en ? label : monthLabel(monthKey, lang, 'prep');
  const labelCap = monthLabel(monthKey, lang, true);
  const facts = monthFacts(list, lang, cells, cityPath, catById);
  const intro = monthIntro(facts, list, monthKey, cityPath, lang, totalCount);
  const hubHref = `${en ? '/en' : ''}/${cityPath}/`;
  const weekHref = `${en ? '/en' : ''}/${cityPath}/this-week/`;
  const base = `${SITE_URL}${en ? '/en' : ''}/${cityPath}/${monthKey}/`;
  const crumbChain = pageCrumbChain({
    path: cityPath,
    lang,
    last: labelCap,
    lastItem: base,
    cityIsLink: true,
  });
  const rows = list.map((ev) => {
    const date = nextOccurrenceDate(ev, TODAY_ISO);
    const url = `${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`;
    const name = en
      ? ev.title_en || ev.title || ev.title_ru || ''
      : ev.title_ru || ev.title || ev.title_en || '';
    const place = placeLabel(ev.address, ev, lang);
    const price = weekPriceText(ev, lang);
    const parts = [
      `<time datetime="${esc(date)}">${esc(en ? enDate(date) : ruDate(date))}</time>`,
      `<a href="${esc(url)}">${esc(name)}</a>`,
    ];
    if (place) parts.push(`<span>${esc(place)}</span>`);
    if (price) parts.push(`<span>${esc(price)}</span>`);
    return `    <li>${parts.join(' — ')}</li>`;
  });
  const faq = en
    ? [
        [
          `How many events are there in ${loc} in ${label}?`,
          `${list.length} events are announced${facts.catNames.length ? `: ${facts.catNames.join(', ')}` : ''}. ${
            truncated
              ? `Showing the ${list.length} nearest of ${totalCount} this month; every other event is on the city map.`
              : 'The full list with dates is on this page.'
          }`,
        ],
        [
          'Are there free events this month?',
          facts.free > 0
            ? `Yes, ${facts.free} of ${list.length} events are free to attend.`
            : 'All events this month are ticketed; prices are shown on each card.',
        ],
        [
          'What changes closer to the date?',
          'The list is rebuilt every day from the live event feed — new events appear on this page and on the city map.',
        ],
      ]
    : [
        [
          `Сколько событий ${loc} в ${label}?`,
          `${list.length} событий${facts.catNames.length ? `: ${facts.catNames.join(', ')}` : ''}. ${
            truncated
              ? `Показаны ${list.length} ближайших из ${totalCount}: остальные события месяца — на карте города.`
              : 'Полный список с датами и площадками — на этой странице.'
          }`,
        ],
        [
          'Есть ли бесплатные события в этом месяце?',
          facts.free > 0
            ? `Да, ${facts.free} из ${list.length} событий — бесплатные.`
            : 'Все события месяца по билетам; цена указана в карточке.',
        ],
        [
          'Что меняется ближе к дате?',
          'Список пересобирается каждый день из живой афиши: новые события сразу появляются здесь и на карте города.',
        ],
      ];
  const lines = [
    '<div id="seo-month-block">',
    crumbNavHtml(crumbChain, en ? 'Breadcrumbs' : 'Хлебные крошки'),
    `  <h1>${esc(en ? `Events in ${loc} in ${label}` : `События ${loc} в ${labelIn}`)}</h1>`,
    ...(past
      ? [
          `  <p class="seo-month-ended"><strong>${en ? 'This month has ended' : 'Этот месяц завершился'}</strong> — ${
            en ? `${totalCount} events took place` : `прошло ${totalCount} событий`
          }.</p>`,
        ]
      : []),
    `  <p>${esc(intro)}</p>`,
    `  <p class="seo-updated">${en ? 'Updated' : 'Афиша обновлена'}: <time datetime="${TODAY_ISO}">${esc(
      en ? enDate(TODAY_ISO) : ruDate(TODAY_ISO),
    )}</time></p>`,
    // Кнопка первого экрана (beta 2.13): на ≤767px SPA отложен (main.tsx),
    // блок — первый экран; кнопка шлёт map-intro-open через introOpenBoot.
    introOpenButtonHtml(DATE_OPEN_TEXT[en ? 'en' : 'ru']),
    `  <h2>${esc(en ? `Events in ${label}` : `События в ${labelIn}`)}</h2>`,
    '  <ul>',
    ...rows,
    '  </ul>',
  ];
  if (truncated) {
    lines.push(
      `  <p class="seo-month-more">${
        en
          ? `The remaining ${totalCount - list.length} of ${totalCount} events are on the city map:`
          : `Остальные ${totalCount - list.length} из ${totalCount} событий — на карте города:`
      } <a href="${esc(hubHref)}">${esc(en ? `all events in ${loc}` : `все события ${loc}`)}</a></p>`,
    );
  }
  // «Категории месяца»: ссылки на посадочные «город × категория × месяц»
  // (батч 1), если страница этого месяца опубликована; для остальных категорий
  // — прежняя ссылка на категорийную страницу. Список расширен до ВСЕХ
  // опубликованных cat-month страниц месяца (не только top-6 cellLinks) — у
  // каждой новой страницы должна быть входящая ссылка с месячной.
  {
    const cmByCat = new Map();
    for (const [cmKey, cmFlags] of CATMONTH_READY) {
      const [cmCity, cmCatId, cmMonth] = cmKey.split('|');
      if (cmCity !== cityPath || cmMonth !== monthKey) continue;
      if (en ? !cmFlags.en : !cmFlags.ru) continue;
      const cmCat = catById?.get?.(cmCatId);
      if (cmCat) cmByCat.set(cmCatId, cmCat);
    }
    const entries = [];
    const seenCats = new Set();
    for (const cell of facts.cellLinks) {
      if (!cell?.cat?.id || seenCats.has(cell.cat.id)) continue;
      seenCats.add(cell.cat.id);
      entries.push({ cat: cell.cat, href: cmByCat.has(cell.cat.id)
        ? `${en ? '/en' : ''}/${cityPath}/${cell.cat.id}/${monthKey}/`
        : `${en ? '/en' : ''}/${cityPath}/${cell.cat.id}/` });
    }
    for (const [catId, cmCat] of cmByCat) {
      if (seenCats.has(catId)) continue;
      seenCats.add(catId);
      entries.push({ cat: cmCat, href: `${en ? '/en' : ''}/${cityPath}/${catId}/${monthKey}/` });
    }
    if (entries.length) {
      lines.push(
        `  <h2>${esc(en ? 'Categories this month' : 'Категории месяца')}</h2>`,
        `  <p>${entries
          .map((e) => {
            const label2 = `${typeof e.cat.emoji === 'string' ? e.cat.emoji : ''} ${
              en ? e.cat.name_en || e.cat.name_ru : e.cat.name_ru
            }`.trim();
            return `<a href="${esc(e.href)}">${esc(label2)}</a>`;
          })
          .join(' · ')}</p>`,
      );
    }
  }
  const links = [
    `<a href="${esc(hubHref)}">${esc(en ? `All events in ${loc}` : `Все события ${loc}`)}</a>`,
  ];
  if (WEEK_READY_PATHS.has(cityPath)) {
    links.push(
      `<a href="${esc(weekHref)}">${esc(en ? 'Events this week' : 'События на этой неделе')}</a>`,
    );
  }
  if (past) {
    const currentKey = monthHorizonKeys()[0];
    if ((MONTH_READY.get(cityPath) || []).includes(currentKey)) {
      links.push(
        `<a href="${esc(`${en ? '/en' : ''}/${cityPath}/${currentKey}/`)}">${esc(
          en ? `Events in ${monthLabel(currentKey, 'en')}` : `События в ${monthLabel(currentKey, 'ru', 'prep')}`,
        )}</a>`,
      );
    }
  }
  lines.push(
    `  <p>${links.join(' · ')}</p>`,
    '  <section class="seo-month-faq">',
    ...faq.map(([q, a]) => `    <details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`),
    '  </section>',
  );
  const otherKeys = siblingKeys.filter((key) => key !== monthKey).slice(0, 5);
  if (otherKeys.length) {
    lines.push(
      '  <section class="seo-month-other">',
      `    <h2>${esc(en ? 'Other months' : 'Другие месяцы')}</h2>`,
      '    <ul>',
      ...otherKeys.map(
        (key) =>
          `      <li><a href="${esc(`${en ? '/en' : ''}/${cityPath}/${key}/`)}">${esc(
            en
              ? `Events in ${monthLabel(key, 'en')}`
              : `События в ${monthLabel(key, 'ru', 'prep')}`,
          )}</a></li>`,
      ),
      '    </ul>',
      '  </section>',
    );
  }
  lines.push(`  <script>${introOpenBoot('seo-month-block')}</script>`, '</div>');
  return { html: lines.join('\n'), intro, faq };
}

/** JSON-LD месяца: CollectionPage + ItemList + BreadcrumbList (Event-узлов нет). */
function monthJsonLd({ cityPath, monthKey, lang, list, url, name, description }) {
  const en = lang === 'en';
  const loc = en ? CAT_CITY_NAME_EN[cityPath] || cityPath : CITY_NAME_RU_LOCATIVE[cityPath];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        url,
        name,
        description,
        inLanguage: en ? 'en' : 'ru',
        isPartOf: {
          '@type': 'WebSite',
          name: 'MyPins',
          url: `${SITE_URL}${en ? '/en' : ''}/`,
        },
      },
      {
        '@type': 'ItemList',
        numberOfItems: list.length,
        itemListOrder: 'https://schema.org/ItemListOrderAscending',
        itemListElement: list.map((ev, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '',
          url: `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`,
        })),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbLdItems(
          pageCrumbChain({
            path: cityPath,
            lang,
            last: monthLabel(monthKey, lang, true),
            lastItem: url,
            cityIsLink: true,
          }),
        ),
      },
    ],
  };
}


// --- Посадочные «город × на этой неделе» (§4.1.7 плана SEO) --------------
// Окно — [локальное «сегодня» города; +6 дней] (cityTodayIso): у Бали это
// Asia/Makassar, у Вьетнама Asia/Ho_Chi_Minh, у Кипра Europe/Nicosia.
// Гейт: ≥3 активных события города с ближайшим вхождением в окно; иначе страница
// не пишется вообще (тонких страниц не плодим). EN-версия — только если в окне
// ≥3 события с английской версией, иначе RU-only с двумя self-аннотациями.
const WEEK_MIN_EVENTS = 3;
const WEEK_LIST_LIMIT = 50;
const WEEK_READY_PATHS = new Set();
const RU_MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];
const EN_MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function weekEndIso(cityPath) {
  return addDaysIso(cityTodayIso(cityPath), 6);
}

/**
 * «16–22 ноября 2026»; на границе месяцев/лет — «26 декабря – 1 января 2027»
 * (год один раз, в конце — компактная форма SPA, CityWeek.weekRange и
 * seo.ts weekRangeText): иначе title на новогодней неделе вырастал до 72–75
 * знаков и обрезался в выдаче.
 */
function weekRangeRu(start, end) {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  if (ys === ye && ms === me) return `${ds}–${de} ${RU_MONTHS_GEN[ms - 1]} ${ys}`;
  return `${ds} ${RU_MONTHS_GEN[ms - 1]} – ${de} ${RU_MONTHS_GEN[me - 1]} ${ye}`;
}

/** «November 16–22, 2026»; на границе лет — «December 26 – January 1, 2027» (как SPA). */
function weekRangeEn(start, end) {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  if (ys === ye && ms === me) return `${EN_MONTHS_FULL[ms - 1]} ${ds}–${de}, ${ys}`;
  return `${EN_MONTHS_FULL[ms - 1]} ${ds} – ${EN_MONTHS_FULL[me - 1]} ${de}, ${ye}`;
}

/** События города в окне недели (для EN — только с английской версией). */
function weekCityEvents(allEvents, cityPath, lang = 'ru') {
  const start = cityTodayIso(cityPath);
  const end = addDaysIso(start, 6);
  const en = lang === 'en';
  return (allEvents || [])
    .filter((ev) => {
      if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string' || !ev.title) return false;
      const crumb = cityCrumb(ev.city);
      const sameCity =
        cityPath === 'cyprus' ? CYPRUS_PAGE_PATHS.has(crumb?.path) : crumb?.path === cityPath;
      if (!sameCity) return false;
      const next = nextOccurrenceDate(ev, start);
      if (!next || next < start || next > end) return false;
      if (en && !eventHasEn(ev)) return false;
      return true;
    })
    .sort((a, b) => {
      const da = String(nextOccurrenceDate(a, start));
      const db = String(nextOccurrenceDate(b, start));
      return da.localeCompare(db) || String(a.id).localeCompare(String(b.id));
    });
}

/** Цена для списка недели: те же правила, что в блоке города. */
function weekPriceText(ev, lang) {
  const en = lang === 'en';
  const price = ev.price != null ? Number(ev.price) : null;
  // Валюта неизвестна — код НЕ выдумываем (иначе вьетнамские суммы печатались «200000 USD»)
  const currency = typeof ev.currency === 'string' && ev.currency ? ev.currency.toUpperCase() : '';
  if (price != null && price > 0) return `${price} ${currency}`.trim();
  if (Boolean(ev.donation)) return en ? 'Donation' : 'Донат';
  if (price === 0) return en ? 'Free' : 'Бесплатно';
  return '';
}

/** Факты недели: число событий, площадки, бесплатные, категории. */
function weekFacts(list, lang, cells, cityPath, catById) {
  const en = lang === 'en';
  const venues = [];
  for (const ev of list) {
    const label = placeLabel(ev.address, ev, lang);
    const short = String(label || '').split(',')[0].trim();
    if (short && !venues.includes(short)) venues.push(short);
    if (venues.length >= 4) break;
  }
  const free = list.filter((ev) => {
    const price = ev.price != null ? Number(ev.price) : null;
    return price === 0;
  }).length;
  const catIds = [...new Set(list.map((ev) => ev.category_id).filter(Boolean))];
  const catNames = catIds
    .map((id) => {
      const cat = catById?.get?.(id);
      return cat ? (en ? cat.name_en || cat.name_ru : cat.name_ru) : null;
    })
    .filter(Boolean)
    .slice(0, 4);
  const cellLinks = [...(cells?.values?.() ?? [])]
    .filter((cell) => cell.path === cityPath && catIds.includes(cell.cat.id) && (!en || cellHasEnPage(cell)))
    .slice(0, 6);
  return { venues, free, catNames, cellLinks };
}

/** Видимый блок #seo-week-block + микроразметка Items. */
function weekPageHtml({ cityPath, lang, full, cells, catById }) {
  const en = lang === 'en';
  const start = cityTodayIso(cityPath);
  const end = weekEndIso(cityPath);
  const loc = en ? CAT_CITY_NAME_EN[cityPath] || cityPath : CITY_NAME_RU_LOCATIVE[cityPath];
  const range = en ? weekRangeEn(start, end) : weekRangeRu(start, end);
  // На странице — ближайшие WEEK_LIST_LIMIT событий окна, totalCount — сколько
  // их всего (как на месячных: интро/FAQ/description называют полное число,
  // список ограничен лимитом, «остальные» ведут на хаб города).
  const list = (full || []).slice(0, WEEK_LIST_LIMIT);
  const totalCount = (full || []).length;
  const truncated = totalCount > list.length;
  const { venues, free, catNames, cellLinks } = weekFacts(full || [], lang, cells, cityPath, catById);
  const hubHref = `${en ? '/en' : ''}/${cityPath}/`;
  const hubUrl = `${SITE_URL}${hubHref}`;
  const crumbChain = pageCrumbChain({
    path: cityPath,
    lang,
    last: en ? 'This week' : 'На этой неделе',
    lastItem: `${SITE_URL}${en ? '/en' : ''}/${cityPath}/this-week/`,
    cityIsLink: true,
  });
  const introParts = [];
  introParts.push(
    truncated
      ? en
        ? `Showing the ${list.length} nearest of ${totalCount} events this week: concerts, meetups, workshops and parties with dates, venues and prices.`
        : `Показаны ${list.length} ближайших из ${totalCount} событий недели: концерты, встречи, мастер-классы и вечеринки с датами, площадками и ценами.`
      : en
        ? `${list.length} events are on in ${loc} from ${range}: concerts, meetups, workshops and parties with dates, venues and prices.`
        : `${list.length} событий проходит ${loc} с ${range}: концерты, встречи, мастер-классы и вечеринки с датами, площадками и ценами.`,
  );
  if (venues.length) {
    introParts.push(
      en
        ? `Venues include ${venues.join(', ')}.`
        : `Площадки недели: ${venues.join(', ')}.`,
    );
  }
  introParts.push(
    free > 0
      ? en
        ? `There are ${free} free events this week.`
        : `Бесплатных событий на этой неделе: ${free}.`
      : en
        ? 'Most events are ticketed — check the price on each card.'
        : 'Большинство событий по билетам — цена указана в карточке.',
  );
  if (catNames.length) {
    introParts.push(
      en
        ? `By category: ${catNames.join(', ')}.`
        : `По категориям: ${catNames.join(', ')}.`,
    );
  }
  introParts.push(
    en
      ? 'The list updates every day: open the map to see what is happening today and filter by date.'
      : 'Список обновляется каждый день: откройте карту, чтобы увидеть, что происходит сегодня, и отфильтровать по дате.',
  );
  const rows = list.map((ev) => {
    const date = nextOccurrenceDate(ev, start);
    const url = `${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`;
    const name = en
      ? ev.title_en || ev.title || ev.title_ru || ''
      : ev.title_ru || ev.title || ev.title_en || '';
    const place = placeLabel(ev.address, ev, lang);
    const price = weekPriceText(ev, lang);
    const parts = [
      `<time datetime="${esc(date)}">${esc(en ? enDate(date) : ruDate(date))}</time>`,
      `<a href="${esc(url)}">${esc(name)}</a>`,
    ];
    if (place) parts.push(`<span>${esc(place)}</span>`);
    if (price) parts.push(`<span>${esc(price)}</span>`);
    return `    <li>${parts.join(' — ')}</li>`;
  });
  const faq = en
    ? [
        [
          `What is there to do in ${loc} this week?`,
          `${totalCount} events from ${range}: ${catNames.join(', ') || 'concerts, meetups and workshops'}. ${
            truncated
              ? `Showing the ${list.length} nearest of ${totalCount}: the rest of the week's events are on the city map.`
              : 'The full list with dates and venues is on this page.'
          }`,
        ],
        [
          'Are there free events?',
          free > 0
            ? `Yes, ${free} of ${totalCount} events are free to attend.`
            : 'All events on this week’s list are ticketed; prices are shown on each card.',
        ],
        [
          'How do I find events on a specific date?',
          'Open the map and use the date filter — the same list is available on the city page and on event cards.',
        ],
      ]
    : [
        [
          `Что интересного ${loc} на этой неделе?`,
          `${totalCount} событий с ${range}: ${catNames.join(', ') || 'концерты, встречи и мастер-классы'}. ${
            truncated
              ? `Показаны ${list.length} ближайших из ${totalCount}: остальные события недели — на карте города.`
              : 'Полный список с датами и площадками — на этой странице.'
          }`,
        ],
        [
          'Есть ли бесплатные события?',
          free > 0
            ? `Да, ${free} из ${totalCount} событий — бесплатные.`
            : 'Все события недели по билетам; цена указана в карточке.',
        ],
        [
          'Как найти событие на конкретную дату?',
          'Откройте карту и воспользуйтесь фильтром по дате — тот же список есть на странице города и в карточках событий.',
        ],
      ];
  const lines = [
    '<div id="seo-week-block">',
    crumbNavHtml(crumbChain, en ? 'Breadcrumbs' : 'Хлебные крошки'),
    `  <h1>${esc(en ? `Events in ${loc} this week` : `События ${loc} на этой неделе`)}</h1>`,
    `  <p>${esc(introParts.join(' '))}</p>`,
    `  <p class="seo-updated">${en ? 'Data updated' : 'Данные обновлены'}: <time datetime="${start}">${esc(
      en ? enDate(start) : ruDate(start),
    )}</time></p>`,
    // Кнопка первого экрана (beta 2.13) — как у месячной посадочной.
    introOpenButtonHtml(DATE_OPEN_TEXT[en ? 'en' : 'ru']),
    `  <h2>${esc(en ? `Events ${range}` : `События ${range}`)}</h2>`,
    '  <ul>',
    ...rows,
    '  </ul>',
  ];
  if (truncated) {
    lines.push(
      `  <p class="seo-week-more">${
        en
          ? `The remaining ${totalCount - list.length} of ${totalCount} events are on the city map:`
          : `Остальные ${totalCount - list.length} из ${totalCount} событий — на карте города:`
      } <a href="${esc(hubHref)}">${esc(en ? `all events in ${loc}` : `все события ${loc}`)}</a></p>`,
    );
  }
  if (cellLinks.length) {
    lines.push(
      `  <h2>${esc(en ? 'Categories this week' : 'Категории недели')}</h2>`,
      `  <p>${cellLinks
        .map((cell) => {
          const label = `${typeof cell.cat.emoji === 'string' ? cell.cat.emoji : ''} ${
            en ? cell.cat.name_en || cell.cat.name_ru : cell.cat.name_ru
          }`.trim();
          return `<a href="${esc(`${en ? '/en' : ''}/${cityPath}/${cell.cat.id}/`)}">${esc(label)}</a>`;
        })
        .join(' · ')}</p>`,
    );
  }
  lines.push(
    `  <p><a href="${esc(en ? `/en/${cityPath}/today/` : `/${cityPath}/today/`)}">${esc(en ? 'Events today' : 'События сегодня')} →</a></p>`,
    `  <p><a href="${esc(hubHref)}">${esc(en ? `All events in ${loc}` : `Все события ${loc}`)}</a></p>`,
    '  <section class="seo-week-faq">',
    ...faq.map(([q, a]) => `    <details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`),
    '  </section>',
    `  <script>${introOpenBoot('seo-week-block')}</script>`,
    '</div>',
  );
  return { html: lines.join('\n'), intro: introParts.join(' '), faq };
}

/** JSON-LD недели: CollectionPage + ItemList + BreadcrumbList (Event-узлов нет). */
function weekJsonLd({ cityPath, lang, list, url, name, description }) {
  const en = lang === 'en';
  const loc = en ? CAT_CITY_NAME_EN[cityPath] || cityPath : CITY_NAME_RU_LOCATIVE[cityPath];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        url,
        name,
        description,
        inLanguage: en ? 'en' : 'ru',
        isPartOf: {
          '@type': 'WebSite',
          name: 'MyPins',
          url: `${SITE_URL}${en ? '/en' : ''}/`,
        },
      },
      {
        '@type': 'ItemList',
        numberOfItems: list.length,
        itemListOrder: 'https://schema.org/ItemListOrderAscending',
        itemListElement: list.map((ev, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '',
          url: `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`,
        })),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbLdItems(
          pageCrumbChain({
            path: cityPath,
            lang,
            last: en ? 'This week' : 'На этой неделе',
            lastItem: url,
            cityIsLink: true,
          }),
        ),
      },
    ],
  };
}


// --- Посадочные «город × сегодня» (интент «events today …») ----------------
// /<city>/today/ и /en/<city>/today/ существуют ВСЕГДА: 200 при любом дне.
// Гейт решает не публикацию, а ИНДЕКСИРУЕМОСТЬ: >= TODAY_MIN_EVENTS активных
// событий города с вхождением ровно на локальную «сегодня» города
// (cityTodayIso: Asia/Makassar, Asia/Ho_Chi_Minh, Europe/Nicosia) —
// страница в sitemap, canonical self, 3 hreflang. Иначе — 200, но
// noindex/follow, вне sitemap, xhtml:link пары на такой URL не ставится, а
// вместо списка «Сегодня событий нет» и блок «Ближайшие события»: пустого
// шаблона не бывает ни в одном из состояний.
const TODAY_MIN_EVENTS = 3;
const TODAY_UPCOMING_LIMIT = 6;
/** Города с собственным хабом: только у них есть посадочная «сегодня». */
const TODAY_PATHS = new Set([
  'bali', 'da-nang', 'nha-trang', 'cyprus', 'nicosia', 'limassol', 'larnaca', 'paphos',
]);

function todayCityName(cityPath, lang) {
  return lang === 'en'
    ? CAT_CITY_NAME_EN[cityPath] || cityPath
    : CAT_CITY_CRUMB_RU[cityPath] || cityPath;
}

/**
 * Событие идёт в дату isoDate — ЗЕРКАЛО eventOccursOn из src/lib/calendar.ts
 * (то же правило, что у карты и календаря): разовое — isoDate в интервале
 * [start_date .. (end_date || start_date)]; повторяющееся — по правилу повтора
 * в окне start_date..end_date, где ПРОШЕДШИЙ end_date считается «без
 * окончания» (класс «зомби», см. seriesHorizon). «Сегодня» для правила
 * окончания серии — локальная дата города (todayRef): датовые посадочные
 * считают день в поясе города, а не по UTC сборки.
 * ЗЕРКАЛО: src/lib/calendar.ts eventOccursOn — менять оба файла.
 */
function todayOccursOn(ev, isoDate, todayRef = TODAY_ISO) {
  if (!ev || typeof ev.start_date !== 'string' || !ev.start_date) return false;
  const r = ev.recurrence && typeof ev.recurrence === 'object' ? ev.recurrence : null;
  if (r) {
    if (isoDate < ev.start_date) return false;
    if (ev.end_date && isoDate > ev.end_date && ev.end_date >= todayRef) return false;
    if (r.freq === 'daily') return true;
    return (r.days ?? []).includes(isoDayOfWeek(isoDate));
  }
  const last = ev.end_date && ev.end_date > ev.start_date ? ev.end_date : ev.start_date;
  return isoDate >= ev.start_date && isoDate <= last;
}

/** События города на локальную «сегодня» города (EN — только с EN-версией). */
function todayCityEvents(allEvents, cityPath, lang = 'ru') {
  const en = lang === 'en';
  const today = cityTodayIso(cityPath);
  return (allEvents || [])
    .filter((ev) => {
      if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string' || !ev.title) return false;
      const crumb = cityCrumb(ev.city);
      const sameCity =
        cityPath === 'cyprus' ? CYPRUS_PAGE_PATHS.has(crumb?.path) : crumb?.path === cityPath;
      if (!sameCity) return false;
      if (!todayOccursOn(ev, today, today)) return false;
      if (en && !eventHasEn(ev)) return false;
      return true;
    })
    .sort(
      (a, b) =>
        String(a.start_time || '').localeCompare(String(b.start_time || '')) ||
        String(a.id).localeCompare(String(b.id)),
    );
}

/** События города в следующие 7 дней (без сегодняшнего) — «Ближайшие события».
 *  excludeIds — события, уже показанные в списке дня: одна карточка не должна
 *  стоять одновременно в «сегодня» и в «ближайших» (дубль на странице). */
function todayUpcomingEvents(allEvents, cityPath, lang = 'ru', excludeIds = new Set()) {
  const en = lang === 'en';
  const today = cityTodayIso(cityPath);
  const end = addDaysIso(today, 7);
  return (allEvents || [])
    .filter((ev) => {
      if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string' || !ev.title) return false;
      if (excludeIds.has(ev.id)) return false;
      const crumb = cityCrumb(ev.city);
      const sameCity =
        cityPath === 'cyprus' ? CYPRUS_PAGE_PATHS.has(crumb?.path) : crumb?.path === cityPath;
      if (!sameCity) return false;
      const next = nextOccurrenceDate(ev, today);
      if (!next || next <= today || next > end) return false;
      if (en && !eventHasEn(ev)) return false;
      return true;
    })
    .sort(
      (a, b) =>
        String(nextOccurrenceDate(a, today)).localeCompare(
          String(nextOccurrenceDate(b, today)),
        ) || String(a.id).localeCompare(String(b.id)),
    )
    .slice(0, TODAY_UPCOMING_LIMIT);
}

/** «1 событие» / «2 события» / «5 событий» */
function todayPlural(n) {
  const abs = Math.abs(Number(n) || 0);
  const tail100 = abs % 100;
  const tail10 = abs % 10;
  if (tail100 > 10 && tail100 < 20) return 'событий';
  if (tail10 === 1) return 'событие';
  if (tail10 >= 2 && tail10 <= 4) return 'события';
  return 'событий';
}

/** До 3 площадок дня (короткое имя, как в блоке города). */
function todayVenues(list, lang, limit = 3) {
  const out = [];
  for (const ev of list) {
    const short = String(placeLabel(ev.address, ev, lang) || '').split(',')[0].trim();
    if (short && !out.includes(short)) out.push(short);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Title страницы «сегодня» — ровно как SPA (applyTodayMeta в src/lib/seo.ts):
 * дата — локальное «сегодня» города (Asia/Makassar и т.д.), поэтому статика и
 * SPA совпадают по тайтлу и перестали расходиться на сутки.
 */
function todayTitle(cityPath, lang) {
  const en = lang === 'en';
  const name = todayCityName(cityPath, lang);
  const today = cityTodayIso(cityPath);
  const date = en ? enDate(today) : ruDate(today);
  return en ? `Events today in ${name} — ${date}` : `События сегодня: ${name} — ${date}`;
}

/**
 * Description 140–160 знаков без даты: число событий, типы, площадки, где
 * смотреть. Дату сборки в описание не ставим по той же причине, что и в title.
 */
function todayDescription(cityPath, lang, count, venues) {
  const en = lang === 'en';
  const name = todayCityName(cityPath, lang);
  const where = en ? `in ${name}` : CITY_NAME_RU_LOCATIVE[cityPath] || name;
  const head = en
    ? `${count} ${count === 1 ? 'event' : 'events'} ${where}: concerts, meetups, workshops and parties.`
    : `${count} ${todayPlural(count)} ${where}: концерты, встречи, мастер-классы и вечеринки.`;
  const venueText = venues.length
    ? en
      ? ` Venues: ${venues.join(', ')}.`
      : ` Площадки: ${venues.join(', ')}.`
    : '';
  const tail = en ? ' Dates and prices on the MyPins map.' : ' Даты и цены — на карте MyPins.';
  return fitDescription([head, venueText], tail, en);
}

/**
 * Довести meta description до 140–160 знаков без дат: между основной частью и
 * хвостом вставляются короткие фразы (длина подобрана так, чтобы почти всегда
 * попадать в окно), перебор обрезается по границе слова.
 */
function fitDescription(parts, tail, en) {
  const fillers = en
    ? [
        'The list is updated every day and covers all venues in the area.',
        'Filter by date, category and area on the map.',
        'Every card shows the venue, the time and the ticket price.',
        'Concerts, meetups and workshops — all in one place.',
        'Check the map for what is on right now.',
      ]
    : [
        'Афиша обновляется каждый день и охватывает все площадки города.',
        'Фильтр по дате, категории и району — на карте.',
        'В каждой карточке — площадка, время и цена билета.',
        'Концерты, встречи и мастер-классы — в одном месте.',
        'Смотрите на карте, что происходит прямо сейчас.',
      ];
  // Длинный список площадок не должен вытеснять хвост «Даты и цены — на карте»:
  // не влезли — основная часть остаётся без площадок.
  let out = parts.join('');
  if (out.length + tail.length > 160 && parts.length > 1) out = parts[0];
  for (const f of fillers) {
    if (out.length + tail.length >= 140) break;
    if (out.length + f.length + 1 + tail.length <= 160) out += ` ${f}`;
  }
  if (out.length + tail.length < 140) {
    const room = 160 - tail.length - out.length;
    const f = en
      ? 'Check the map for current events and details.'
      : 'Смотрите актуальные события и подробности на карте.';
    if (room >= 12) {
      const piece = f.slice(0, room);
      const sp = piece.lastIndexOf(' ');
      out += ` ${(sp > 8 ? piece.slice(0, sp) : piece).replace(/[\s,;:—–-]+$/, '')}.`;
    }
  }
  out += tail;
  return trimToMax(out, 160);
}

/** Крошка «Главная → Город → Сегодня» (3 звена, как в JSON-LD). */
function todayCrumbChain({ cityPath, lang, url }) {
  const en = lang === 'en';
  const home = `${en ? '/en' : ''}/`;
  const cityHref = `${en ? '/en' : ''}/${cityPath}/`;
  return [
    { name: en ? 'Home' : 'Главная', href: home, item: `${SITE_URL}${home}` },
    {
      name: todayCityName(cityPath, lang),
      href: cityHref,
      item: `${SITE_URL}${cityHref}`,
    },
    { name: en ? 'Today' : 'Сегодня', href: null, item: url },
  ];
}

/** Строка списка дня: time[datetime] — время — ссылка своего языка — место — цена.
 *  Многодневное событие (разовое, началось раньше и идёт сейчас) показываем
 *  ДИАПАЗОНОМ дат, а не датой старта: подпись «21 ноября – 6 декабря», при этом
 *  <time datetime> = start_date (машиночитаемая дата начала серии). */
function todayListRow(ev, lang, today = TODAY_ISO) {
  const en = lang === 'en';
  const multiDay =
    !ev.recurrence &&
    typeof ev.end_date === 'string' &&
    ev.end_date > ev.start_date &&
    ev.start_date < today;
  const date = multiDay ? ev.start_date : nextOccurrenceDate(ev, today);
  const dateLabel = multiDay
    ? `${en ? enDate(ev.start_date) : ruDate(ev.start_date)} – ${en ? enDate(ev.end_date) : ruDate(ev.end_date)}`
    : en
      ? enDate(date)
      : ruDate(date);
  const url = `${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`;
  const name = en
    ? ev.title_en || ev.title || ev.title_ru || ''
    : ev.title_ru || ev.title || ev.title_en || '';
  const place = placeLabel(ev.address, ev, lang);
  const price = weekPriceText(ev, lang);
  const parts = [`<time datetime="${esc(date)}">${esc(dateLabel)}</time>`];
  const time = String(ev.start_time || '').slice(0, 5);
  if (/^\d{2}:\d{2}$/.test(time)) parts.push(`<span>${esc(time)}</span>`);
  parts.push(`<a href="${esc(url)}">${esc(name)}</a>`);
  if (place) parts.push(`<span>${esc(place)}</span>`);
  if (price) parts.push(`<span>${esc(price)}</span>`);
  return `    <li>${parts.join(' — ')}</li>`;
}

/** Видимый блок #seo-today-block: крошка, h1, дата, список дня, ближайшие, FAQ. */
function todayPageHtml({ cityPath, lang, list, upcoming, cells }) {
  const en = lang === 'en';
  const name = todayCityName(cityPath, lang);
  const loc = en ? name : CITY_NAME_RU_LOCATIVE[cityPath] || name;
  const today = cityTodayIso(cityPath);
  const date = en ? enDate(today) : ruDate(today);
  const url = `${SITE_URL}${en ? '/en' : ''}/${cityPath}/today/`;
  const hubHref = `${en ? '/en' : ''}/${cityPath}/`;
  const weekHref = `${en ? '/en' : ''}/${cityPath}/this-week/`;
  const venues = todayVenues(list, lang);
  const free = list.filter((ev) => ev.price != null && Number(ev.price) === 0).length;
  const crumbChain = todayCrumbChain({ cityPath, lang, url });
  const introParts = [];
  if (list.length) {
    introParts.push(
      en
        ? `${list.length} ${list.length === 1 ? 'event' : 'events'} are on ${loc === name ? `in ${name}` : loc} on ${date}: concerts, meetups, workshops and parties with venues and prices.`
        : `${list.length} ${todayPlural(list.length)} ${loc} на ${date}: концерты, встречи, мастер-классы и вечеринки с площадками и ценами.`,
    );
    if (venues.length) {
      introParts.push(en ? `Venues: ${venues.join(', ')}.` : `Площадки дня: ${venues.join(', ')}.`);
    }
    introParts.push(
      free > 0
        ? en
          ? `There are ${free} free events today.`
          : `Бесплатных событий сегодня: ${free}.`
        : en
          ? 'Most events are ticketed — the price is shown in each card.'
          : 'Большинство событий по билетам — цена указана в каждой карточке.',
    );
  } else {
    introParts.push(
      en
        ? `There are no events in ${name} today. The nearest dates are below — the list is updated every day.`
        : `Сегодня ${loc} событий нет. Ниже — ближайшие даты; афиша обновляется каждый день.`,
    );
  }
  const rows = list.map((ev) => todayListRow(ev, lang, today));
  const upcomingRows = upcoming.map((ev) => todayListRow(ev, lang, today));
  const faq = en
    ? [
        [
          `What is happening in ${name} today?`,
          list.length
            ? `${list.length} ${list.length === 1 ? 'event' : 'events'} on ${date}: ${venues.join(', ') || 'concerts, meetups and workshops'}. The full list with venues and prices is on this page.`
            : `There are no events in ${name} today. The nearest dates are in the “Next 7 days” block and on the weekly page.`,
        ],
        [
          'How much do the events cost?',
          free > 0
            ? `Prices are shown in each card; ${free} ${free === 1 ? 'event is' : 'events are'} free today.`
            : 'All events are ticketed — the price and the booking link are shown in each card.',
        ],
        [
          'How do I find events on another date?',
          `Open the map and use the date filter, or see the “Next 7 days” block — the weekly page for ${name} lists everything for the coming week.`,
        ],
      ]
    : [
        [
          `Что происходит ${loc} сегодня?`,
          list.length
            ? `${list.length} ${todayPlural(list.length)} ${loc} на ${date}: ${venues.join(', ') || 'концерты, встречи и мастер-классы'}. Полный список с площадками и ценами — на этой странице.`
            : `Сегодня ${loc} событий нет. Ближайшие даты — в блоке «Ближайшие 7 дней» и на странице недели.`,
        ],
        [
          'Сколько стоят события?',
          free > 0
            ? `Цена указана в каждой карточке; бесплатных событий сегодня: ${free}.`
            : 'Все события по билетам — цена и запись указаны в карточке события.',
        ],
        [
          'Как найти события на другую дату?',
          `Откройте карту и фильтр по дате — или блок «Ближайшие 7 дней»: на странице недели собраны все события ${loc} на неделю вперёд.`,
        ],
      ];
  const lines = [
    '<div id="seo-today-block">',
    crumbNavHtml(crumbChain, en ? 'Breadcrumbs' : 'Хлебные крошки'),
    `  <h1>${esc(en ? `Events today in ${name}` : `События сегодня: ${name}`)}</h1>`,
    `  <p class="seo-today-date">${en ? 'Data updated' : 'Данные обновлены'}: <time datetime="${today}">${esc(date)}</time></p>`,
    `  <p>${esc(introParts.join(' '))}</p>`,
    // Кнопка первого экрана (beta 2.13) — как у месячной/недельной.
    introOpenButtonHtml(DATE_OPEN_TEXT[en ? 'en' : 'ru']),
  ];
  if (list.length) {
    lines.push(
      `  <h2>${esc(en ? `Events on ${date}` : `События ${date}`)}</h2>`,
      '  <ul>',
      ...rows,
      '  </ul>',
    );
  } else {
    lines.push(`  <h2>${esc(en ? 'No events today' : 'Сегодня событий нет')}</h2>`);
  }
  if (upcomingRows.length) {
    lines.push(
      `  <h2>${esc(en ? 'Next 7 days' : 'Ближайшие 7 дней')}</h2>`,
      '  <ul>',
      ...upcomingRows,
      '  </ul>',
    );
  }
  lines.push(
    `  <p><a href="${esc(weekHref)}">${esc(en ? `All events in ${name} this week` : `Все события ${loc} на этой неделе`)}</a></p>`,
  );
  const cats = cityCategoriesHtml(cityPath, lang, cells);
  if (cats.html) lines.push(cats.html);
  lines.push(
    `  <p><a href="${esc(hubHref)}">${esc(en ? `All events in ${name}` : `Все события ${loc}`)}</a></p>`,
    '  <section class="seo-today-faq">',
    ...faq.map(([q, a]) => `    <details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`),
    '  </section>',
    `  <script>${introOpenBoot('seo-today-block')}</script>`,
    '</div>',
  );
  return { html: lines.join('\n'), faq };
}

/** JSON-LD «сегодня»: CollectionPage + ItemList + BreadcrumbList (3 звена). */
function todayJsonLd({ cityPath, lang, list, url, name, description }) {
  const en = lang === 'en';
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        url,
        name,
        description,
        inLanguage: en ? 'en' : 'ru',
        dateModified: cityTodayIso(cityPath),
        isPartOf: {
          '@type': 'WebSite',
          name: 'MyPins',
          url: `${SITE_URL}${en ? '/en' : ''}/`,
        },
      },
      {
        '@type': 'ItemList',
        numberOfItems: list.length,
        itemListOrder: 'https://schema.org/ItemListOrderAscending',
        itemListElement: list.map((ev, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '',
          url: `${SITE_URL}${en ? '/en' : ''}/event/${ev.id}/${eventSlug(ev, en ? 'en' : 'ru')}/`,
        })),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbLdItems(todayCrumbChain({ cityPath, lang, url })),
      },
    ],
  };
}

/**
 * hreflang посадочной «сегодня». Пара — только когда ОБЕ версии индексируемые:
 * иначе xhtml:link/alternate вёл бы на noindex-страницу (критерий «у пары нет
 * xhtml:link на неиндексируемый URL»). x-default — всегда главная /en/.
 */
function todayHreflang(lang, selfUrl, pairUrl, paired) {
  const other = lang === 'en' ? 'ru' : 'en';
  // enRoot объявлен локально в main() (строка ниже по коду) — здесь нужен свой.
  const enRootUrl = `${SITE_URL}/en/`;
  const out = [{ hreflang: lang, href: selfUrl }];
  if (paired) out.push({ hreflang: other, href: pairUrl });
  out.push({ hreflang: 'x-default', href: enRootUrl });
  return out;
}


async function main() {
  // Отметки времени сборки: страниц стало ~3250 (активные + прошедшие), и
  // «стало медленнее» надо видеть с точностью до этапа — данные, пробы
  // картинок, страницы активных, страницы прошедших.
  const buildT0 = Date.now();
  const mark = (label) => console.log(`  [time] ${label}: ${((Date.now() - buildT0) / 1000).toFixed(1)} c`);
  // ---- Порог категорийных страниц и список восстановленных ячеек: оба
  // обязаны совпадать в статике и SPA — иначе сборка останавливается
  // (assertMinCategoryEventsSync / assertRestoredCellsSync).
  assertMinCategoryEventsSync();
  assertRestoredCellsSync();

  const db = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
  // Durable-кэш текстов читаем один раз за сборку: им удлиняются описания
  // активного набора (снимок режет их до 200 знаков ради бюджета 400 КБ).
  const textsCache = durableTexts();
  const events = await loadActiveEvents(db);
  // Фактическое число прочитанных активных событий — в лог сборки: иначе
  // «часть страниц исчезла» замечаешь только по 404 на проде.
  console.log(`  активных событий: ${events.length}`);
  if (!events.length) {
    console.error('seo-prerender: list_active_events вернул пустой список — не деплоим пустые страницы.');
    process.exit(1);
  }

  // RPC list_active_events отдаёт description* обрезанным до 500 символов
  // (перф: жирный ответ карты). SEO-страницам нужен полный текст — дозагружаем
  // его напрямую из events (RLS разрешает anon читать активные события).
  if (events.length) {
    // .in() с 400+ UUID раздувает URL запроса до ~16 КБ — запрос падает
    // («fetch failed»), и страницы событий уезжают с обрезанным на 500
    // символов описанием. Поэтому грузим пачками по 50 id и мержим.
    const ids = events.map((e) => e.id);
    const CHUNK = 50;
    const byId = new Map();
    let fullErr = null;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data: full, error: err } = await db
        .from('events')
        .select('id, description, description_ru, description_en')
        .in('id', ids.slice(i, i + CHUNK));
      if (err) {
        fullErr = err;
        continue;
      }
      for (const e of full ?? []) byId.set(e.id, e);
    }
    if (byId.size) {
      for (const ev of events) {
        const f = byId.get(ev.id);
        if (!f) continue;
        ev.description = f.description ?? ev.description;
        ev.description_ru = f.description_ru ?? ev.description_ru;
        ev.description_en = f.description_en ?? ev.description_en;
      }
    }
    if (fullErr) {
      console.error(`seo-prerender: дозагрузка полных описаний: ${logErr(fullErr)}`);
    }
  }

  // Полный текст из durable-кэша: снимок режет описания до 200 знаков (бюджет
  // 400 КБ), а странице нужен текст до 600. Кэш только удлиняет и не подменяет
  // локализацию; для id, которых в кэше нет, остаётся текст из снимка/базы.
  // Применяется в ОБОИХ путях: живой RPC и аварийный снапшот (loadActiveEvents).
  {
    const textsStats = { changed: 0 };
    extendTexts(events, textsCache, textsStats);
    if (textsStats.changed) {
      console.log(`  тексты: durable-кэш удлинил описание у ${textsStats.changed} из ${events.length} событий`);
    }
  }

  // Прошедшие (архивные) события: страницы обязаны отдавать 200, иначе GSC
  // показывает «Не найдено (404)» по ссылкам, которые сам же и проиндексировал.
  // Плюс снимки событий, которых в базе уже нет (scripts/data/legacy-events.json).
  // К архиву добавляем карточки снимка без будущего вхождения (их перевёл
  // snapshotFallbackEvents): фильтр по activeIdSet ниже пересечения снимает.
  const pastEventsRaw = [...(await loadPastEvents(db)), ...SNAPSHOT_FINISHED_PAST];
  // Одна запись не может быть одновременно активной и архивной. При аварийном
  // снапшоте (archive-seed) id пересекаются с активным набором, а dedupeCopies
  // на двух строках с ОДНИМ id снимает обе копии — страница исчезала совсем
  // (проверено 10.11.2026: 294 id выпали из sitemap). Главной остаётся
  // активная карточка, дубль из архива отбрасываем до санитарии.
  const activeIdSet = new Set(events.map((ev) => String(ev.id).toLowerCase()));
  const pastEvents = pastEventsRaw.filter((ev) => !activeIdSet.has(String(ev.id).toLowerCase()));
  if (pastEvents.length !== pastEventsRaw.length) {
    console.log(`  архив: убрано пересечение с активным набором — ${pastEventsRaw.length - pastEvents.length}`);
  }
  const legacyEvents = loadLegacyEvents();
  const allPastLoaded = [...pastEvents, ...legacyEvents];
  console.log(
    `  прошедших событий: ${pastEvents.length} (+снимков удалённых: ${legacyEvents.length}), вне sitemap и с noindex,follow (окно индексируемости ${ARCHIVE_INDEX_WINDOW_DAYS} дн): ${allPastLoaded.filter(pastOutsideArchiveWindow).length}`,
  );

  // --- Санитария архива (21.09.2026): тестовые записи и дубли-копии ---
  // Тестовые записи владельца и копии одного события (разные id, одинаковые
  // title+дата+город) НЕ публикуются: страницы → 404, в sitemap их нет.
  // Всё, что исключено, печатается в лог сборки — решение видно, а не спрятано.
  const skippedTest = [];
  const pastClean = [];
  for (const ev of allPastLoaded) {
    const reason = testEventReason(ev);
    if (reason) skippedTest.push({ ev, reason });
    else pastClean.push(ev);
  }
  // Прошедшие активные карточки (событие закончилось, а база недоступна и в
  // архив не перевела) в дедуп НЕ отдаём: их URL уже в индексе Google, и
  // снятие такой карточки ради архивного двойника даёт 404 (10.11.2026 так
  // пропали 89 id). Живые активные — дедуплицируем как раньше.
  const isExpiredCard = (ev) => (ev.status ?? 'active') === 'active' && pastOutsideArchiveWindow(ev);
  const { dropped: dupDropped, groups: dupGroups } = dedupeCopies([
    ...events.filter((ev) => !isExpiredCard(ev)),
    ...pastClean,
  ]);
  const allPast = pastClean.filter((ev) => !dupDropped.has(ev.id));
  console.log(
    `  санитария: тестовых записей исключено ${skippedTest.length}, групп дублей ${dupGroups}, копий снято ${dupDropped.size}`,
  );
  for (const s of skippedTest) {
    console.log(`    тест → 404: /event/${s.ev.id}/ (${s.reason})`);
  }
  let dupLogged = 0;
  for (const [id, info] of dupDropped) {
    if (dupLogged < 8) {
      console.log(`    дубль → 404: /event/${id}/ — главная копия ${info.keptId} (${info.key})`);
    }
    dupLogged += 1;
  }
  if (dupDropped.size > 8) console.log(`    … всего копий снято ${dupDropped.size}`);
  // Активные дубли (сегодня их нет) убираем из набора НА МЕСТЕ: иначе их id
  // остались бы в городских блоках, «похожих событиях» и категорийных ячейках —
  // то есть внутренние ссылки вели бы на 404.
  const droppedActive = events.filter((ev) => dupDropped.has(ev.id) && !isExpiredCard(ev)).length;
  if (droppedActive) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (dupDropped.has(events[i].id) && !isExpiredCard(events[i])) events.splice(i, 1);
    }
    console.log(`  внимание: среди активных событий снято дублей ${droppedActive} — из наборов выдачи тоже убраны`);
  }

  // --- Страницы-архив для URL, которые Google уже держит в индексе ---
  // Промпт Лёхи 21.09.2026, критерий 1: 144 URL из Search Console обязаны
  // отдавать 200. В этот список попадают записи, снятые санитарией с
  // публикации: копии, отброшенные dedupeCopies, и тестовые записи. Их
  // страницы несут плашку «Событие прошло»/«Снято с афиши», self-canonical,
  // hreflang-пару; robots — по общему правилу архива (noindex, follow, если
  // последний день старше ARCHIVE_INDEX_WINDOW_DAYS). Их НЕТ ни в sitemap, ни в
  // видимых блоках (похожие, хронология, городской архив, профиль организатора):
  // продвигать дубли нельзя, страница существует только ради старого URL.
  const pageOnlyCandidates = [
    ...pastClean.filter((ev) => dupDropped.has(ev.id)),
    ...skippedTest.map((s) => s.ev),
  ];
  // Страницу ради старого URL пишем ТОЛЬКО тем, чей URL Google уже знает
  // (список scripts/data/gsc-404-urls.txt) — иначе плодили бы по 250 страниц
  // копий, которых поисковик никогда не видел.
  const gscEventIds = new Set(
    loadGscEventUrls()
      .map((u) => (/\/event\/([0-9a-fA-F-]{36})\//.exec(u) || [])[1])
      .filter(Boolean)
      .map((id) => id.toLowerCase()),
  );
  // Копии, снятые дедупом, публикуем ВСЕГДА (noindex, без ссылок и sitemap):
  // их id могли быть в старом sitemap 09.11 (5 830 loc), и 404 на таком URL —
  // потеря индекса. Тестовые записи — только если URL уже в списке GSC.
  const pageOnlyPast = pageOnlyCandidates.filter(
    (ev) => dupDropped.has(ev.id) || gscEventIds.has(String(ev.id).toLowerCase()),
  );
  const allPastPages = [...allPast, ...pageOnlyPast];
  const pageOnlyIds = new Set(pageOnlyPast.map((ev) => String(ev.id).toLowerCase()));
  // Тестовые записи (мусор в БД, а не событие) — их страница нужна только чтобы
  // старый URL не отдавал 404, поэтому всегда noindex и никогда в sitemap.
  // Копии, снятые дедупом, — другое дело: их страницы полноценные архивные, и
  // если событие в окне индексируемости (ARCHIVE_INDEX_WINDOW_DAYS), они обязаны
  // быть в sitemap с парой hreflang — иначе получается индексируемая страница
  // с self-canonical вне карты сайта (на проде 29.11 таких было 28: 14 событий
  // × RU/EN). Тестовые записи из pageOnlyPast отсекаются ниже по этому набору.
  const testPageOnlyIds = new Set(skippedTest.map((s) => String(s.ev.id).toLowerCase()));
  console.log(
    `  снято санитарией всего ${pageOnlyCandidates.length} записей; из них URL в списке GSC — ${pageOnlyPast.length}` +
      ' (страницы будут 200 впервые/снова; тестовые — noindex)',
  );
  // --- Клоны дедупа: обычную архивную страницу НЕ рендерим ---------------
  // До 10.12.2026 страница клона шла тем же архивным циклом: self-canonical,
  // hreflang-пара и (в окне индексируемости) место в sitemap — отсюда 56 групп
  // одинаковых <title> в индексе (115 URL). Адрес клона обязан канонизироваться
  // на keeper'а, поэтому страницу пишет путь алиасов (src: 'dedupe' ниже): мета
  // keeper'а + #seo-alias-map. Skip возможен только если у keeper'а есть
  // ОБЫЧНАЯ страница этой сборки — иначе canonical вёл бы в несуществующий URL,
  // и поведение остаётся прежним (self-canonical).
  const keeperPageIds = new Set(
    [...events, ...allPast].map((e) => String(e.id).toLowerCase()),
  );
  const dedupeCloneRows = [];
  for (const [cloneId, info] of dupDropped) {
    const cloneLower = String(cloneId).toLowerCase();
    if (!pageOnlyIds.has(cloneLower)) continue;
    const keptLower = String(info.keptId).toLowerCase();
    if (!keeperPageIds.has(keptLower)) continue;
    dedupeCloneRows.push({ cloneId: cloneLower, keptId: keptLower });
  }
  const clonePageSkipIds = new Set(dedupeCloneRows.map((r) => r.cloneId));
  if (dedupeCloneRows.length) {
    console.log(
      `  клонов дедупа переведено на canonical keeper'а (через страницу-алиас): ${dedupeCloneRows.length}`,
    );
    for (const r of dedupeCloneRows.slice(0, 20)) {
      console.log(`    клон ${r.cloneId} ← ${r.keptId}`);
    }
    if (dedupeCloneRows.length > 20) {
      console.log(`    … ещё клонов: ${dedupeCloneRows.length - 20}`);
    }
  }
  // Страницы «ради старого URL» (pageOnly) из консолидации архивных дублей
  // ИСКЛЮЧЕНЫ: их keeper уже определён дедупом (dupKeptByClone), и второй
  // матчер-кластер мог выбрать keeper'ом саму копию — тогда canonical ходил по
  // кругу (копия → главная копия → копия), а страница-алиас перезаписывала
  // живую страницу. Один источник истины: дедуп.
  const clusterInput = [
    ...events,
    ...allPastPages.filter((ev) => !pageOnlyIds.has(String(ev.id).toLowerCase())),
  ];

  // --- Консолидация архивных дублей: кластеры по ЖИВЫМ и АРХИВНЫМ карточкам ---
  // Прежний поиск keeper'а шёл только по liveByDay (живые карточки). Частый
  // кипрский случай — обе копии события (греческий агрегатор ↔ RU/EN) уже в
  // архиве: keeper не находился, обе страницы оставались self-canonical и обе
  // стояли в sitemap (прод 23.11.2026: 20 таких URL, 64 группы дублей title).
  // Теперь индексируем [...events, ...allPastPages] по liveDupe.dayKey, внутри
  // группы дня+города прогоняем пары теми же матчерами и объединяем в кластеры
  // union-find — 3+ копии дают ОДНОГО keeper'а (canonical за один шаг, без
  // цепочек лузер → лузер).
  // Keeper: живая карточка > меньший created_at > меньший id.
  // Живые карточки НЕ консолидируются (их дубли — работа дедупа): все активные
  // остаются self-canonical и в sitemap, лузерами могут быть только архивы.
  const liveIdSet = new Set(events.map((ev) => String(ev.id).toLowerCase()));
  const dupeIndex = new Map(); // dayKey → карточки (живые + архивные)
  const dupeById = new Map(); // id (lower) → карточка
  for (const ev of clusterInput) {
    if (!ev || typeof ev.id !== 'string') continue;
    const k = liveDupe.dayKey(ev);
    if (!dupeIndex.has(k)) dupeIndex.set(k, []);
    dupeIndex.get(k).push(ev);
    dupeById.set(String(ev.id).toLowerCase(), ev);
  }
  const ufParent = new Map();
  const ufFind = (start) => {
    let root = start;
    while (ufParent.get(root) !== root) root = ufParent.get(root);
    let cur = start;
    while (ufParent.get(cur) !== root) {
      const next = ufParent.get(cur);
      ufParent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const ufUnion = (a, b) => {
    const ra = ufFind(a);
    const rb = ufFind(b);
    if (ra !== rb) ufParent.set(rb, ra);
  };
  // Порядок матчеров зафиксирован ТЗ; вызов в обе стороны — матчеры местами
  // несимметричны (порядок аргументов влияет на токены адреса).
  const dupeMatchers = [
    liveDupe.liveCrossSourceMatch,
    liveDupe.liveDupeMatch,
    liveDupe.liveAbbrevMatch,
    liveDupe.liveLangPlaceMatch,
  ];
  for (const group of dupeIndex.values()) {
    const uniq = [];
    for (const ev of group) {
      const id = String(ev.id).toLowerCase();
      if (ufParent.has(id)) continue;
      ufParent.set(id, id);
      uniq.push(ev);
    }
    for (let i = 0; i < uniq.length; i += 1) {
      for (let j = i + 1; j < uniq.length; j += 1) {
        const a = uniq[i];
        const b = uniq[j];
        let hit = null;
        for (const m of dupeMatchers) {
          hit = m(a, b) || m(b, a);
          if (hit) break;
        }
        if (hit) ufUnion(String(a.id).toLowerCase(), String(b.id).toLowerCase());
      }
    }
  }
  const dupeClusters = new Map(); // root → карточки кластера
  for (const id of ufParent.keys()) {
    const root = ufFind(id);
    if (!dupeClusters.has(root)) dupeClusters.set(root, []);
    dupeClusters.get(root).push(dupeById.get(id));
  }
  const keeperOfCluster = (members) => {
    const live = members.filter((ev) => liveIdSet.has(String(ev.id).toLowerCase()));
    const pool = live.length ? live : members;
    return [...pool].sort((a, b) => {
      const ca = String(a.created_at || '~');
      const cb = String(b.created_at || '~');
      if (ca !== cb) return ca.localeCompare(cb);
      return String(a.id).localeCompare(String(b.id));
    })[0];
  };
  const keeperByLoserId = new Map(); // id лузера (lower) → keeper-карточка
  const consolidatedIds = new Set(); // архивные карточки с canonical на другую страницу
  const consolidatedClusters = []; // для лога сборки
  let keeperLiveClusters = 0;
  let keeperArchiveClusters = 0;
  for (const members of dupeClusters.values()) {
    if (members.length < 2) continue;
    const keeper = keeperOfCluster(members);
    const keeperId = String(keeper.id).toLowerCase();
    const keeperIsLive = liveIdSet.has(keeperId);
    const losers = members.filter((ev) => {
      const id = String(ev.id).toLowerCase();
      if (id === keeperId) return false;
      if (liveIdSet.has(id)) return false; // живые не консолидируем
      return true;
    });
    if (!losers.length) continue;
    if (keeperIsLive) keeperLiveClusters += 1;
    else keeperArchiveClusters += 1;
    consolidatedClusters.push({ keeper, keeperIsLive, losers });
    for (const ev of losers) {
      const id = String(ev.id).toLowerCase();
      keeperByLoserId.set(id, keeper);
      consolidatedIds.add(id);
    }
  }
  // Архивные карточки, которые остаются обычными (self-canonical) — только они
  // могут попадать во внутренние блоки ссылок (похожие, хронология, городской
  // архив, профиль организатора): на консолидированный URL не ведёт ни одна
  // внутренняя ссылка (ТЗ, п. E). Сами страницы остаются 200, без редиректа и
  // noindex — как и раньше.
  const pastForLinks = allPast.filter(
    (ev) => !consolidatedIds.has(String(ev.id).toLowerCase()),
  );
  // Keeper-страница своего языка: EN-версия лузера ведёт на EN-страницу
  // keeper'а, если у него есть title_en, иначе на его RU-адрес.
  const keeperCanonical = (keeper, lang) => {
    if (lang === 'en' && eventHasEn(keeper)) {
      return `${SITE_URL}/en/event/${keeper.id}/${eventSlug(keeper, 'en')}/`;
    }
    return `${SITE_URL}/event/${keeper.id}/${eventSlug(keeper, 'ru')}/`;
  };

  // Публичные профили организаторов считаем ДО сборки страниц событий: ссылку
  // «Организатор» печатает eventSeoHtml, а страницы профилей пишутся позже —
  // оба решения берут ответ отсюда (orgProfilePublished).
  //
  // Кандидаты = (а) владельцы активных и архивных событий + (б) ВСЕ публичные
  // профили из RPC list_public_orgs (заполненный display_name, роль org, не
  // заблокирован) — иначе организация с профилем, но БЕЗ событий вообще не
  // получала страницу /org/<id>/ (URL из GSC висел 404). RPC недоступен
  // (миграция не применена) — работаем по владельцам событий, сборка не падает.
  const orgOwnerIds = [
    ...new Set(
      [...events, ...allPastPages]
        .map((ev) => (typeof ev.owner_id === 'string' ? ev.owner_id : ''))
        .filter((id) => id.length > 0),
    ),
  ];
  const orgsSnapshot = loadOrgsSnapshot();
  let publicOrgsExtra = 0;
  {
    const { data, error } = await db.rpc('list_public_orgs');
    if (error) {
      console.log(
        `  list_public_orgs недоступен (${logErr(error)}) — кандидаты только владельцы событий.`,
      );
    } else {
      for (const row of data ?? []) {
        const id = typeof row?.id === 'string' ? row.id : '';
        if (!id || orgOwnerIds.includes(id)) continue;
        orgOwnerIds.push(id);
        publicOrgsExtra += 1;
      }
      console.log(
        `  публичных профилей в БД: ${(data ?? []).length} (+${publicOrgsExtra} без событий)`,
      );
    }
  }
  // Аварийный режим: профили из снапшота — и как кандидаты, и как источник
  // данных. Без этого при заблокированной БД страницы организаторов снимались.
  if (orgsSnapshot.size) {
    for (const id of orgsSnapshot.keys()) {
      if (!orgOwnerIds.includes(id)) {
        orgOwnerIds.push(id);
        publicOrgsExtra += 1;
      }
    }
    console.log(`  профилей организаторов в снапшоте: ${orgsSnapshot.size}`);
  }
  const orgEventCount = new Map();
  for (const ev of [...events, ...allPastPages]) {
    if (typeof ev.owner_id !== 'string' || !ev.owner_id) continue;
    orgEventCount.set(ev.owner_id, (orgEventCount.get(ev.owner_id) ?? 0) + 1);
  }
  const orgProfiles = new Map();
  for (const id of orgOwnerIds) {
    // Сначала живая БД; если она недоступна — профиль из снапшота orgs.json.
    let profile = null;
    const { data, error } = await db
      .rpc('get_org_profile', { p_org_id: id })
      .maybeSingle();
    if (error) {
      profile = orgsSnapshot.get(id) ?? null;
      if (!profile) {
        console.log(`  /org/${id}: пропущен (${logErr(error)})`);
        continue;
      }
      console.log(`  /org/${id}: из снапшота (${logErr(error)})`);
    } else {
      profile = data ?? null;
    }
    const reason = orgSkipReason(profile, (orgEventCount.get(id) ?? 0) > 0);
    if (reason) {
      console.log(`  /org/${id}: не публикуется — ${reason}`);
      continue;
    }
    PUBLISHED_ORG_IDS.add(id);
    orgProfiles.set(id, profile);
    const dn = typeof profile?.display_name === 'string' ? profile.display_name.trim() : '';
    if (dn) ORG_DISPLAY_NAMES.set(id, dn);
  }
  console.log(
    `  профили организаторов: кандидатов ${orgOwnerIds.length}, публикуется ${PUBLISHED_ORG_IDS.size}`,
  );
  // Манифест публичных профилей для SPA: карточка события показывает переход на
  // /org/<id>/ ТОЛЬКО для id из этого списка. Решение одно и то же у статики и у
  // клиента (раньше клик в карточке вёл на 404 — в статике ссылку уже поправили,
  // теперь выровнен и клиент). Файл лежит в dist и уезжает на gh-pages.
  // Имена — в том же манифесте: хаб /for-organizers/ печатает подписи из него
  // (статика и SPA показывают ровно одно и то же, без N+1 RPC на клиенте).
  const orgManifest = [...PUBLISHED_ORG_IDS]
    .map((id) => {
      const name = ORG_DISPLAY_NAMES.get(id) ?? '';
      return name ? { id, name, nameEn: latinizeOrgName(name) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  writeFileSync(
    join(DIST, 'published-orgs.json'),
    `${JSON.stringify({
      generatedAt: TODAY_ISO,
      ids: [...PUBLISHED_ORG_IDS].sort(),
      orgs: orgManifest,
    })}\n`,
  );
  console.log(`  dist/published-orgs.json: ${PUBLISHED_ORG_IDS.size} профилей`);

  // «Живой» набор ссылок из контента (статьи, /about/, /for-organizers/):
  // РОВНО активные события list_active_events — тот же набор, что грузит SPA
  // (src/pages/Blog.tsx, api.listEvents). Архивные страницы существуют, но
  // вести на них из статей нельзя: слои расходились (статика отдавала 5
  // ссылок, SPA — 2), а deиндексированный архив в тексте выглядит как живое
  // событие. Ссылка на событие вне набора рендерится текстом (deadEventLinks).
  const liveEventsById = new Map(events.map((e) => [String(e.id).toLowerCase(), e]));
  const activeIds = new Set(liveEventsById.keys());
  const linkCtx = (context) => ({ activeIds, eventsById: liveEventsById, context });

  // Картинки событий: og:image и JSON-LD image должны указывать на ЖИВОЕ
  // изображение (мёртвая ссылка = пустое превью при шаринге и Event без
  // картинки в rich-результате). Пробы — ДО генерации страниц, только для
  // уникальных URL: [images] probed N unique, dead M -> LOGO_URL. null —
  // сборка без внешней сети, подмена отключена (см. resolveEventImages).
  // Прошедшие события тоже проходят пробу: их страницы живут в индексе и
  // делятся в мессенджерах так же, как активные.
  mark('данные: активные + прошедшие + снимки');
  const imageMap = await resolveEventImages([...events, ...allPastPages]);
  mark('пробы картинок');

  const baseHtml = readFileSync(join(DIST, 'index.html'), 'utf8');
  const locs = [`${SITE_URL}/`];
  // Записи индексируемых страниц для поста-прохода уникальности <title>:
  // (lang, title) → коллизия → суффикс-различитель. Здесь же — материал для
  // dry-run отчёта похоже-копий.
  const titleRecords = [];

  // Категории из БД (тот же anon-ключ) и ячейки «город × категория» (Фаза 4):
  // нужны и для посадочных страниц, и для блока «Категории в городе» на
  // городских страницах, и для ссылки на категорию со страницы события.
  // Недоступны категории — страниц категорий нет, сборка не падает.
  const categories = await loadCategories(db);
  // id → категория (name_ru/name_en): нужно и для посадочных, и для ссылки на
  // категорию со страницы события, и для фактового описания (eventFactsText)
  const catById = new Map(categories.map((c) => [c.id, c]));
  const cells = buildCategoryCells(events, categories);

  // «Город × на этой неделе»: гейт считаем ДО городских страниц — на хабе
  // нужна ссылка только на существующую страницу (тот же гейт).
  for (const c of CITY_PAGES) {
    if (weekCityEvents(events, c.path, 'ru').length >= WEEK_MIN_EVENTS) {
      WEEK_READY_PATHS.add(c.path);
    }
  }
  console.log(
    `  «на этой неделе»: гейт пройден у ${WEEK_READY_PATHS.size} городов` +
      (WEEK_READY_PATHS.size ? ` (${[...WEEK_READY_PATHS].join(', ')})` : ''),
  );
  // План месячных посадочных: горизонт — текущий месяц и два следующих.
  // Считаем ДО городских страниц: на хабе нужны ссылки только на реальные
  // страницы («до 3 опубликованных месяцев»).
  const MONTH_PLAN = new Map();
  for (const c of CITY_PAGES) {
    const keys = monthHorizonKeys().filter(
      (key) => monthCityEvents(events, c.path, key, 'ru').length >= MONTH_MIN_EVENTS,
    );
    if (keys.length) {
      MONTH_PLAN.set(c.path, keys);
      MONTH_READY.set(c.path, keys);
    }
  }
  console.log(
    `  «город × месяц»: ${[...MONTH_PLAN.values()].reduce((n, a) => n + a.length, 0)} ячеек у ${MONTH_PLAN.size} городов`,
  );
  // План «город × категория × месяц» (батч 1: месяцы горизонта БЕЗ текущего).
  // Здесь же — ГЕЙТ УНИКАЛЬНОСТИ (до записи страниц): текст страницы
  // сравнивается с уже принятыми страницами той же ячейки (другие месяцы,
  // LCS-схожесть ≤ CATMONTH_SIM_LIMIT); не прошла — не публикуем и пишем в лог.
  // Результат (CATMONTH_READY) используют и запись страниц, и блоки ссылок на
  // месячных/категорийных/хабе — ссылок на 404 не бывает.
  const catMonthSkipped = [];
  const catMonthGateSkipped = [];
  let catMonthNewPages = 0;
  let catMonthKeptPages = 0;
  const cmSimMax = { ru: 0, en: 0 };
  // Отчёт гейта (ТЗ 1904): maxSimilarityNew — только новые страницы,
  // pairsOver — число пар > порога по всему опубликованному набору языка,
  // keptOver — kept-страницы, разошедшиеся > порога (не снимаем: гистерезис
  // важнее, но факт виден в отчёте и логе).
  const cmSimMaxNew = { ru: 0, en: 0 };
  const cmPairsOver = { ru: 0, en: 0 };
  const catMonthKeptOver = [];

  // ГИСТЕРЕЗИС (стабильность набора, ТЗ 152/153): страница, опубликованная в
  // этом месяце, остаётся, пока у ячейки ≥3 активных события (для EN — ≥3
  // EN-событий) и месяц не прошёл. Манифест — scripts/data/catmonth-ready.json
  // (коммитит CI) + зеркало public/data/catmonth-ready.json. Новые ячейки
  // допускаются только через гейт 0.60. Первый прогон — с чистым манифестом.
  const cmPrev = (readCatMonthManifest().items) || {};
  const cmMonthAlive = (mk) => {
    const w = monthWindow(mk);
    return Boolean(w) && String(w.end) >= TODAY_ISO;
  };

  for (const c of CITY_PAGES) {
    for (const cat of categories) {
      if (!cat || typeof cat.id !== 'string' || !cat.id) continue;
      for (const mk of catMonthKeys()) {
        const itemsRu = catMonthEvents(events, c.path, cat.id, mk, 'ru');
        if (itemsRu.length < CATMONTH_MIN_EVENTS) continue;
        const cmKey = catMonthKeyOf(c.path, cat.id, mk);
        const prevFlags = cmPrev[cmKey] || {};
        const alive = cmMonthAlive(mk);
        // ключ гейта — язык: новая страница сравнивается со ВСЕМИ уже принятыми
        // в этой сборке страницами класса того же языка (max ≤ 0.60)
        const blockRu = catMonthPageHtml({
          cityPath: c.path,
          cat,
          lang: 'ru',
          monthKey: mk,
          items: itemsRu,
          total: itemsRu.length,
          crossTitles: catMonthCrossTitles(events, c.path, cat.id, 'ru'),
        });
        const textRu = seoBlockText(blockRu.html);
        let worstRu = 0;
        let worstPeerRu = '';
        let overRu = 0;
        for (const peer of CATMONTH_TEXTS.get('ru') || []) {
          const sim = textSimilaritySym(textRu, peer.text);
          if (sim > CATMONTH_SIM_LIMIT) overRu += 1;
          if (sim > worstRu) {
            worstRu = sim;
            worstPeerRu = peer.key;
          }
        }
        // RU и EN оцениваются НЕЗАВИСИМО (ТЗ 156): провал русского текста не
        // запрещает английскую страницу — и наоборот. Ключ сравнения по-прежнему
        // язык, порог 0.60, гистерезис тот же.
        const ready = { ru: false, en: false };
        const keepRu = Boolean(prevFlags.ru) && alive;
        if (!keepRu && worstRu > CATMONTH_SIM_LIMIT) {
          catMonthSkipped.push(`${c.path}/${cat.id}/${mk} RU ${worstRu.toFixed(3)} vs ${worstPeerRu}`);
          catMonthGateSkipped.push({ key: cmKey, lang: 'ru', worst: Number(worstRu.toFixed(3)), peer: worstPeerRu });
          console.log(
            `  «категория × месяц»: ${c.path}/${cat.id}/${mk} RU пропущена — схожесть ${worstRu.toFixed(3)} > ${CATMONTH_SIM_LIMIT} с ${worstPeerRu}`,
          );
        } else {
          if (worstRu > cmSimMax.ru) cmSimMax.ru = worstRu;
          // pairsOver — только по ОПУБЛИКОВАННОМУ набору: пары с пропущенной
          // (неопубликованной) страницей в отчёт не идут.
          cmPairsOver.ru += overRu;
          ready.ru = true;
          if (!CATMONTH_TEXTS.has('ru')) CATMONTH_TEXTS.set('ru', []);
          CATMONTH_TEXTS.get('ru').push({ key: cmKey, monthKey: mk, text: textRu });
          if (keepRu) {
            catMonthKeptPages += 1;
            if (worstRu > CATMONTH_SIM_LIMIT) {
              catMonthKeptOver.push({ key: cmKey, lang: 'ru', worst: Number(worstRu.toFixed(3)), peer: worstPeerRu });
              console.log(
                `  «категория × месяц»: ${c.path}/${cat.id}/${mk} RU kept, но схожесть ${worstRu.toFixed(3)} > ${CATMONTH_SIM_LIMIT} с ${worstPeerRu} — страница остаётся (гистерезис)`,
              );
            }
          } else {
            catMonthNewPages += 1;
            if (worstRu > cmSimMaxNew.ru) cmSimMaxNew.ru = worstRu;
          }
        }

        const itemsEn = catMonthEvents(events, c.path, cat.id, mk, 'en');
        if (itemsEn.length >= CATMONTH_MIN_EVENTS) {
          const blockEn = catMonthPageHtml({
            cityPath: c.path,
            cat,
            lang: 'en',
            monthKey: mk,
            items: itemsEn,
            total: itemsEn.length,
            crossTitles: catMonthCrossTitles(events, c.path, cat.id, 'en'),
          });
          const textEn = seoBlockText(blockEn.html);
          let worstEn = 0;
          let worstPeerEn = '';
          let overEn = 0;
          for (const peer of CATMONTH_TEXTS.get('en') || []) {
            const sim = textSimilaritySym(textEn, peer.text);
            if (sim > CATMONTH_SIM_LIMIT) overEn += 1;
            if (sim > worstEn) {
              worstEn = sim;
              worstPeerEn = peer.key;
            }
          }
          const keepEn = Boolean(prevFlags.en) && alive;
          if (!keepEn && worstEn > CATMONTH_SIM_LIMIT) {
            catMonthSkipped.push(`en/${c.path}/${cat.id}/${mk} ${worstEn.toFixed(3)} vs ${worstPeerEn}`);
            catMonthGateSkipped.push({ key: cmKey, lang: 'en', worst: Number(worstEn.toFixed(3)), peer: worstPeerEn });
            console.log(
              `  «категория × месяц»: en/${c.path}/${cat.id}/${mk} пропущена — схожесть ${worstEn.toFixed(3)} > ${CATMONTH_SIM_LIMIT} с ${worstPeerEn}`,
            );
          } else {
            if (worstEn > cmSimMax.en) cmSimMax.en = worstEn;
            cmPairsOver.en += overEn;
            ready.en = true;
            if (!CATMONTH_TEXTS.has('en')) CATMONTH_TEXTS.set('en', []);
            CATMONTH_TEXTS.get('en').push({ key: cmKey, monthKey: mk, text: textEn });
            if (keepEn) {
              catMonthKeptPages += 1;
              if (worstEn > CATMONTH_SIM_LIMIT) {
                catMonthKeptOver.push({ key: cmKey, lang: 'en', worst: Number(worstEn.toFixed(3)), peer: worstPeerEn });
                console.log(
                  `  «категория × месяц»: en/${c.path}/${cat.id}/${mk} kept, но схожесть ${worstEn.toFixed(3)} > ${CATMONTH_SIM_LIMIT} с ${worstPeerEn} — страница остаётся (гистерезис)`,
                );
              }
            } else {
              catMonthNewPages += 1;
              if (worstEn > cmSimMaxNew.en) cmSimMaxNew.en = worstEn;
            }
          }
        }
        if (ready.ru || ready.en) CATMONTH_READY.set(cmKey, ready);
      }
    }
  }
  if (catMonthSkipped.length) {
    console.log(
      `  «категория × месяц»: пропущено по уникальности (> ${CATMONTH_SIM_LIMIT}) ${catMonthSkipped.length}: ${catMonthSkipped.join('; ')}`,
    );
  }
  {
    const publishedPages =
      [...CATMONTH_READY.values()].filter((v) => v.ru).length +
      [...CATMONTH_READY.values()].filter((v) => v.en).length;
    console.log(
      `  «город × категория × месяц» (${catMonthKeys().join(', ')}): ${CATMONTH_READY.size} ячеек, страниц ${publishedPages} (новых по гейту ${catMonthNewPages}, по гистерезису ${catMonthKeptPages}); max схожесть RU ${cmSimMax.ru.toFixed(3)}, EN ${cmSimMax.en.toFixed(3)}; новых RU ${cmSimMaxNew.ru.toFixed(3)}, EN ${cmSimMaxNew.en.toFixed(3)}; пар > ${CATMONTH_SIM_LIMIT}: RU ${cmPairsOver.ru}, EN ${cmPairsOver.en}; keptOver ${catMonthKeptOver.length}`,
    );
    // Манифест гистерезиса: только записанные ячейки и только непрошедшие месяцы
    // (иначе набор «залипал» бы на снятых страницах).
    try {
      const items = {};
      for (const [key, flags] of CATMONTH_READY) {
        const mk = key.split('|')[2];
        const w = monthWindow(mk);
        if (!w || String(w.end) < TODAY_ISO) continue;
        const prevCell = cmPrev[key] || {};
        items[key] = { ru: Boolean(flags.ru), en: Boolean(flags.en), since: prevCell.since || TODAY_ISO };
      }
      const manifestJson = JSON.stringify({ generated_at: BUILD_NOW_ISO, items }, null, 1);
      writeFileSync(CATMONTH_MANIFEST_FILE, manifestJson);
      mkdirSync(join(ROOT, 'public/data'), { recursive: true });
      writeFileSync(join(ROOT, 'public/data/catmonth-ready.json'), manifestJson);
      mkdirSync(join(DIST, 'data'), { recursive: true });
      writeFileSync(join(DIST, 'data/catmonth-ready.json'), manifestJson);

      // Отчёт гейта публикуется с сайтом: приёмка не зависит от логов сборки.
      const published = [];
      for (const [key, flags] of CATMONTH_READY) {
        if (flags.ru) published.push(`${key}|ru`);
        if (flags.en) published.push(`${key}|en`);
      }
      const report = {
        generated_at: BUILD_NOW_ISO,
        published,
        skipped: catMonthGateSkipped,
        maxSimilarity: { ru: Number(cmSimMax.ru.toFixed(3)), en: Number(cmSimMax.en.toFixed(3)) },
        maxSimilarityNew: { ru: Number(cmSimMaxNew.ru.toFixed(3)), en: Number(cmSimMaxNew.en.toFixed(3)) },
        pairsOver: cmPairsOver.ru + cmPairsOver.en,
        pairsOverByLang: { ru: cmPairsOver.ru, en: cmPairsOver.en },
        keptOver: catMonthKeptOver,
        cells: CATMONTH_READY.size,
        new: catMonthNewPages,
        kept: catMonthKeptPages,
      };
      writeFileSync(join(DIST, 'data/catmonth-gate.json'), JSON.stringify(report, null, 1));
    } catch (err) {
      console.warn(`[catmonth] манифест/отчёт не записаны: ${err.message}`);
    }
  }
  // Снимок состава месяцев ДЛЯ SPA-блока «Другие месяцы»: ровно те ключи, для
  // которых эта сборка записала страницы (RU — MONTH_READY, EN — те же ключи
  // после EN-гейта, как в monthSiblingKeys). SPA не должен считать горизонт от
  // new Date(): после смены месяца он вставлял бы ссылки на несуществующие
  // страницы (404). Файл пишется КАЖДУЮ сборку — публикация gh-pages идёт с
  // keep_files:false, иначе он пропадёт.
  {
    const monthReadyOut = {};
    for (const c of CITY_PAGES) {
      const keys = MONTH_READY.get(c.path) || [];
      if (!keys.length) continue;
      const sorted = [...keys].sort((a, b) =>
        String(monthWindow(a)?.start || '').localeCompare(String(monthWindow(b)?.start || '')),
      );
      monthReadyOut[c.path] = {
        ru: sorted,
        en: sorted.filter(
          (key) => monthCityEvents(events, c.path, key, 'en').length >= MONTH_MIN_EVENTS,
        ),
      };
    }
    mkdirSync(join(DIST, 'data'), { recursive: true });
    writeFileSync(
      join(DIST, 'data', 'month-ready.json'),
      `${JSON.stringify(monthReadyOut, null, 2)}\n`,
    );
    console.log(
      `  месяцы → /data/month-ready.json: ${Object.keys(monthReadyOut).length} городов / ${Object.values(
        monthReadyOut,
      ).reduce((n, v) => n + v.ru.length + v.en.length, 0)} пар`,
    );
  }
  console.log(
    `  категорий: ${categories.length}, ячеек «город × категория» (>=${MIN_CATEGORY_EVENTS}): ${cells.size}`,
  );
  // <lastmod> для sitemap: у активных событий — updated_at (activeLastmod),
  // у остальных по умолчанию дата сборки (TODAY_ISO); статьи блога
  // и /blog/ перекрываются датой публикации статьи (lastmods.set ниже)
  const lastmods = new Map();

  // Архив В ОКНЕ ИНДЕКСИРУЕМОСТИ (ARCHIVE_INDEX_WINDOW_DAYS) — единственный
  // источник ВИДИМЫХ ссылок на архивные страницы (решение 06.11.2026: тонкий
  // архив не индексируем). Страницы старше окна отдают 200 с noindex,follow, но
  // ссылок на них в блоках нет: набор ссылок == набор sitemap.
  // Не путать с хронологией архива (chrono): она держит входящие ссылки у
  // старых страниц и работает по всему архиву.
  const allPastInWindow = pastForLinks.filter(archiveBlockShowable);

  // Архив по городам для блока «Прошедшие события» на городских страницах:
  // 20 самых свежих ОПУБЛИКОВАННЫХ архивных страниц города в окне (RU; для EN —
  // только события с EN-версией). Это вход в архив для посетителя и краулера:
  // до 21.09.2026 архив был достижим лишь через sitemap.
  const archiveByCityRu = new Map();
  const archiveByCityEn = new Map();
  for (const ev of [...allPastInWindow].sort((a, b) =>
    (eventLastDay(b) || '').localeCompare(eventLastDay(a) || ''),
  )) {
    const crumb = cityCrumb(ev.city);
    if (!crumb) continue;
    if (!archiveByCityRu.has(crumb.path)) archiveByCityRu.set(crumb.path, []);
    if (archiveByCityRu.get(crumb.path).length < 20) archiveByCityRu.get(crumb.path).push(ev);
    if (eventHasEn(ev)) {
      if (!archiveByCityEn.has(crumb.path)) archiveByCityEn.set(crumb.path, []);
      if (archiveByCityEn.get(crumb.path).length < 20) archiveByCityEn.get(crumb.path).push(ev);
    }
  }

  // Архив ВОССТАНОВЛЕННЫХ ячеек «город × категория» (RESTORED_CELLS): до
  // RESTORED_ARCHIVE_LIMIT свежих ОПУБЛИКОВАННЫХ прошедших событий пары —
  // наполнение страниц, которые держим в индексе при недоборе активных событий
  // (блок «Прошедшие события этой категории в <городе>»). Набор — из уже
  // очищенного архива (тестовые записи и дубли-копии исключены санитарией:
  // их страниц нет, ссылка вела бы в 404).
  const pastByCell = new Map();
  for (const ev of [...pastForLinks].sort((a, b) =>
    (eventLastDay(b) || '').localeCompare(eventLastDay(a) || ''),
  )) {
    // Окно ВИДИМЫХ блоков «Прошедшие события» (не индексируемости): ссылки
    // из блока ведут на архивные страницы (теперь всегда noindex) — допустимо
    // (ТЗ 1905), состав блока как был.
    if (!archiveBlockShowable(ev)) continue;
    const crumb = cityCrumb(ev.city);
    if (!crumb || typeof ev.category_id !== 'string' || !ev.category_id) continue;
    const k = cellKey(crumb.path, ev.category_id);
    if (!RESTORED_CELL_SET.has(k)) continue;
    if (!pastByCell.has(k)) pastByCell.set(k, []);
    const list = pastByCell.get(k);
    if (list.length < RESTORED_ARCHIVE_LIMIT) {
      list.push({ ev, date: String(eventLastDay(ev) ?? '') });
    }
  }
  {
    const empty = [...RESTORED_CELL_SET].filter((k) => !(pastByCell.get(k) ?? []).length);
    console.log(
      `  архив восстановленных ячеек: ${pastByCell.size} из ${RESTORED_CELL_SET.size} с прошедшими событиями` +
        (empty.length ? ` (без архива: ${empty.join(', ')})` : ''),
    );
  }

  // Города: canonical/og:url — со слэшем (GitHub Pages отдаёт 200 только
  // на /bali/, без слэша — 301). Плюс видимый SEO-блок в body (RU) — тот же
  // текст, что SPA рисует из i18n (citySeo.<path>.*) на городском виде.
  // В блоке — ближайшие события города (до MAX_CITY_EVENTS): город события
  // распознаётся cityCrumb(ev.city) (тот же путь, что у городской страницы,
  // не распознано → событие в блоки не попадает), сортировка по дате
  // ближайшего вхождения (nextOccurrenceDate, как в JSON-LD).
  // Парные страницы (RU↔EN) получают hreflang-блок из ТРЁХ аннотаций в
  // порядке self → пара → x-default (как SPA: src/lib/seo.ts hreflangPairsFor,
  // и как xhtml:link в sitemap). Google и Яндекс требуют ссылку страницы на
  // саму себя в блоке hreflang, поэтому в КАЖДЫЙ массив ниже первым идёт
  // self: hreflang языка страницы + href = canonical этой же страницы.
  // Непарные страницы (событие без перевода, /org/<id>/, 404) hreflang не
  // передают — блока на них нет (поведение не менялось).
  // Пример RU-версии: ru → сама страница, en → /en/<path>/, x-default → /en/.
  const enRoot = `${SITE_URL}/en/`;
  // Пары для sitemap-xhtml: ruUrl -> enUrl (заполняются по ходу)
  const hreflangPairs = new Map();
  for (const c of CITY_PAGES) {
    const url = `${SITE_URL}/${c.path}/`;
    const enUrl = `${SITE_URL}/en/${c.path}/`;
    const seo = CITY_SEO[c.path];
    const cityEvsAll = events
      .filter(
        (ev) =>
          ev &&
          typeof ev.id === 'string' &&
          typeof ev.title === 'string' &&
          ev.title &&
          (c.path === 'cyprus'
            ? CYPRUS_PAGE_PATHS.has(cityCrumb(ev.city)?.path)
            : cityCrumb(ev.city)?.path === c.path),
      )
      .sort((a, b) =>
        String(nextOccurrenceDate(a, TODAY_ISO)).localeCompare(
          String(nextOccurrenceDate(b, TODAY_ISO)),
        ),
      );
    // Витрина «Ближайшие события»: только события с будущим вхождением или
    // ещё идущие. Прошедшие остаются в базе/архивном блоке, но не здесь.
    const cityUpcoming = cityEvsAll.filter((ev) => isUpcomingOrOngoing(ev, TODAY_ISO));
    const cityEvs = cityUpcoming.slice(0, MAX_CITY_EVENTS);
    const cityEvsRest = cityUpcoming.slice(MAX_CITY_EVENTS, MAX_CITY_EVENTS + MAX_CITY_REST_EVENTS);
    // JSON-LD городской страницы: CollectionPage + ItemList ближайших событий +
    // BreadcrumbList «Главная > Кипр > Афиша» + FAQPage (если есть faq)
    const cityLd = seo ? cityJsonLd(seo, cityEvs, c.path, 'ru') : null;
    writePage(baseHtml, c.path, {
      lang: 'ru',
      title: c.title,
      description: c.description,
      canonical: url,
      ogTitle: c.title,
      ogDescription: c.description,
      ogUrl: url,
      ogImage: LOGO_URL,
      jsonLd: cityLd,
      hreflang: [
        { hreflang: 'ru', href: url },
        { hreflang: 'en', href: enUrl },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: seo
        ? citySeoHtml(seo, cityEvs, cityCategoriesHtml(c.path, 'ru', cells).html, c.path, cityEvsRest) +
          (c.path === 'cyprus' ? cyprusCitiesHtml('ru') : '') +
          cityArchiveBlockHtml(c.path, 'ru', archiveByCityRu.get(c.path) ?? [])
        : null,
      // Мобильное интро в статике: превью карты города (как в SPA
      // Home.tsx: slugify(city) — для этих городов совпадает с c.path)
      introPreview: introPreviewPath(c.path),
    });
    locs.push(url);
    hreflangPairs.set(url, enUrl);
    console.log(`  /${c.path}/index.html (событий в блоке: ${cityEvs.length})`);
  }

  // EN-версии городов: /en/<path>/ — lang="en", EN-тексты (CITY_SEO_EN
  // синхронно с en.ts:574-633), EN-блок ближайших событий (только события
  // с EN-версией: title_en непуст ИЛИ source_lang='en'; ссылки в Фазе 1 —
  // на живые RU-страницы события, см. citySeoHtmlEn). hreflang: ru → RU-версия.
  for (const c of CITY_PAGES_EN) {
    const url = `${SITE_URL}/en/${c.path}/`;
    const ruUrl = `${SITE_URL}/${c.path}/`;
    const seo = CITY_SEO_EN[c.path];
    const cityEvsAll = events
      .filter(
        (ev) =>
          ev &&
          typeof ev.id === 'string' &&
          typeof ev.title === 'string' &&
          ev.title &&
          (c.path === 'cyprus'
            ? CYPRUS_PAGE_PATHS.has(cityCrumb(ev.city)?.path)
            : cityCrumb(ev.city)?.path === c.path) &&
          eventHasEn(ev),
      )
      .sort((a, b) =>
        String(nextOccurrenceDate(a, TODAY_ISO)).localeCompare(
          String(nextOccurrenceDate(b, TODAY_ISO)),
        ),
      );
    const cityUpcomingEn = cityEvsAll.filter((ev) => isUpcomingOrOngoing(ev, TODAY_ISO));
    const cityEvs = cityUpcomingEn.slice(0, MAX_CITY_EVENTS);
    const cityEvsRest = cityUpcomingEn.slice(MAX_CITY_EVENTS, MAX_CITY_EVENTS + MAX_CITY_REST_EVENTS);
    const cityLdEn = seo ? cityJsonLd(seo, cityEvs, c.path, 'en') : null;
    writePage(baseHtml, `en/${c.path}`, {
      lang: 'en',
      title: c.title,
      description: c.description,
      canonical: url,
      ogTitle: c.title,
      ogDescription: c.description,
      ogUrl: url,
      ogImage: LOGO_URL,
      jsonLd: cityLdEn,
      hreflang: [
        { hreflang: 'en', href: url },
        { hreflang: 'ru', href: ruUrl },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: seo
        ? citySeoHtmlEn(seo, cityEvs, cityCategoriesHtml(c.path, 'en', cells).html, c.path, cityEvsRest) +
          (c.path === 'cyprus' ? cyprusCitiesHtml('en') : '') +
          cityArchiveBlockHtml(c.path, 'en', archiveByCityEn.get(c.path) ?? [])
        : null,
      // Мобильное интро (EN-версия текстов по lang='en'), то же превью карты
      introPreview: introPreviewPath(c.path),
    });
    locs.push(url);
    console.log(`  /en/${c.path}/index.html (EN-событий в блоке: ${cityEvs.length})`);
  }

  // Посадочные страницы «город × категория» (Фаза 4, батч 1): RU /<city>/<cat>/
  // и EN /en/<city>/<cat>/ для каждой ячейки с >= MIN_CATEGORY_EVENTS активными
  // событиями (ячейки собраны выше из того же набора list_active_events).
  // Список событий и ItemList — ТОЛЬКО события с EN-версией на EN-странице
  // (их карточки сгенерированы пре-рендером → все ссылки отдают 200; событие
  // без перевода на EN-странице не выводим). EN-страница создаётся, если после
  // этого фильтра осталось >= MIN_CATEGORY_EVENTS событий, иначе её нет.
  let pageCategories = 0;
  let pageCategoriesEn = 0;
  let restoredPages = 0;
  let restoredThin = 0;   // восстановленные thin: noindex, вне sitemap
  let ruOnlyRestored = 0; // восстановленные RU-only (EN-страницы нет) — 2 self-аннотации
  let ruOnlyOther = 0;    // прочие RU-only ячейки (EN-событий меньше порога) — 2 self-аннотации
  // EN-адреса RU-only ячеек: у ячейки есть RU-страница, а EN не публикуется
  // (EN-событий меньше MIN_CATEGORY_EVENTS). Такой адрес не попадает ни в
  // sitemap, ни в источники алиасов — ему пишется страница-алиас автоматически.
  const autoEnCellAliases = [];
  // --- «Город × на этой неделе» (§4.1.7 плана SEO) -----------------------
  // Окно [TODAY_ISO; +6 дней] по UTC. Гейт ≥3 событий в окне (EN — ≥3 с
  // английской версией), иначе страница не пишется и URL отдаёт 404.
  let weekPagesRu = 0;
  let weekPagesEn = 0;
  const weekBuilt = [];
  for (const c of CITY_PAGES) {
    if (!WEEK_READY_PATHS.has(c.path)) continue;
    const fullRu = weekCityEvents(events, c.path, 'ru');
    const listRu = fullRu.slice(0, WEEK_LIST_LIMIT);
    if (listRu.length < WEEK_MIN_EVENTS) continue;
    const totalRu = fullRu.length;
    const locRu = CITY_NAME_RU_LOCATIVE[c.path];
    const nameRu = CAT_CITY_CRUMB_RU[c.path] || c.path;
    const url = `${SITE_URL}/${c.path}/this-week/`;
    const enUrl = `${SITE_URL}/en/${c.path}/this-week/`;
    const blockRu = weekPageHtml({ cityPath: c.path, lang: 'ru', full: fullRu, cells, catById });
    const factsRu = weekFacts(fullRu, 'ru', cells, c.path, catById);
    // Диапазон недели в title — тот же, что у SPA (applyWeekMeta в src/lib/seo.ts):
    // окно считается от локального «сегодня» города, поэтому статика и SPA
    // совпадают и по датам, и по тексту тайтла.
    const startRu = cityTodayIso(c.path);
    const endRu = weekEndIso(c.path);
    const descRu = fitDescription(
      [
        `${totalRu} ${todayPlural(totalRu)} ${locRu}: ${factsRu.catNames.join(', ') || 'концерты, встречи и мастер-классы'}.`,
        factsRu.venues.length ? ` Площадки: ${factsRu.venues.join(', ')}.` : '',
        factsRu.free ? ` Бесплатных: ${factsRu.free}.` : '',
      ],
      ' Даты и цены — на карте MyPins.',
      false,
    );
    const titleRu = `События ${locRu} на этой неделе: ${weekRangeRu(startRu, endRu)} | MyPins`;
    const fullEn = weekCityEvents(events, c.path, 'en');
    const listEn = fullEn.slice(0, WEEK_LIST_LIMIT);
    const hasEn = listEn.length >= WEEK_MIN_EVENTS;
    writePage(baseHtml, `${c.path}/this-week`, {
      lang: 'ru',
      title: titleRu,
      description: descRu,
      canonical: url,
      ogTitle: titleRu,
      ogDescription: descRu,
      ogUrl: url,
      ogImage: LOGO_URL,
      jsonLd: weekJsonLd({
        cityPath: c.path,
        lang: 'ru',
        list: listRu,
        url,
        name: titleRu,
        description: descRu,
      }),
      hreflang: hasEn
        ? [
            { hreflang: 'ru', href: url },
            { hreflang: 'en', href: enUrl },
            { hreflang: 'x-default', href: enRoot },
          ]
        : [
            { hreflang: 'ru', href: url },
            { hreflang: 'x-default', href: url },
          ],
      bodySeo: blockRu.html,
    });
    locs.push(url);
    if (hasEn) hreflangPairs.set(url, enUrl);
    lastmods.set(url, cityTodayIso(c.path));
    weekPagesRu += 1;
    weekBuilt.push(`${c.path} RU ${listRu.length}/${totalRu}${hasEn ? ' +EN' : ''}`);

    if (hasEn) {
      const locEn = CAT_CITY_NAME_EN[c.path] || c.path;
      const blockEn = weekPageHtml({ cityPath: c.path, lang: 'en', full: fullEn, cells, catById });
      const factsEn = weekFacts(fullEn, 'en', cells, c.path, catById);
      const totalEn = fullEn.length;
      const descEn = fitDescription(
        [
          `${totalEn} ${totalEn === 1 ? 'event' : 'events'} in ${locEn}: ${factsEn.catNames.join(', ') || 'concerts, meetups, workshops'}.`,
          factsEn.venues.length ? ` Venues: ${factsEn.venues.join(', ')}.` : '',
          factsEn.free ? ` Free events: ${factsEn.free}.` : '',
        ],
        ' Dates and prices on the MyPins map.',
        true,
      );
      const titleEn = `Events in ${locEn} this week: ${weekRangeEn(startRu, endRu)} | MyPins`;
      writePage(baseHtml, `en/${c.path}/this-week`, {
        lang: 'en',
        title: titleEn,
        description: descEn,
        canonical: enUrl,
        ogTitle: titleEn,
        ogDescription: descEn,
        ogUrl: enUrl,
        ogImage: LOGO_URL,
        jsonLd: weekJsonLd({
          cityPath: c.path,
          lang: 'en',
          list: listEn,
          url: enUrl,
          name: titleEn,
          description: descEn,
        }),
        hreflang: [
          { hreflang: 'en', href: enUrl },
          { hreflang: 'ru', href: url },
          { hreflang: 'x-default', href: enRoot },
        ],
        bodySeo: blockEn.html,
      });
      locs.push(enUrl);
      lastmods.set(enUrl, cityTodayIso(c.path));
      weekPagesEn += 1;
    }
  }
  console.log(
    `  «на этой неделе»: страниц RU ${weekPagesRu}, EN ${weekPagesEn}` +
      (weekBuilt.length ? ` (${weekBuilt.join('; ')})` : ''),
  );

  // --- «Город × категория × месяц» (батч 1: январь/февраль 2027) ---------
  // Страницы пишутся только для ячеек из CATMONTH_READY (гейт >= 3 событий
  // ячейки в окне месяца); EN-версия — только при >= 3 EN-событий. Ячейка < 3
  // страницы не получает (URL → 404 — как у категорийных).
  let catMonthPagesRu = 0;
  let catMonthPagesEn = 0;
  const catMonthBuilt = [];
  for (const [cmKey, cmFlags] of CATMONTH_READY) {
    const [cmCity, cmCatId, cmMonth] = cmKey.split('|');
    const cmCat = catById.get(cmCatId);
    if (!cmCat) continue;
    const itemsRu = catMonthEvents(events, cmCity, cmCatId, cmMonth, 'ru');
    const itemsEn = catMonthEvents(events, cmCity, cmCatId, cmMonth, 'en');
    const url = `${SITE_URL}/${cmCity}/${cmCatId}/${cmMonth}/`;
    const enUrl = `${SITE_URL}/en/${cmCity}/${cmCatId}/${cmMonth}/`;
    // RU и EN пишутся независимо (ТЗ 156): у ячейки может быть только одна
    // языковая страница — тогда пара hreflang не ставится.
    const writeRu = Boolean(cmFlags.ru) && itemsRu.length >= CATMONTH_MIN_EVENTS;
    const writeEn = Boolean(cmFlags.en) && itemsEn.length >= CATMONTH_MIN_EVENTS;
    if (!writeRu && !writeEn) continue;

    if (writeRu) {
      const totalRu = itemsRu.length;
      const listRu = itemsRu.slice(0, CATMONTH_LIST_LIMIT);
      const fRu = catCellFacts(itemsRu, 'ru');
      const titleRu = catMonthTitle(cmCat, cmCity, 'ru', cmMonth);
      const descRu = catMonthDescription(cmCat, cmCity, 'ru', fRu, cmMonth);
      const blockRu = catMonthPageHtml({
        cityPath: cmCity,
        cat: cmCat,
        lang: 'ru',
        monthKey: cmMonth,
        items: itemsRu,
        total: totalRu,
        crossTitles: catMonthCrossTitles(events, cmCity, cmCatId, 'ru'),
      });
      writePage(baseHtml, `${cmCity}/${cmCatId}/${cmMonth}`, {
        lang: 'ru',
        title: titleRu,
        description: descRu,
        canonical: url,
        ogTitle: titleRu,
        ogDescription: descRu,
        ogUrl: url,
        ogImage: LOGO_URL,
        jsonLd: catMonthJsonLd({
          cityPath: cmCity,
          cat: cmCat,
          lang: 'ru',
          monthKey: cmMonth,
          items: listRu,
          total: totalRu,
          url,
          name: titleRu,
          description: descRu,
          faq: blockRu.faq,
        }),
        hreflang: writeEn
          ? [
              { hreflang: 'ru', href: url },
              { hreflang: 'en', href: enUrl },
              { hreflang: 'x-default', href: enRoot },
            ]
          : [
              { hreflang: 'ru', href: url },
              { hreflang: 'x-default', href: url },
            ],
        bodySeo: blockRu.html,
      });
      locs.push(url);
      if (writeEn) hreflangPairs.set(url, enUrl);
      lastmods.set(url, TODAY_ISO);
      catMonthPagesRu += 1;
      catMonthBuilt.push(`${cmCity}/${cmCatId}/${cmMonth} ${totalRu}${writeEn ? '+EN' : ''}`);
    }

    if (writeEn) {
      const totalEn = itemsEn.length;
      const listEn = itemsEn.slice(0, CATMONTH_LIST_LIMIT);
      const fEn = catCellFacts(itemsEn, 'en');
      const titleEn = catMonthTitle(cmCat, cmCity, 'en', cmMonth);
      const descEn = catMonthDescription(cmCat, cmCity, 'en', fEn, cmMonth);
      const blockEn = catMonthPageHtml({
        cityPath: cmCity,
        cat: cmCat,
        lang: 'en',
        monthKey: cmMonth,
        items: itemsEn,
        total: totalEn,
        crossTitles: catMonthCrossTitles(events, cmCity, cmCatId, 'en'),
      });
      writePage(baseHtml, `en/${cmCity}/${cmCatId}/${cmMonth}`, {
        lang: 'en',
        title: titleEn,
        description: descEn,
        canonical: enUrl,
        ogTitle: titleEn,
        ogDescription: descEn,
        ogUrl: enUrl,
        ogImage: LOGO_URL,
        jsonLd: catMonthJsonLd({
          cityPath: cmCity,
          cat: cmCat,
          lang: 'en',
          monthKey: cmMonth,
          items: listEn,
          total: totalEn,
          url: enUrl,
          name: titleEn,
          description: descEn,
          faq: blockEn.faq,
        }),
        hreflang: writeRu
          ? [
              { hreflang: 'en', href: enUrl },
              { hreflang: 'ru', href: url },
              { hreflang: 'x-default', href: enRoot },
            ]
          : [
              { hreflang: 'en', href: enUrl },
              { hreflang: 'x-default', href: enRoot },
            ],
        bodySeo: blockEn.html,
      });
      locs.push(enUrl);
      lastmods.set(enUrl, TODAY_ISO);
      catMonthPagesEn += 1;
      if (!writeRu) catMonthBuilt.push(`en/${cmCity}/${cmCatId}/${cmMonth} ${totalEn}`);
    }
  }
  console.log(
    `  «город × категория × месяц»: страниц RU ${catMonthPagesRu}, EN ${catMonthPagesEn}` +
      (catMonthBuilt.length ? ` (${catMonthBuilt.slice(0, 12).join('; ')}${catMonthBuilt.length > 12 ? ' …' : ''})` : ''),
  );

  // --- «Город × сегодня»: страницы пишутся ВСЕГДА (200 при любом дне) ------
  // Гейт решает индексируемость: >= TODAY_MIN_EVENTS событий города ровно на
  // TODAY_ISO → URL в sitemap + 3 hreflang; иначе noindex/follow, вне sitemap,
  // без xhtml:link пары. Счётчики в лог — иначе «почему страница выпала из
  // карты» приходится выяснять раскопками по dist.
  let todayPagesRu = 0;
  let todayPagesEn = 0;
  let todayIndexRu = 0;
  let todayIndexEn = 0;
  const todayBuilt = [];
  for (const c of CITY_PAGES) {
    if (!TODAY_PATHS.has(c.path)) continue;
    const url = `${SITE_URL}/${c.path}/today/`;
    const enUrl = `${SITE_URL}/en/${c.path}/today/`;
    const listRu = todayCityEvents(events, c.path, 'ru');
    const listEn = todayCityEvents(events, c.path, 'en');
    // «Ближайшие 7 дней» не дублирует события из списка дня.
    const upcomingRu = todayUpcomingEvents(events, c.path, 'ru', new Set(listRu.map((ev) => ev.id)));
    const upcomingEn = todayUpcomingEvents(events, c.path, 'en', new Set(listEn.map((ev) => ev.id)));
    const indexRu = listRu.length >= TODAY_MIN_EVENTS;
    const indexEn = listEn.length >= TODAY_MIN_EVENTS;
    const paired = indexRu && indexEn;

    const titleRu = todayTitle(c.path, 'ru');
    const descRu = todayDescription(c.path, 'ru', listRu.length, todayVenues(listRu, 'ru'));
    const blockRu = todayPageHtml({
      cityPath: c.path,
      lang: 'ru',
      list: listRu,
      upcoming: upcomingRu,
      cells,
    });
    writePage(baseHtml, `${c.path}/today`, {
      lang: 'ru',
      title: titleRu,
      description: descRu,
      canonical: url,
      ogTitle: titleRu,
      ogDescription: descRu,
      ogUrl: url,
      ogImage: LOGO_URL,
      jsonLd: todayJsonLd({
        cityPath: c.path,
        lang: 'ru',
        list: listRu,
        url,
        name: titleRu,
        description: descRu,
      }),
      hreflang: todayHreflang('ru', url, enUrl, paired),
      noindex: !indexRu,
      bodySeo: blockRu.html,
    });
    lastmods.set(url, cityTodayIso(c.path));
    todayPagesRu += 1;
    if (indexRu) {
      locs.push(url);
      todayIndexRu += 1;
    }

    const titleEn = todayTitle(c.path, 'en');
    const descEn = todayDescription(c.path, 'en', listEn.length, todayVenues(listEn, 'en'));
    const blockEn = todayPageHtml({
      cityPath: c.path,
      lang: 'en',
      list: listEn,
      upcoming: upcomingEn,
      cells,
    });
    writePage(baseHtml, `en/${c.path}/today`, {
      lang: 'en',
      title: titleEn,
      description: descEn,
      canonical: enUrl,
      ogTitle: titleEn,
      ogDescription: descEn,
      ogUrl: enUrl,
      ogImage: LOGO_URL,
      jsonLd: todayJsonLd({
        cityPath: c.path,
        lang: 'en',
        list: listEn,
        url: enUrl,
        name: titleEn,
        description: descEn,
      }),
      hreflang: todayHreflang('en', enUrl, url, paired),
      noindex: !indexEn,
      bodySeo: blockEn.html,
    });
    lastmods.set(enUrl, cityTodayIso(c.path));
    todayPagesEn += 1;
    if (indexEn) {
      locs.push(enUrl);
      todayIndexEn += 1;
    }
    if (paired) hreflangPairs.set(url, enUrl);

    todayBuilt.push(
      `${c.path} RU ${listRu.length}${indexRu ? '' : '(noindex)'} / EN ${listEn.length}${indexEn ? '' : '(noindex)'}`,
    );
  }
  console.log(
    `  «сегодня»: страниц RU ${todayPagesRu} (в sitemap ${todayIndexRu}), EN ${todayPagesEn} (в sitemap ${todayIndexEn})` +
      (todayBuilt.length ? ` (${todayBuilt.join('; ')})` : ''),
  );

  // --- «Город × месяц»: страницы (горизонт — текущий + 2 следующих) -------
  let monthPagesRu = 0;
  let monthPagesEn = 0;
  const monthBuilt = [];
  for (const c of CITY_PAGES) {
    const keys = MONTH_PLAN.get(c.path) || [];
    for (const monthKey of keys) {
      const fullRu = monthCityEvents(events, c.path, monthKey, 'ru');
      const totalRu = fullRu.length;
      const listRu = fullRu.slice(0, MONTH_LIST_LIMIT);
      if (listRu.length < MONTH_MIN_EVENTS) continue;
      const locRu = CITY_NAME_RU_LOCATIVE[c.path];
      const labelRu = monthLabel(monthKey, 'ru');
      const locEn = CAT_CITY_NAME_EN[c.path] || c.path;
      const labelEn = monthLabel(monthKey, 'en');
      const url = `${SITE_URL}/${c.path}/${monthKey}/`;
      const enUrl = `${SITE_URL}/en/${c.path}/${monthKey}/`;
      const blockRu = monthPageHtml({
        cityPath: c.path,
        monthKey,
        lang: 'ru',
        list: listRu,
        cells,
        catById,
        total: totalRu,
        siblingKeys: monthSiblingKeys(c.path, monthKey, 'ru', events),
      });
      const factsRu = monthFacts(listRu, 'ru', cells, c.path, catById);
      const labelRuPrep = monthLabel(monthKey, 'ru', 'prep');
      const titleRu = snippet(`События ${locRu} в ${labelRuPrep}: афиша и куда сходить | MyPins`, 65);
      let descRu = `${totalRu} событий ${locRu} в ${labelRuPrep}: ${
        factsRu.catNames.join(', ') || 'концерты, встречи, мастер-классы'
      }. `;
      if (factsRu.venues.length) descRu += `Площадки: ${factsRu.venues.join(', ')}. `;
      descRu += factsRu.free ? `Бесплатных: ${factsRu.free}. ` : 'Цены и билеты в карточках. ';
      if (descRu.length < 145) descRu += 'Даты, места и цены — на карте MyPins.';
      descRu = snippet(descRu, 160);

      const fullEn = monthCityEvents(events, c.path, monthKey, 'en');
      const totalEn = fullEn.length;
      const listEn = fullEn.slice(0, MONTH_LIST_LIMIT);
      const hasEn = listEn.length >= MONTH_MIN_EVENTS;
      writePage(baseHtml, `${c.path}/${monthKey}`, {
        lang: 'ru',
        title: titleRu,
        description: descRu,
        canonical: url,
        ogTitle: titleRu,
        ogDescription: descRu,
        ogUrl: url,
        ogImage: LOGO_URL,
        jsonLd: monthJsonLd({
          cityPath: c.path,
          monthKey,
          lang: 'ru',
          list: listRu,
          url,
          name: titleRu,
          description: descRu,
        }),
        hreflang: hasEn
          ? [
              { hreflang: 'ru', href: url },
              { hreflang: 'en', href: enUrl },
              { hreflang: 'x-default', href: enRoot },
            ]
          : [
              { hreflang: 'ru', href: url },
              { hreflang: 'x-default', href: url },
            ],
        bodySeo: blockRu.html,
      });
      locs.push(url);
      if (hasEn) hreflangPairs.set(url, enUrl);
      lastmods.set(url, TODAY_ISO);
      monthPagesRu += 1;

      if (hasEn) {
        const blockEn = monthPageHtml({
          cityPath: c.path,
          monthKey,
          lang: 'en',
          list: listEn,
          cells,
          catById,
          total: totalEn,
          siblingKeys: monthSiblingKeys(c.path, monthKey, 'en', events),
        });
        const factsEn = monthFacts(listEn, 'en', cells, c.path, catById);
        const titleEn = snippet(`Events in ${locEn} in ${labelEn}: what's on | MyPins`, 65);
        let descEn = `${totalEn} events in ${locEn} in ${labelEn}: ${
          factsEn.catNames.join(', ') || 'concerts, meetups and workshops'
        }. `;
        if (factsEn.venues.length) descEn += `Venues: ${factsEn.venues.join(', ')}. `;
        descEn += factsEn.free ? `${factsEn.free} events are free. ` : 'Prices are shown on each card. ';
        if (descEn.length < 145) descEn += 'Dates, venues and prices are on the MyPins map.';
        descEn = snippet(descEn, 160);
        writePage(baseHtml, `en/${c.path}/${monthKey}`, {
          lang: 'en',
          title: titleEn,
          description: descEn,
          canonical: enUrl,
          ogTitle: titleEn,
          ogDescription: descEn,
          ogUrl: enUrl,
          ogImage: LOGO_URL,
          jsonLd: monthJsonLd({
            cityPath: c.path,
            monthKey,
            lang: 'en',
            list: listEn,
            url: enUrl,
            name: titleEn,
            description: descEn,
          }),
          hreflang: [
            { hreflang: 'en', href: enUrl },
            { hreflang: 'ru', href: url },
            { hreflang: 'x-default', href: enRoot },
          ],
          bodySeo: blockEn.html,
        });
        locs.push(enUrl);
        lastmods.set(enUrl, TODAY_ISO);
        monthPagesEn += 1;
      }
      monthBuilt.push(`${c.path} ${monthKey} RU ${listRu.length}${hasEn ? ' +EN' : ''}`);
    }
  }
  console.log(
    `  «город × месяц»: страниц RU ${monthPagesRu}, EN ${monthPagesEn}` +
      (monthBuilt.length ? ` (${monthBuilt.join('; ')})` : ''),
  );

  // --- Завершившиеся месяцы: 200-алиас с canonical на городской хаб -------
  // Месяц уже прошёл, но его URL мог попасть в индекс (и IndexNow рассылает
  // все <loc> каждой сборкой). 404 на такой адрес — потеря; пишем страницу-
  // алиас: h1 как у обычной месячной, плашка «Этот месяц завершился», список
  // прошедших, canonical = хаб, hreflang нет, в sitemap не включаем.
  const pastMonthPool = [...events, ...pastForLinks];
  let pastMonthAliasesRu = 0;
  let pastMonthAliasesEn = 0;
  const pastAliasBuilt = [];
  for (const c of CITY_PAGES) {
    for (const monthKey of monthPastKeys()) {
      const fullRu = monthCityEvents(pastMonthPool, c.path, monthKey, 'ru');
      const totalRu = fullRu.length;
      if (totalRu < MONTH_MIN_EVENTS) continue;
      const listRu = fullRu.slice(0, MONTH_LIST_LIMIT);
      const locRu = CITY_NAME_RU_LOCATIVE[c.path];
      const locEn = CAT_CITY_NAME_EN[c.path] || c.path;
      const labelRuPrep = monthLabel(monthKey, 'ru', 'prep');
      const labelEn = monthLabel(monthKey, 'en');
      const hubUrl = `${SITE_URL}/${c.path}/`;
      const hubUrlEn = `${SITE_URL}/en/${c.path}/`;
      const blockRu = monthPageHtml({
        cityPath: c.path,
        monthKey,
        lang: 'ru',
        list: listRu,
        cells,
        catById,
        total: totalRu,
        past: true,
        siblingKeys: monthSiblingKeys(c.path, monthKey, 'ru', events),
      });
      const titleRu = snippet(
        `События ${locRu} в ${labelRuPrep}: архив месяца | MyPins`,
        65,
      );
      let descRu = `Прошло ${totalRu} событий ${locRu} в ${labelRuPrep}. Архив афиши: что было — даты и площадки. `;
      if (descRu.length < 145) descRu += 'Ближайшие события города — на карте MyPins.';
      descRu = snippet(descRu, 160);
      writePage(baseHtml, `${c.path}/${monthKey}`, {
        lang: 'ru',
        title: titleRu,
        description: descRu,
        canonical: hubUrl,
        ogTitle: titleRu,
        ogDescription: descRu,
        ogUrl: hubUrl,
        ogImage: LOGO_URL,
        hreflang: [],
        bodySeo: blockRu.html,
      });
      pastMonthAliasesRu += 1;

      const fullEn = monthCityEvents(pastMonthPool, c.path, monthKey, 'en');
      const totalEn = fullEn.length;
      if (totalEn >= MONTH_MIN_EVENTS) {
        const listEn = fullEn.slice(0, MONTH_LIST_LIMIT);
        const blockEn = monthPageHtml({
          cityPath: c.path,
          monthKey,
          lang: 'en',
          list: listEn,
          cells,
          catById,
          total: totalEn,
          past: true,
          siblingKeys: monthSiblingKeys(c.path, monthKey, 'en', events),
        });
        const titleEn = snippet(`Events in ${locEn} in ${labelEn}: past month | MyPins`, 65);
        let descEn = `${totalEn} events took place in ${locEn} in ${labelEn}. Archive of the listing with dates and venues. `;
        if (descEn.length < 145) descEn += 'Upcoming events in the city are on the MyPins map.';
        descEn = snippet(descEn, 160);
        writePage(baseHtml, `en/${c.path}/${monthKey}`, {
          lang: 'en',
          title: titleEn,
          description: descEn,
          canonical: hubUrlEn,
          ogTitle: titleEn,
          ogDescription: descEn,
          ogUrl: hubUrlEn,
          ogImage: LOGO_URL,
          hreflang: [],
          bodySeo: blockEn.html,
        });
        pastMonthAliasesEn += 1;
      }
      pastAliasBuilt.push(`${c.path} ${monthKey} ${totalRu}${totalEn >= MONTH_MIN_EVENTS ? ` +EN ${totalEn}` : ''}`);
    }
  }
  console.log(
    `  завершившиеся месяцы (алиасы, canonical на хаб): RU ${pastMonthAliasesRu}, EN ${pastMonthAliasesEn}` +
      (pastAliasBuilt.length ? ` (${pastAliasBuilt.join('; ')})` : ''),
  );


  const cellList = [...cells.values()].sort((a, b) =>
    `${a.path}/${a.cat.id}`.localeCompare(`${b.path}/${b.cat.id}`),
  );
  for (const cell of cellList) {
    const ruUrl = `${SITE_URL}/${cell.path}/${cell.cat.id}/`;
    const enUrl = `${SITE_URL}/en/${cell.path}/${cell.cat.id}/`;
    // EN-версия: только события с EN-версией (иначе ссылка ушла бы на 404).
    // Решение принимается ДО записи RU-страницы: если EN-версии нет, RU-страница
    // непарная и hreflang не выводит (иначе аннотация вела бы на несуществующий
    // URL — как у событий без перевода, см. hreflangRu ниже).
    const itemsEn = cell.items.filter(
      ({ ev }) => eventHasEn(ev),
    );
    // Условие «EN-страница есть» — общее с ссылками (город/событие): cellHasEnPage
    const hasEnPage = cellHasEnPage(cell);
    // ВОССТАНОВЛЕННАЯ ячейка с недобором активных событий (RESTORED_CELLS):
    // страница публикуется всегда (200 + sitemap), а её наполнение добирает
    // блок «Прошедшие события этой категории в <городе>» — до
    // RESTORED_ARCHIVE_LIMIT свежих ОПУБЛИКОВАННЫХ архивных событий пары.
    const restoredOnly = cell.restored && cell.items.length < MIN_CATEGORY_EVENTS;
    const pastItems = restoredOnly
      ? (pastByCell.get(cellKey(cell.path, cell.cat.id)) ?? [])
      : [];
    // ТОНКАЯ страница: активных + прошедших в блоке меньше порога. Такую
    // восстановленную ячейку оставляем 200 (адрес пришёл из выдачи — не теряем),
    // но закрываем от индекса и не кладём в sitemap: контента в ней меньше,
    // чем требует гейт MIN_CATEGORY_EVENTS.
    const thin = cell.items.length + pastItems.length < MIN_CATEGORY_EVENTS;
    if (!hasEnPage) {
      if (cell.restored) ruOnlyRestored += 1;
      else ruOnlyOther += 1;
    }
    if (restoredOnly && !cell.items.length && !pastItems.length) {
      console.warn(
        `seo-prerender: восстановленная ячейка ${cell.path}/${cell.cat.id} без единого события (ни активных, ни прошедших) — страница почти пустая.`,
      );
    }
    const ruTitle = categoryTitle(cell.cat, cell.path, 'ru');
    const ruDescription = categoryDescription(cell.cat, cell.path, 'ru', catCellFacts(cell.items, 'ru'));
    // Восстановленная ячейка может остаться тонкой (активных нет, архив в окне
    // индексируемости пуст) — страницу всё равно пишем и отдаём 200 ради URL из
    // GSC, но с noindex, follow и БЕЗ sitemap (п. 3 ТЗ beta 1.31). SPA передаёт
    // то же значение robots в applyCategoryMeta — статика и SPA не расходятся.
    // ItemList = все видимые ссылки страницы: активные события ячейки + (для
    // восстановленной) прошедшие из блока архива — иначе разметка расходится
    // с видимым списком.
    const ruJsonLdCell = pastItems.length
      ? { ...cell, items: [...cell.items, ...pastItems] }
      : cell;
    writePage(baseHtml, `${cell.path}/${cell.cat.id}`, {
      lang: 'ru',
      title: ruTitle,
      description: ruDescription,
      canonical: ruUrl,
      ogTitle: ruTitle,
      ogDescription: ruDescription,
      ogUrl: ruUrl,
      ogImage: LOGO_URL,
      jsonLd: categoryJsonLd(ruJsonLdCell, 'ru'),
      // hreflang есть ВСЕГДА: у непарной RU-страницы — две self-аннотации
      // (ru + x-default на собственный canonical). Индексируемый URL без
      // аннотаций рядом с парными соседями — дыра в карте языков.
      hreflang: hasEnPage
        ? [
            { hreflang: 'ru', href: ruUrl },
            { hreflang: 'en', href: enUrl },
            { hreflang: 'x-default', href: enRoot },
          ]
        : [
            { hreflang: 'ru', href: ruUrl },
            { hreflang: 'x-default', href: ruUrl },
          ],
      noindex: thin,
      bodySeo:
        categorySeoHtml(cell, 'ru', cells) +
        (pastItems.length ? categoryArchiveBlockHtml(cell, 'ru', pastItems) : ''),
    });
    if (!thin) locs.push(ruUrl);
    if (hasEnPage) hreflangPairs.set(ruUrl, enUrl);
    if (restoredOnly) {
      // <lastmod> восстановленной страницы — дата самого свежего события пары
      // (активного или прошедшего): осмысленный сигнал «когда менялся контент»
      // вместо даты сборки. Пусто/в будущем — остаётся дата сборки.
      const newest = [...cell.items.map((i) => i.date), ...pastItems.map((i) => i.date)]
        .filter(Boolean)
        .sort()
        .at(-1);
      if (newest && newest < TODAY_ISO) lastmods.set(ruUrl, newest);
      restoredPages += 1;
      if (thin) restoredThin += 1;
      console.log(
        `  /${cell.path}/${cell.cat.id}/index.html (ВОССТАНОВЛЕНА${thin ? ', THIN: noindex, вне sitemap' : ''}: активных ${cell.items.length}, прошедших в блоке ${pastItems.length}, lastmod ${lastmods.get(ruUrl) ?? TODAY_ISO})`,
      );
    } else {
      pageCategories += 1;
      console.log(
        `  /${cell.path}/${cell.cat.id}/index.html (событий: ${cell.items.length})`,
      );
    }

    if (!hasEnPage) {
      // EN-страницы нет: адрес /en/<city>/<cat>/ всё равно может быть в индексе
      // Google (так 2 из 8 адресов держатся в PASS). После цикла ячеек ему
      // пишется страница-алиас с canonical на RU-версию этой же ячейки.
      autoEnCellAliases.push({ cityPath: cell.path, catId: cell.cat.id });
      continue;
    }
    const cellEn = { path: cell.path, cat: cell.cat, items: itemsEn };
    const enTitle = categoryTitle(cell.cat, cell.path, 'en');
    const enDescription = categoryDescription(cell.cat, cell.path, 'en', catCellFacts(itemsEn, 'en'));
    writePage(baseHtml, `en/${cell.path}/${cell.cat.id}`, {
      lang: 'en',
      title: enTitle,
      description: enDescription,
      canonical: enUrl,
      ogTitle: enTitle,
      ogDescription: enDescription,
      ogUrl: enUrl,
      ogImage: LOGO_URL,
      jsonLd: categoryJsonLd(cellEn, 'en'),
      hreflang: [
        { hreflang: 'en', href: enUrl },
        { hreflang: 'ru', href: ruUrl },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: categorySeoHtml(cellEn, 'en', cells),
    });
    locs.push(enUrl);
    pageCategoriesEn += 1;
    console.log(
      `  /en/${cell.path}/${cell.cat.id}/index.html (EN-событий: ${itemsEn.length})`,
    );
  }
  console.log(
    `  посадочных «город × категория» (MIN_CATEGORY_EVENTS=${MIN_CATEGORY_EVENTS}): ${pageCategories} RU + ${pageCategoriesEn} EN, восстановленных ${restoredPages} RU, страниц всего: ${locs.length}`,
  );
  console.log(
    `  RU-only восстановленных: ${ruOnlyRestored} (2 аннотации), прочих RU-only: ${ruOnlyOther} (2 аннотации); восстановленных thin (noindex, вне sitemap): ${restoredThin}`,
  );

  // События: URL должен совпадать с тем, что строит SPA, —
  // /event/<id>/<хвост из перевода> (src/pages/Home.tsx replaceState,
  // src/lib/slug.ts eventSlug): RU-хвост из title_ru (транслит русского
  // названия), EN-хвост из title_en (транслит английского).
  // События с английским названием (title_en непуст ИЛИ source_lang='en')
  // получают пару /en/event/<id>/<EN-хвост>/ (п. 2.3): RU-страница —
  // hreflang на EN, EN-страница — свой h1/описание/JSON-LD и hreflang на RU.
  // Пары «одно название + одно место, много дат» (Фаза 2): считаются один раз
  // по всему активному набору, сюда приходит только Map id → соседи серии.
  const series = buildSeries(events);
  console.log(
    `  серии: ${series.seriesCount}, страниц с блоком дат: ${series.pagesWithBlock}`,
  );
  // Похожие события (промпт Z): группы «город × категория» считаются один раз
  // по всему активному набору, сюда приходит только готовый список для страницы
  const similarGroups = buildSimilarGroups(events);
  let similarRuPages = 0;
  let similarEnPages = 0;

  const pageEvents = [];
  let pageEnEvents = 0;
  // Стили карты (assets/MapView-<hash>.css) едут вместе с ленивым чанком
  // MapView. На десктопе карта монтируется сразу, и подпись карты
  // (.maplibregl-ctrl-attrib) успевала сменить ширину 226 → 550 px уже после
  // первого кадра — сдвиг 0,003 (beta 1.22). Прелоад ставит файл в кэш ДО
  // монтирования карты; на мобильном карта грузится по тапу — те же стили
  // приезжают мгновенно.
  const mapCssPreload = (() => {
    try {
      for (const f of readdirSync(join(DIST, 'assets'))) {
        if (f.startsWith('MapView-') && f.endsWith('.css')) {
          return `    <link rel="preload" as="style" href="/assets/${f}" />
`;
        }
      }
    } catch {
      /* каталога assets нет — прелоад не нужен */
    }
    return '';
  })();
  const activeBaseHtml = mapCssPreload
    ? baseHtml.replace('</head>', `${mapCssPreload}  </head>`)
    : baseHtml;
  // Мета активных страниц: нужна страницам-алиасам прежних URL (см. ниже) —
  // у алиаса та же мета, что у канонической страницы.
  const activePathMeta = new Map();
  for (const ev of events) {
    if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string') continue;
    const hasEn = eventHasEn(ev);
    const path = `event/${ev.id}/${eventSlug(ev, 'ru')}`;
    const url = `${SITE_URL}/${path}/`;
    const enPath = `en/event/${ev.id}/${eventSlug(ev, 'en')}`;
    const enUrl = `${SITE_URL}/${enPath}/`;
    const city = typeof ev.city === 'string' ? ev.city.trim() : '';
    const sibs = series.byId.get(ev.id) ?? [];
    // Похожие события ЭТОГО языка: EN-страница ссылается только на события с
    // EN-версией (иначе 404), гейт MIN_SIMILAR внутри similarItems
    const similarRu = similarItems(ev, 'ru', similarGroups, sibs);
    if (similarRu.length) similarRuPages += 1;
    // Дата ближайшего вхождения — в title/og:title: внутри серии («одно
    // название + одно место, много дат») заголовки без даты совпадали.
    // Дата и город неприкосновенны: обрезается только название (eventTitle).
    const occRu = occurrence(ev);
    // Заголовок RU-страницы — по тем же правилам, что localizedText (SPA):
    // перевод, иначе оригинал (если он русский), иначе EN-перевод. Без этого у
    // греческих афиш Кипра в <title> стоял греческий текст, хотя h1 уже был
    // переведён (правило одно на обе версии).
    const nameRu = ev.title_ru || (ev.source_lang === 'en' ? ev.title : ev.title_en) || ev.title;
    const cityRuShort = cityCrumb(city)?.name || city;
    const title =
      eventTitle(nameRu, ruDate(occRu), city, 'ru', cityRuShort, ruDateShort(occRu)) || 'Событие';
    // Текст, который видит русскоязычный посетитель (html lang="ru"),
    // как localizedText(description, description_ru, …): перевод или оригинал
    const ruText =
      ev.description_ru || (ev.source_lang === 'ru' ? ev.description : ev.description_en) || ev.description || '';
    // Категория события — из уже загруженного списка (для фактового описания)
    const catRu = catById.get(ev.category_id);
    // Своего текста нет (после trim < 40 знаков) → описание из фактов записи;
    // тот же абзац уходит в видимый блок (bodySeo, p.event-facts)
    const { description, facts: factsRu } = eventDescriptionRu(
      ev,
      ruText,
      catRu ? catRu.name_ru : '',
    );
    // og:image и JSON-LD image — ОДИН и тот же ЖИВОЙ URL (resolveEventImages):
    // мёртвое фото (telesco.pe, 404, не image/*) → логотип сайта
    const evImage = eventImage(ev, imageMap);
    // hreflang: у парного события 3 аннотации (ru/en + x-default на /en/),
    // у события БЕЗ перевода — две self-аннотации (ru + x-default на себя).
    // Иначе head расходился с sitemap.xml, где непарный <url> уже несёт две
    // xhtml:link (см. pairLinks, ветка «НЕПАРНАЯ страница»), а страница — ноль;
    // SPA при гидратации такие теги тоже ставит (src/lib/seo.ts, applyEventMeta).
    const hreflangRu = hasEn
      ? [
          { hreflang: 'ru', href: url },
          { hreflang: 'en', href: enUrl },
          { hreflang: 'x-default', href: enRoot },
        ]
      : [
          { hreflang: 'ru', href: url },
          { hreflang: 'x-default', href: url },
        ];
    const metaRu = {
      title,
      description,
      canonical: url,
      ogTitle: title,
      ogDescription: description,
      ogUrl: url,
      ogImage: evImage,
      jsonLd: eventJsonLd(ev, url, 'ru', evImage),
      hreflang: hreflangRu,
      bodySeo: eventSeoHtml(ev, url, 'ru', sibs, eventCategoryLink(ev, 'ru', cells), similarRu, false, null, factsRu, evImage),
    };
    writePage(activeBaseHtml, path, metaRu);
    activePathMeta.set(path, metaRu);
    locs.push(url);
    titleRecords.push({
      id: ev.id,
      lang: 'ru',
      title,
      name: cleanText(nameRu),
      date: ruDate(occRu),
      city: city || '',
      cityShort: cityRuShort,
      dateShort: ruDateShort(occRu),
      time: ev.start_time ? String(ev.start_time).slice(0, 5) : '',
      venue: ev.address || '',
      path,
      meta: metaRu,
      indexable: true,
      kind: 'active',
    });
    // lastmod активного события = updated_at (см. activeLastmod), не дата сборки
    lastmods.set(url, activeLastmod(ev));
    pageEvents.push(path);
    // EN-версия события — только если у события есть перевод/англ. оригинал
    if (hasEn) {
      const nameEn = ev.title_en || ev.title || '';
      // EN-имя города той же логикой, что в крошке (crumb выше): Кипр → город
      // (fallback «Cyprus»), прочие — CITY_NAME_EN (Нячанг→Nha Trang,
      // Дананг→Da Nang, Бали/районы→Bali); не распознан — суффикса города нет
      const cityEn = cityEnLabel(ev.city);
      const enText = ev.description_en || ev.description || ev.description_ru || '';
      // Своего текста нет (< 40 знаков) → описание из фактов записи (EN)
      const catEn = catById.get(ev.category_id);
      const { description: descriptionEn, facts: factsEn } = eventDescriptionEn(
        ev,
        enText,
        catEn ? catEn.name_en : '',
      );
      // Дата ближайшего вхождения — в EN title/og:title (та же логика, что в RU)
      const occEn = occurrence(ev);
      const titleEn =
        eventTitle(nameEn, enDate(occEn), cityEn, 'en', cityEn, enDateShort(occEn)) || 'Event';
      const similarEn = similarItems(ev, 'en', similarGroups, sibs);
      if (similarEn.length) similarEnPages += 1;
      const metaEn = {
        lang: 'en',
        title: titleEn,
        description: descriptionEn,
        canonical: enUrl,
        ogTitle: titleEn,
        ogDescription: descriptionEn,
        ogUrl: enUrl,
        ogImage: evImage,
        jsonLd: eventJsonLd(ev, enUrl, 'en', evImage),
        hreflang: [
          { hreflang: 'en', href: enUrl },
          { hreflang: 'ru', href: url },
          { hreflang: 'x-default', href: enRoot },
        ],
        bodySeo: eventSeoHtml(ev, enUrl, 'en', sibs, eventCategoryLink(ev, 'en', cells), similarEn, false, null, factsEn, evImage),
      };
      writePage(activeBaseHtml, enPath, metaEn);
      activePathMeta.set(enPath, metaEn);
      locs.push(enUrl);
      titleRecords.push({
        id: ev.id,
        lang: 'en',
        title: titleEn,
        name: cleanText(nameEn),
        date: enDate(occEn),
        city: cityEn || '',
        cityShort: cityEn || '',
        dateShort: enDateShort(occEn),
        time: ev.start_time ? String(ev.start_time).slice(0, 5) : '',
        venue: ev.address || '',
        path: enPath,
        meta: metaEn,
        indexable: true,
        kind: 'active',
      });
      lastmods.set(enUrl, activeLastmod(ev));
      hreflangPairs.set(url, enUrl);
      pageEnEvents += 1;
    }
  }
  console.log(
    `  событий: ${pageEvents.length}, EN-событий: ${pageEnEvents}, страниц всего: ${locs.length}`,
  );
  console.log(
    `  похожие события: страниц с блоком RU ${similarRuPages}, EN ${similarEnPages}`,
  );

  // --- Прошедшие (архивные) события: страница у КАЖДОГО архивного события
  // (иначе GSC снова покажет «Не найдено (404)»), в sitemap — только не старше
  // ARCHIVE_WINDOW_DAYS дней (ТЗ: более старые отдают 200, но вне карты, и вне
  // блоков со ссылками на архив).
  // «Похожие события» берутся из групп АКТИВНЫХ событий — блок ведёт на
  // актуальные страницы; меньше MIN_SIMILAR кандидатов → блока нет.
  mark('страницы активных событий');
  // Группы «город × категория» по АРХИВУ — добор для блока «похожие события»,
  // когда активных соседей меньше MIN_SIMILAR (иначе у архива нет входящих
  // ссылок: до 21.09.2026 так было у 2626 страниц из 2629). Берём только архив
  // в окне ARCHIVE_WINDOW_DAYS: ссылки из блока обязаны совпадать с sitemap.
  const archiveSimilarGroups = buildSimilarGroups(allPastInWindow);
  // Хронология по городам и языкам: предыдущее/следующее прошедшее событие —
  // гарантия хотя бы одной входящей ссылки для каждой архивной страницы.
  const chronoRu = archiveChronoIndex(pastForLinks, 'ru');
  const chronoEn = archiveChronoIndex(pastForLinks, 'en');
  let pastNoChrono = 0;
  const pastPathMeta = new Map(); // canonical path → meta (для алиасов)
  const pastPagesBuffer = []; // {path, html} — запись одной пачкой (см. writePagesParallel)
  // Индексируемые страницы, написанные этой сборкой (== locs, плюс страховка):
  // алиас на такой адрес писать нельзя — он перезаписывал живую страницу, и она
  // теряла hreflang (28 URL на проде 29.11.2026). Страницы ВНЕ окна
  // индексируемости (noindex) в набор не входят: для них алиас допустим, и
  // реестр алиасов не должен худеть на пустом месте.
  const writtenPageUrls = new Set();
  // Архивные страницы собираются из базы с CSS-ссылкой (см. baseWithCssLink):
  // их ~2500, встроенный CSS утроил бы и вес dist, и время сборки.
  const pastBaseHtml = baseWithCssLink(baseHtml);

  // Консолидация архивных дублей посчитана выше (keeperByLoserId /
  // consolidatedIds) — по живым И архивным карточкам, кластерами union-find.

  let pastRuPages = 0;
  let pastEnPages = 0;
  let pastInSitemap = 0;
  // Сколько архивных URL выпало из карты из-за смены политики (окно
  // индексируемости 14 дн → 0, ТЗ 1905): событие попало бы в sitemap по
  // старому окну (= окно видимых блоков, 14 дн), но теперь noindex. Это и
  // есть «выпавшие из sitemap» — в отличие от всего пула архива (~20 тыс. стр.).
  let pastWouldIndex = 0;
  let consolidatedOutOfSitemap = 0;
  let dedupeClonePageSkips = 0;
  for (const ev of allPastPages) {
    if (!ev || typeof ev.id !== 'string' || typeof ev.title !== 'string') continue;
    const evIdLower = String(ev.id).toLowerCase();
    // Клон дедупа: страницу копии не пишем вовсе — её адрес получит
    // страница-алиас с метой keeper'а (источник 'dedupe' ниже). Иначе адрес
    // клона уходил бы в sitemap с self-canonical и тем же <title>, что у keeper'а.
    if (clonePageSkipIds.has(evIdLower)) {
      dedupeClonePageSkips += eventHasEn(ev) ? 2 : 1;
      continue;
    }
    const hasEn = eventHasEn(ev);
    // Исходники title для поста-прохода уникальности: те же строки, что уходят
    // в eventPageMetaFor (иначе пересборка заголовка разойдётся с базовой).
    const nameRuArchive =
      ev.title_ru || (ev.source_lang === 'en' ? ev.title : ev.title_en) || ev.title;
    const nameEnArchive = ev.title_en || ev.title || '';
    const cityRuRaw = typeof ev.city === 'string' ? ev.city.trim() : '';
    const cityRuShort = cityCrumb(cityRuRaw)?.name || cityRuRaw;
    const cityEnArchive = cityEnLabel(ev.city);
    const path = `event/${ev.id}/${eventSlug(ev, 'ru')}`;
    const url = `${SITE_URL}/${path}/`;
    const enPath = `en/event/${ev.id}/${eventSlug(ev, 'en')}`;
    const enUrl = `${SITE_URL}/${enPath}/`;
    const evImage = eventImage(ev, imageMap);
    const chronoOneRu = chronoForEvent(chronoRu, ev, 'ru');
    const duplicateKeeper = keeperByLoserId.get(evIdLower) || null;
    // Счётчик входящих ссылок ведём только по страницам, которые стоят в
    // видимых блоках: у «страниц ради URL из индекса» и у консолидированных
    // дублей соседей в хронологии нет по замыслу (дубли не продвигаем), это не
    // повод для предупреждения.
    if (
      !duplicateKeeper &&
      !pageOnlyIds.has(evIdLower) &&
      (!chronoOneRu || (!chronoOneRu.prev && !chronoOneRu.next))
    ) {
      pastNoChrono += 1;
    }
    const catPastRu = catById.get(ev.category_id);
    const metaRu = eventPageMetaFor(ev, 'ru', {
      url,
      enUrl,
      hasEn,
      image: evImage,
      similar: similarItems(ev, 'ru', similarGroups, [], archiveSimilarGroups),
      catLink: eventCategoryLink(ev, 'ru', cells),
      past: true,
      chrono: chronoOneRu,
      category: catPastRu ? catPastRu.name_ru : '',
    });
    // Архивный дубль (кластер по живым+архивным): canonical на keeper за ОДИН
    // шаг, hreflang пуст — двух одинаковых событий в индексе не нужно.
    if (duplicateKeeper) {
      metaRu.canonical = keeperCanonical(duplicateKeeper, 'ru');
      metaRu.hreflang = [];
    }
    // Тестовая запись: страница только ради старого URL — всегда noindex.
    if (testPageOnlyIds.has(evIdLower)) metaRu.noindex = true;
    pastPagesBuffer.push({ path, html: renderPage(pastBaseHtml, metaRu) });
    pastPathMeta.set(path, metaRu);
    // Страница архивного события не меняется после его даты — это и есть lastmod
    lastmods.set(url, eventLastDay(ev) ?? TODAY_ISO);
    // Консолидированная страница (canonical ведёт на другую) в sitemap не
    // попадает вовсе: иначе <loc> отдаёт canonical на чужой URL и получает
    // xhtml:link, которых в HTML нет (дефект 23.11.2026, 20 URL).
    // pageOnly-копии дедупа сюда НЕ относятся: они self-canonical, и в окне
    // индексируемости обязаны быть в карте (инвариант «индексируемая == loc»).
    // Исключение — только тестовые записи: они noindex.
    const inSitemap =
      !duplicateKeeper && !testPageOnlyIds.has(evIdLower) && archiveIndexable(ev);
    if (duplicateKeeper && !pageOnlyIds.has(evIdLower) && archiveIndexable(ev)) {
      consolidatedOutOfSitemap += hasEn ? 2 : 1;
    }
    if (inSitemap) {
      locs.push(url);
      writtenPageUrls.add(url);
      pastInSitemap += 1;
      titleRecords.push({
        id: ev.id,
        lang: 'ru',
        title: metaRu.title,
        name: cleanText(nameRuArchive),
        date: ruDate(archiveDateIso(ev)),
        city: cityRuRaw || '',
        cityShort: cityRuShort,
        dateShort: ruDateShort(archiveDateIso(ev)),
        time: ev.start_time ? String(ev.start_time).slice(0, 5) : '',
        venue: ev.address || '',
        path,
        meta: metaRu,
        indexable: true,
        kind: 'past',
      });
    }
    pastRuPages += 1;
    if (!inSitemap && archiveBlockShowable(ev)) pastWouldIndex += 1;
    if (hasEn) {
      const metaEn = eventPageMetaFor(ev, 'en', {
        url: enUrl,
        enUrl: url,
        hasEn,
        image: evImage,
        similar: similarItems(ev, 'en', similarGroups, [], archiveSimilarGroups),
        catLink: eventCategoryLink(ev, 'en', cells),
        past: true,
        chrono: chronoForEvent(chronoEn, ev, 'en'),
        category: catPastRu ? catPastRu.name_en : '',
      });
      if (duplicateKeeper) {
        // EN-версия архивного дубля: canonical на EN-страницу keeper, если у
        // него есть английская версия, иначе на его RU-адрес.
        metaEn.canonical = keeperCanonical(duplicateKeeper, 'en');
        metaEn.hreflang = [];
      }
      if (testPageOnlyIds.has(evIdLower)) metaEn.noindex = true;
      pastPagesBuffer.push({ path: enPath, html: renderPage(pastBaseHtml, metaEn) });
      pastPathMeta.set(enPath, metaEn);
      lastmods.set(enUrl, eventLastDay(ev) ?? TODAY_ISO);
      if (inSitemap) {
        locs.push(enUrl);
        writtenPageUrls.add(enUrl);
        hreflangPairs.set(url, enUrl);
        titleRecords.push({
          id: ev.id,
          lang: 'en',
          title: metaEn.title,
          name: cleanText(nameEnArchive),
          date: enDate(archiveDateIso(ev)),
          city: cityEnArchive,
          cityShort: cityEnArchive,
          dateShort: enDateShort(archiveDateIso(ev)),
          time: ev.start_time ? String(ev.start_time).slice(0, 5) : '',
          venue: ev.address || '',
          path: enPath,
          meta: metaEn,
          indexable: true,
          kind: 'past',
        });
      }
      pastEnPages += 1;
      if (!inSitemap && archiveBlockShowable(ev)) pastWouldIndex += 1;
    }
  }
  // --- Уникальность <title> среди индексируемых страниц (Фаза 2б) ----------
  // Группы (lang, title) → у всех, кроме первой по id, пересобираем заголовок
  // с суффиксом. Меняем только страницы коллизий: 3 000+ остальных title
  // остаются прежними. Активные страницы уже записаны — переписываем их;
  // архивные лежат в буфере — перерисовываем до записи.
  const titleChanged = assignUniqueTitles(titleRecords);
  if (titleChanged.length) {
    const pastBufferIndex = new Map(pastPagesBuffer.map((p, i) => [p.path, i]));
    for (const rec of titleChanged) {
      rec.meta.title = rec.title;
      rec.meta.ogTitle = rec.title;
      // SPA при гидратации читает эту карту (src/lib/seo.ts) и ставит ровно тот
      // же title — иначе React перетёр бы статику базовым (совпадающим) текстом.
      rec.meta.titleOverride = { id: rec.id, lang: rec.lang, title: rec.title };
      if (rec.kind === 'past') {
        const i = pastBufferIndex.get(rec.path);
        if (i !== undefined) pastPagesBuffer[i].html = renderPage(pastBaseHtml, rec.meta);
      } else {
        writePage(activeBaseHtml, rec.path, rec.meta);
      }
    }
    console.log(
      `  title-уникальность: суффикс-различитель у ${titleChanged.length} стр.` +
        ` (RU ${titleChanged.filter((r) => r.lang === 'ru').length}, EN ${titleChanged.filter((r) => r.lang === 'en').length})`,
    );
    for (const rec of titleChanged.slice(0, 20)) {
      console.log(`    ${rec.lang}:${rec.id} → ${rec.title}`);
    }
    if (titleChanged.length > 20) console.log(`    … ещё ${titleChanged.length - 20}`);
  }

  // --- Dry-run: кластеры «похоже-копий» (Фаза 3, без автоприменения) -------
  // Тот же город + та же дата + площадка (первые 3 слова адреса) + схожесть
  // названий ≥ 0.6. В файл и лог — для решения владельца: часть таких пар это
  // РАЗНЫЕ события (деревни, обед/ужин), автоматически их склеивать нельзя.
  {
    const rows = [];
    const seen = new Set();
    for (const ev of [...events, ...allPastPages]) {
      const id = String(ev.id).toLowerCase();
      if (!ev || typeof ev.id !== 'string' || seen.has(id)) continue;
      if (clonePageSkipIds.has(id)) continue; // уже клон дедупа — не «кандидат»
      if (consolidatedIds.has(id)) continue; // уже консолидирован на keeper'а
      seen.add(id);
      rows.push(ev);
    }
    const tokensOf = (s) => new Set(dedupeTitleKey(s).split(' ').filter((w) => w.length > 1));
    const dice = (a, b) => {
      if (!a.size || !b.size) return 0;
      let common = 0;
      for (const w of a) if (b.has(w)) common += 1;
      return (2 * common) / (a.size + b.size);
    };
    const simOf = (a, b) => {
      const names = (ev) => [ev.title, ev.title_ru, ev.title_en].filter(Boolean);
      let best = 0;
      for (const x of names(a)) for (const y of names(b)) best = Math.max(best, dice(tokensOf(x), tokensOf(y)));
      return best;
    };
    const venueKey = (ev) => {
      const first = String(ev.address || '').split(',')[0];
      return dedupeTitleKey(first).split(' ').slice(0, 3).join(' ');
    };
    const byGeometry = new Map();
    for (const ev of rows) {
      const vk = venueKey(ev);
      if (!vk) continue;
      const k = `${(ev.start_date || '').slice(0, 10)}|${dedupeTitleKey(ev.city)}|${vk}`;
      if (!byGeometry.has(k)) byGeometry.set(k, []);
      byGeometry.get(k).push(ev);
    }
    const parent = new Map();
    const find = (x) => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r);
      return r;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    };
    for (const ev of rows) parent.set(ev.id, ev.id);
    const pairSim = new Map();
    for (const group of byGeometry.values()) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          const sim = simOf(group[i], group[j]);
          if (sim < 0.6) continue;
          union(group[i].id, group[j].id);
          pairSim.set(`${group[i].id}|${group[j].id}`, sim);
        }
      }
    }
    const byRoot = new Map();
    for (const ev of rows) {
      const r = find(ev.id);
      if (!byRoot.has(r)) byRoot.set(r, []);
      byRoot.get(r).push(ev);
    }
    const clusters = [];
    for (const members of byRoot.values()) {
      if (members.length < 2) continue;
      const ids = new Set(members.map((m) => m.id));
      const sims = [...pairSim.entries()].filter(([k]) => {
        const [a, b] = k.split('|');
        return ids.has(a) && ids.has(b);
      });
      const maxSim = sims.length ? Math.max(...sims.map(([, s]) => s)) : 0;
      clusters.push({
        maxSimilarity: Math.round(maxSim * 100) / 100,
        members: members
          .map((m) => {
            let best = 0;
            for (const [k, s] of sims) {
              const [a, b] = k.split('|');
              if ((a === m.id || b === m.id) && s > best) best = s;
            }
            return {
              id: m.id,
              title: m.title_ru || m.title,
              start_time: m.start_time || null,
              status: m.status || 'active',
              similarity: Math.round(best * 100) / 100,
            };
          })
          .sort((a, b) => String(a.id).localeCompare(String(b.id))),
      });
    }
    clusters.sort((a, b) => b.maxSimilarity - a.maxSimilarity);
    writeFileSync(
      join(DIST, 'dup-clusters.json'),
      `${JSON.stringify({ generatedAt: TODAY_ISO, count: clusters.length, clusters }, null, 2)}\n`,
    );
    console.log(
      `  похоже-копии (dry-run, без автоприменения): ${clusters.length} кластеров → dist/dup-clusters.json`,
    );
    for (const c of clusters.slice(0, 10)) {
      console.log(
        `    ${c.members.map((m) => `${m.id.slice(0, 8)}(${m.start_time || '-'})`).join(' / ')} · ${c.maxSimilarity}`,
      );
    }
  }

  mark('рендер архивных страниц (буфер в памяти)');
  await writePagesParallel(pastPagesBuffer);
  mark('запись архивных страниц на диск');
  pastPagesBuffer.length = 0; // буфер переиспользуется под страницы-алиасы
  console.log(
    `  прошедших событий: страниц RU ${pastRuPages}, EN ${pastEnPages} (в sitemap ${pastInSitemap} пар), вне sitemap (noindex,follow): ${pastRuPages + pastEnPages - pastInSitemap} URL; из них выпали из карты по новому окну индексируемости (окно ${ARCHIVE_INDEX_WINDOW_DAYS} дн, при 14 дн были бы в sitemap): ${pastWouldIndex} URL; страниц всего: ${locs.length}` +
      (dedupeClonePageSkips
        ? `; клонов дедупа не рендерим (их пишет путь алиасов): ${dedupeClonePageSkips} стр.`
        : ''),
  );
  // Остаточный контроль: после поста-прохода коллизий быть не должно. Если
  // они остались (например, суффикс не влез в потолок 70) — печатаем id, чтобы
  // дефект был виден в build.log, а не только в выдаче Google.
  {
    const byTitle = new Map();
    for (const row of titleRecords) {
      const k = `${row.lang}|${row.title}`;
      if (!byTitle.has(k)) byTitle.set(k, []);
      byTitle.get(k).push(row);
    }
    const sameTitle = [...byTitle.entries()].filter(([, rows]) => rows.length > 1);
    console.log(
      `  одинаковый <title> в sitemap после поста-прохода: ${sameTitle.length} групп / ${sameTitle.reduce((n, [, r]) => n + r.length, 0)} URL`,
    );
    for (const [key, rows] of sameTitle.slice(0, 20)) {
      console.log(`    ${key.slice(0, 110)} → ${rows.map((r) => `${r.lang}:${r.id}`).join(', ')}`);
    }
    if (sameTitle.length > 20) console.log(`    … ещё групп: ${sameTitle.length - 20}`);
  }
  // Дефект должен быть виден в логе сборки, а не только на проде: сумма,
  // разбивка keeper'ов и первые 50 кластеров с id.
  console.log(
    `  архивных дублей консолидировано: ${consolidatedIds.size} (keeper: live ${keeperLiveClusters}, archive ${keeperArchiveClusters}), вне sitemap ${consolidatedOutOfSitemap}`,
  );
  console.log(`  кластеров с консолидацией: ${consolidatedClusters.length}`);
  for (const { keeper, keeperIsLive, losers } of consolidatedClusters.slice(0, 50)) {
    console.log(
      `    keeper ${keeperIsLive ? 'live' : 'archive'} ${keeper.id} ← ${losers
        .map((x) => String(x.id))
        .join(', ')}`,
    );
  }
  if (consolidatedClusters.length > 50) {
    console.log(`    … ещё кластеров: ${consolidatedClusters.length - 50}`);
  }

  // --- Алиасы исторических URL: (1) список Google Search Console (слаг менялся
  // вместе с заголовком), (2) список прежних URL после смены формулы слага
  // 07.10.2026 (scripts/data/legacy-slug-urls.txt) и (3) URL событий из
  // sitemap прошлой опубликованной сборки (loadPrevSitemapUrls) — правка
  // title_ru/title_en у опубликованного события меняет хвост URL, и прежний
  // адрес из выдачи Google иначе отдал бы 404. У алиаса ТА ЖЕ мета, что у
  // канонической страницы — canonical указывает на неё (редирект и noindex
  // запрещены ТЗ). В sitemap алиасы не попадают: это дубли, их место указывает
  // canonical.
  // Клоны, снятые дедупликацией (dupDropped), в events/allPastPages не лежат —
  // их страниц нет по замыслу. Но их id должны узнаваться: для клона пишем
  // страницу-алиас по прежнему URL с canonical на главную копию (консолидация).
  const byIdAnyCase = new Map(
    [...events, ...allPastPages, ...pageOnlyCandidates].map((e) => [String(e.id).toLowerCase(), e]),
  );
  const dupKeptByClone = new Map(
    [...dupDropped.entries()].map(([id, info]) => [String(id).toLowerCase(), String(info.keptId).toLowerCase()]),
  );
  // Слаг → событие этой сборки: исторический URL, чей хвост совпадает со слагом
  // карточки (агрегатор/дедуп пересоздал запись под другим id), ведём не на
  // городской хаб, а на её страницу — это то же событие, сменился только id.
  // Берём ВСЕ карточки со страницами (активные + архив + копии по старому URL):
  // у архивной карточки страница тоже пишется, и её слаг — законная цель.
  const liveSlugMap = new Map();
  for (const ev of byIdAnyCase.values()) {
    const slugs = [eventSlug(ev, 'ru')];
    if (eventHasEn(ev)) slugs.push(eventSlug(ev, 'en'));
    for (const s of slugs) {
      const k = String(s || '').toLowerCase();
      if (k && !liveSlugMap.has(k)) liveSlugMap.set(k, ev);
    }
  }
  let aliasPages = 0;
  let aliasOrphanPages = 0;   // URL события вне сборки → алиас на городской хаб
  let aliasCategoryPages = 0;
  let aliasAutoCategory = 0;   // EN-алиасы RU-only ячеек (пишутся автоматически)
  const aliasSeen = new Set();
  // URL, которые НОВАЯ сборка уже опубликовала (страницы + sitemap): если
  // категорийный URL в наборе — страница живая, алиас ей не нужен. Границы
  // допустимых категорийных URL — CITY_PAGES (пути городов) и таблица categories
  // (id категорий), как в buildCategoryCells.
  const locsSet = new Set(locs);
  // «По адресу уже написана НЕ алиас-страница»: карта сайта (locs) + страницы,
  // которых в карте нет по замыслу (копии дедупа вне окна, тестовые записи).
  // Проверять только locsSet нельзя — алиас перезаписывал живую страницу
  // pageOnly-копии, и она теряла hreflang (28 URL на проде 29.11.2026).
  const isWrittenUrl = (u) => locsSet.has(u) || writtenPageUrls.has(u);
  const aliasCityPaths = new Set(CITY_PAGES.map((c) => c.path));
  // catById — объявлен выше (после loadCategories)
  // Источники алиасов: gsc — выгрузка Search Console, legacy — прежние слаги
  // после смены формулы (07.10), prev — хвосты из sitemap прошлой сборки,
  // registry — постоянный реестр (затравка scripts/data/alias-urls.json + файл
  // из env ALIAS_REGISTRY). Реестр идёт ПОСЛЕДНИМ: адрес, который виден
  // обычным источникам, получает их метку, а реестр добавляет те алиасы,
  // которых в sitemap прошлой сборки уже нет (алиасы в sitemap не попадают).
  // Счётчики по источникам уходят в лог сборки, чтобы дифф был виден.
  const registryEntries = loadAliasRegistry();
  const registryPaths = registryEntries.map((e) => e.path);
  // Собственные адреса клонов дедупа (RU и EN): обычной страницы клона в этой
  // сборке нет (см. clonePageSkipIds), поэтому адрес не попадает в
  // writtenPageUrls и guard isWrittenUrl алиас не отбросит. Источник идёт
  // ПЕРВЫМ: иначе адрес, известный из прошлого sitemap, получил бы метку 'prev',
  // и счётчик клонов в логе показывал бы меньше, чем их есть.
  const dedupeAliasSources = [];
  for (const { cloneId } of dedupeCloneRows) {
    const cloneEv = byIdAnyCase.get(cloneId);
    if (!cloneEv) continue;
    dedupeAliasSources.push({
      url: `${SITE_URL}/event/${cloneEv.id}/${eventSlug(cloneEv, 'ru')}/`,
      src: 'dedupe',
    });
    if (eventHasEn(cloneEv)) {
      dedupeAliasSources.push({
        url: `${SITE_URL}/en/event/${cloneEv.id}/${eventSlug(cloneEv, 'en')}/`,
        src: 'dedupe',
      });
    }
  }
  const aliasSources = [
    ...dedupeAliasSources,
    ...loadGscEventUrls().map((url) => ({ url, src: 'gsc' })),
    ...loadLegacySlugUrls().map((url) => ({ url, src: 'legacy' })),
    ...loadPrevSitemapUrls(
      [...aliasCityPaths],
      [...catById.keys()],
    ).map((url) => ({ url, src: 'prev' })),
    ...registryEntries.map(({ path }) => ({ url: `${SITE_URL}/${path}/`, src: 'registry' })),
  ];
  const aliasBySrc = { dedupe: 0, gsc: 0, legacy: 0, prev: 0, registry: 0 };
  // Отказы по путям реестра — в лог (путь, причина): реестр это внешний вход
  // (файл с прода), и молча отброшенная запись уменьшает набор алиасов.
  // Печатаю первые 20 отказов каждой причины, дальше — только итог.
  const aliasRejects = new Map();
  let aliasRegistryCategory = 0;
  const aliasReject = (src, shown, reason) => {
    if (src !== 'registry') return;
    const n = (aliasRejects.get(reason) ?? 0) + 1;
    aliasRejects.set(reason, n);
    if (n <= 20) console.log(`  реестр алиасов: путь отброшен — ${shown} (${reason})`);
    else if (n === 21) console.log(`  реестр алиасов: …остальные отказы «${reason}» не печатаю`);
  };

  // Запись посадочной-алиаса «город × категория» (§ единая для двух путей:
  // URL из источников алиасов и EN-адреса RU-only ячеек). Возвращает true,
  // если страница написана.
  const writeCategoryAlias = (cityAliasPath, catId, en, src = 'auto') => {
    const cat = catById.get(catId);
    if (!cat) return false;
    const aliasPath = `${en ? 'en/' : ''}${cityAliasPath}/${catId}`;
    if (aliasSeen.has(aliasPath)) return false;
    if (isWrittenUrl(`${SITE_URL}/${aliasPath}/`)) return false;
    const cellPageUrl = `${SITE_URL}/${cityAliasPath}/${catId}/`;
    const cityPageUrl = `${SITE_URL}/${cityAliasPath}/`;
    // canonical: RU-версия той же ячейки (только если реально опубликована)
    // либо городская страница — «сосед», который точно отдаёт 200.
    const canonical = en && locsSet.has(cellPageUrl) ? cellPageUrl : cityPageUrl;
    const cell = cells.get(cellKey(cityAliasPath, catId));
    const items = cell
      ? en
        ? cell.items.filter(({ ev }) => eventHasEn(ev))
        : cell.items
      : [];
    const lang = en ? 'en' : 'ru';
    const pageCell = { path: cityAliasPath, cat, items };
    const title = categoryTitle(cat, cityAliasPath, lang);
    const description = categoryDescription(
      cat,
      cityAliasPath,
      lang,
      catCellFacts(items, lang),
    );
    // Структурированные данные — как у алиасов событий: описывают ЖИВОГО
    // «соседа» (canonical), а не сам алиас, иначе CollectionPage.url и крошка
    // противоречили бы canonical.
    const aliasJsonLd = categoryJsonLd(pageCell, lang);
    const cpNode = aliasJsonLd['@graph'].find((n) => n['@type'] === 'CollectionPage');
    if (cpNode) cpNode.url = canonical;
    const bcNode = aliasJsonLd['@graph'].find((n) => n['@type'] === 'BreadcrumbList');
    if (bcNode?.itemListElement?.length) {
      bcNode.itemListElement[bcNode.itemListElement.length - 1].item = canonical;
    }
    // Мета — как у посадочной страницы ячейки (title/description), но
    // canonical и og:url указывают на живого «соседа», hreflang не выводится.
    // #seo-category-block в HTML обязателен: по нему SPA (wasCategoryPublished)
    // рисует страницу, а не 404; карта #seo-alias-map не даёт гидратации
    // перетереть canonical на self (src/lib/seo.ts, applyCategoryMeta).
    pastPagesBuffer.push({
      path: aliasPath,
      html: renderPage(baseHtml, {
        lang,
        title,
        description,
        canonical,
        ogTitle: title,
        ogDescription: description,
        ogUrl: canonical,
        ogImage: LOGO_URL,
        jsonLd: aliasJsonLd,
        aliasMap: { aliasFrom: `/${aliasPath}/`, aliasTo: canonical },
        bodySeo: categorySeoHtml(pageCell, lang, cells),
      }),
    });
    aliasSeen.add(aliasPath);
    aliasCategoryPages += 1;
    if (src === 'registry') aliasRegistryCategory += 1;
    if (src === 'auto') aliasAutoCategory += 1;
    return true;
  };

  // EN-адреса RU-only ячеек: EN-страница не публикуется (EN-событий меньше
  // гейта), но адрес /en/<city>/<cat>/ может быть в индексе Google и не
  // приходит ни из sitemap прошлой сборки (EN-адреса в sitemap не было), ни из
  // реестра. Пишем алиас автоматически — правка в источнике (гейт ячейки), а не
  // ручной список адресов. canonical — RU-страница той же ячейки.
  for (const { cityPath, catId } of autoEnCellAliases) {
    writeCategoryAlias(cityPath, catId, true, 'auto');
  }

  for (const { url: raw, src: aliasSrc } of aliasSources) {
    const rel = raw.startsWith(SITE_URL) ? raw.slice(SITE_URL.length) : raw;
    const m = /^\/(en\/)?event\/([0-9a-fA-F-]{36})\/([^/]+)\/$/.exec(rel);
    if (!m) {
      // Посадочная «город × категория» (RU /<city>/<cat>/, EN /en/<city>/<cat>/)
      // из sitemap прошлой сборки: в новой сборке страницу гейт не пропустил
      // (активных событий ячейки / EN-событий < MIN_CATEGORY_EVENTS), и без
      // алиаса прежний файл исчез бы (публикация keep_files:false затирает
      // старый) — 404 на URL из выдачи Google. Пишем страницу-алиас 200 с
      // canonical на живого «соседа»: RU-версия той же ячейки, а если и её нет —
      // городская страница /<city>/ (она публикуется всегда). В sitemap алиас не
      // попадает (locs не трогаем), noindex не ставится, hreflang не выводится.
      const mc = /^\/(en\/)?([a-z0-9-]+)\/([a-z0-9_-]+)\/$/.exec(rel);
      if (!mc) {
        aliasReject(aliasSrc, raw, 'не путь события и не «город × категория»');
        continue;
      }
      const en = Boolean(mc[1]);
      const cityAliasPath = mc[2];
      const catId = mc[3];
      if (!aliasCityPaths.has(cityAliasPath)) {
        aliasReject(aliasSrc, raw, `город вне CITY_PAGES: ${cityAliasPath}`);
        continue;
      }
      const cat = catById.get(catId);
      if (!cat) {
        aliasReject(aliasSrc, raw, `категории нет в таблице categories: ${catId}`);
        continue;
      }
      const aliasPath = `${en ? 'en/' : ''}${cityAliasPath}/${catId}`;
      // Страница ячейки в новой сборке есть — URL живой, алиас не нужен
      // (и запись реестра снимается: адрес снова стал обычной страницей).
      if (!aliasSeen.has(aliasPath) && isWrittenUrl(`${SITE_URL}/${aliasPath}/`)) {
        aliasReject(aliasSrc, raw, 'адрес снова стал обычной страницей (вошёл в sitemap)');
        continue;
      }
      writeCategoryAlias(cityAliasPath, catId, en, aliasSrc);
      continue;
    }
    const en = Boolean(m[1]);
    const ev = byIdAnyCase.get(m[2].toLowerCase());
    if (!ev) {
      // Хвост URL совпал со слагом ЖИВОГО события — это тот же адрес события,
      // у которого сменился id (дедуп/пересоздание записи). Алиас ведём на
      // живую страницу, а не на городской хаб: хаб теряет адрес события.
      const twin = liveSlugMap.get(String(m[3]).toLowerCase());
      const twinPath0 = `${en ? 'en/' : ''}event/${m[2].toLowerCase()}/${m[3]}`;
      if (twin) {
        const twinEn = eventHasEn(twin);
        const twinPath = en && twinEn
          ? `en/event/${twin.id}/${eventSlug(twin, 'en')}`
          : `event/${twin.id}/${eventSlug(twin, 'ru')}`;
        const twinUrl = `${SITE_URL}/${twinPath}/`;
        const twinName = en && twinEn
          ? (twin.title_en || twin.title || '')
          : (twin.title_ru || twin.title || '');
        if (twinPath !== twinPath0 && !aliasSeen.has(twinPath0) && !isWrittenUrl(`${SITE_URL}/${twinPath0}/`)) {
          const twinText = en
            ? `<p>The event page has moved: <a href="/${twinPath}/">${esc(twinName)}</a></p>`
            : `<p>Страница события переехала: <a href="/${twinPath}/">${esc(twinName)}</a></p>`;
          pastPagesBuffer.push({
            path: twinPath0,
            html: renderPage(pastBaseHtml, {
              lang: en ? 'en' : 'ru',
              title: twinName || 'Event',
              description: twinName || '',
              canonical: twinUrl,
              ogTitle: twinName,
              ogDescription: twinName,
              ogUrl: twinUrl,
              ogImage: LOGO_URL,
              bodySeo: `<main><h1>${esc(twinName)}</h1>${twinText}</main>`,
            }),
          });
          aliasSeen.add(twinPath0);
          aliasOrphanPages += 1;
          continue;
        }
      }
      // Исторический URL события, которого в сборке нет вовсе: canonical ведём
      // на городской хаб из слага (см. orphanHubFromSlug). Иначе адрес 404.
      const orphanHub = orphanHubFromSlug(m[3]);
      const hubMeta = CITY_PAGES.find((c) => c.path === orphanHub);
      const hubUrl = orphanHub ? `${SITE_URL}/${orphanHub}/` : '';
      const orphanPath = `${en ? 'en/' : ''}event/${m[2].toLowerCase()}/${m[3]}`;
      if (aliasSeen.has(orphanPath) || isWrittenUrl(`${SITE_URL}/${orphanPath}/`)) {
        aliasReject(aliasSrc, raw, 'события нет в этой сборке');
        continue;
      }
      if (!orphanHub || !hubMeta || !locsSet.has(hubUrl)) {
        // Последний резерв: направления в слаге нет, а слаг-двойника тоже нет
        // (EN-адрес события, у которого EN-версии в сборке не осталось).
        // Ведём на корень афиши: исторический адрес из выдачи не должен отдавать
        // 404. Пишется только для URL из списка исторических (aliasSrc).
        const rootUrl = `${SITE_URL}/`;
        const rootText = en
          ? '<p>This event is no longer in the schedule. <a href="/">See all events on the map</a>.</p>'
          : '<p>Событие больше не в афише. <a href="/">Все события на карте</a>.</p>';
        pastPagesBuffer.push({
          path: orphanPath,
          html: renderPage(pastBaseHtml, {
            lang: en ? 'en' : 'ru',
            title: en ? 'Events map' : 'События на карте',
            description: en ? 'Events on the map' : 'События на карте',
            canonical: rootUrl,
            ogTitle: en ? 'Events map' : 'События на карте',
            ogDescription: en ? 'Events on the map' : 'События на карте',
            ogUrl: rootUrl,
            ogImage: LOGO_URL,
            bodySeo: `<main><h1>${esc(en ? 'Events map' : 'События на карте')}</h1>${rootText}</main>`,
          }),
        });
        aliasSeen.add(orphanPath);
        aliasOrphanPages += 1;
        continue;
      }
      const orphanText = en
        ? `<p>This event is no longer in the schedule. All events of the destination: <a href="/${orphanHub}/">${esc(hubMeta.title)}</a>.</p>`
        : `<p>Событие больше не в афише. Все события направления: <a href="/${orphanHub}/">${esc(hubMeta.title)}</a>.</p>`;
      pastPagesBuffer.push({
        path: orphanPath,
        html: renderPage(pastBaseHtml, {
          lang: en ? 'en' : 'ru',
          title: hubMeta.title,
          description: hubMeta.description,
          canonical: hubUrl,
          ogTitle: hubMeta.title,
          ogDescription: hubMeta.description,
          ogUrl: hubUrl,
          ogImage: LOGO_URL,
          bodySeo: `<main><h1>${esc(hubMeta.title)}</h1>${orphanText}</main>`,
        }),
      });
      aliasSeen.add(orphanPath);
      aliasOrphanPages += 1;
      continue;
    }
    const hasEn = eventHasEn(ev);
    if (en && !hasEn) {
      aliasReject(aliasSrc, raw, 'у события нет EN-версии — EN-алиас не пишется');
      continue;
    }
    // Клон, снятый дедупликацией: своей страницы у него нет, поэтому canonical
    // и мета берутся у страницы ГЛАВНОЙ копии (keptId) — иначе Google терял бы
    // уже известный адрес клона (404) вместо консолидации на живой странице.
    const keptId = dupKeptByClone.get(String(ev.id).toLowerCase());
    let canonicalEv = ev;
    if (keptId) {
      const keptEv = byIdAnyCase.get(keptId);
      if (!keptEv) {
        aliasReject(aliasSrc, raw, 'страницы главной копии (дедуп) нет в сборке');
        continue;
      }
      canonicalEv = keptEv;
      // Keeper дедупа сам может быть лузером консолидации архивных дублей
      // (второй матчер): тогда его страница уже канонизирована на финального
      // keeper'а, а hreflang у неё пуст. Ведём клона сразу на финального —
      // иначе на странице клона canonical, og:url и hreflang противоречат
      // друг другу (canonical один, og:url другой, hreflang нет).
      const finalKeeper = keeperByLoserId.get(String(canonicalEv.id).toLowerCase());
      if (finalKeeper) canonicalEv = finalKeeper;
    }
    // Для клона дедупа EN-адрес без EN-версии у keeper'а ведём на его RU-адрес
    // (как keeperCanonical): EN-страницы keeper'а в сборке нет вовсе.
    const useEn = en && (aliasSrc !== 'dedupe' || eventHasEn(canonicalEv));
    const curSlug = eventSlug(canonicalEv, useEn ? 'en' : 'ru');
    const curPath = `${useEn ? 'en/' : ''}event/${canonicalEv.id}/${curSlug}`;
    const aliasPath = `${en ? 'en/' : ''}event/${ev.id}/${m[3]}`;
    if (aliasPath === curPath) {
      aliasReject(aliasSrc, raw, 'хвост совпадает с каноническим URL — алиас не нужен');
      continue;
    }
    if (aliasSeen.has(aliasPath)) continue;
    // Адрес снова стал обычной страницей этой сборки — алиас не пишем и запись
    // из реестра снимаем (заодно страховка от перезаписи живой страницы).
    if (isWrittenUrl(`${SITE_URL}/${aliasPath}/`)) {
      aliasReject(aliasSrc, raw, 'адрес снова стал обычной страницей (вошёл в sitemap)');
      continue;
    }
    // Мета канонической страницы: активной (activePathMeta) или архивной
    const meta = activePathMeta.get(curPath) ?? pastPathMeta.get(curPath);
    if (!meta) {
      aliasReject(aliasSrc, raw, `канонической страницы нет в сборке: /${curPath}/`);
      continue; // канонической страницы нет (напр. событие вне сборки) — алиас не нужен
    }
    // Карта соответствия для SPA (id клона → адреса главной копии): без неё
    // гидратация подменяла бы canonical на /event/<cloneId>/... — такого URL
    // нет (404). Пишем только те версии, что реально есть в сборке.
    const keptRuPath = `event/${canonicalEv.id}/${eventSlug(canonicalEv, 'ru')}`;
    const keptEnPath = `en/event/${canonicalEv.id}/${eventSlug(canonicalEv, 'en')}`;
    const hasPath = (p) => activePathMeta.has(p) || pastPathMeta.has(p);
    const aliasMap = {
      cloneId: String(ev.id),
      keptId: String(canonicalEv.id),
      ru: hasPath(keptRuPath) ? `${SITE_URL}/${keptRuPath}/` : null,
      en: eventHasEn(canonicalEv) && hasPath(keptEnPath) ? `${SITE_URL}/${keptEnPath}/` : null,
    };
    // Страница-алиас показывает мету keeper'а. Если у keeper'а был суффикс
    // title (коллизия), отдаём его SPA под id клона — иначе гидратация на
    // адресе клона перетёрла бы заголовок базовым (совпадающим) текстом.
    const aliasMeta = { ...meta, aliasMap };
    if (meta.titleOverride) {
      aliasMeta.titleOverride = {
        ...meta.titleOverride,
        id: String(ev.id),
        lang: en ? 'en' : 'ru',
      };
    }
    pastPagesBuffer.push({
      path: aliasPath,
      html: renderPage(pastBaseHtml, aliasMeta),
    });
    aliasSeen.add(aliasPath);
    aliasPages += 1;
    aliasBySrc[aliasSrc] += 1;
  }
  if (pastPagesBuffer.length) await writePagesParallel(pastPagesBuffer);
  console.log(
    `  страниц-алиасов исторических URL: ${aliasPages} (клоны дедупа ${aliasBySrc.dedupe}, GSC ${aliasBySrc.gsc}, legacy-слаг ${aliasBySrc.legacy}, sitemap прошлой сборки ${aliasBySrc.prev}, реестр ${aliasBySrc.registry})`,
  );
  console.log(
    `  страниц-алиасов «город × категория» (гейт не пройден): ${aliasCategoryPages} `
    + `(EN-адреса RU-only ячеек ${aliasAutoCategory}, реестр ${aliasRegistryCategory})`,
  );
  if (aliasOrphanPages) {
    console.log(`  страниц-алиасов исторических URL вне сборки (→ городской хаб): ${aliasOrphanPages}`);
  }
  if (aliasRejects.size) {
    const total = [...aliasRejects.values()].reduce((a, b) => a + b, 0);
    console.log(
      `  реестр алиасов: отброшено ${total} путей — ${[...aliasRejects.entries()]
        .map(([reason, n]) => `${reason}: ${n}`)
        .join('; ')}`,
    );
  }

  // --- Перезапись постоянного реестра страниц-алиасов -----------------------
  // Ровно те пути, для которых в ЭТОЙ сборке реально написана страница-алиас
  // (aliasSeen): набор живёт между сборками и самоочищается — адрес, снова
  // ставший обычной страницей (вошёл в sitemap), и алиас, у которого больше
  // нет канонической цели, сюда не попадают и из реестра выпадают.
  // Публикация идёт с keep_files:false, поэтому файл должен лежать в dist
  // КАЖДОЙ сборки: иначе /data/alias-urls.json отдаст 404 и следующий прогон
  // останется без реестра. Секретов в файле нет — только публичные пути.
  // Детерминированно: сортировка, дедуп, без timestamp-полей, ≤ MAX путей.
  const registryNow = [...aliasSeen].sort();
  const registryPrevSet = new Set(registryPaths);
  const registryAdded = registryNow.filter((p) => !registryPrevSet.has(p)).length;
  const registryRemoved = registryPaths.filter((p) => !aliasSeen.has(p)).length;
  if (registryNow.length > ALIAS_REGISTRY_MAX) {
    console.log(
      `  реестр алиасов: в сборке ${registryNow.length} путей > ${ALIAS_REGISTRY_MAX} — пишу первые ${ALIAS_REGISTRY_MAX} (лишние адреса потеряют страховку реестра)`,
    );
  }
  const registryOut = registryNow.slice(0, ALIAS_REGISTRY_MAX);
  mkdirSync(join(DIST, 'data'), { recursive: true });
  writeFileSync(join(DIST, 'data', 'alias-urls.json'), `${JSON.stringify(registryOut)}\n`);
  console.log(
    `  реестр алиасов: ${registryOut.length} путей (новых ${registryAdded}, снято ${registryRemoved}) → /data/alias-urls.json`,
  );
  if (pastNoChrono) {
    console.log(
      `  внимание: архивных страниц без соседей по хронологии: ${pastNoChrono} — у них может не быть входящих ссылок`,
    );
  }
  mark('страницы событий (активные + прошедшие + алиасы)');

  // Организаторы: /org/<id> — публичные профили организаторов (кандидаты: все
  // заполненные профили из RPC list_public_orgs + владельцы событий).
  // Профиль — из публичного RPC get_org_profile (как src/lib/api.ts:443-451).
  // Страница пишется если display_name непустой И (есть опубликованные события
  // || bio непустой) — пустышки остаются 404 и в sitemap не попадают.
  // КОНТАКТЫ (телефон/email/telegram/instagram и пр.) в статический HTML и
  // JSON-LD не выводятся НИКОГДА — даже при contacts_public=true: индексация
  // профиля не должна публиковать личные данные, их покажет живой React
  // (страница организатора в SPA выводит контакты при contacts_public=true).
  // EN-версия /en/org/<id>/ — та же страница на английском интерфейсе.
  // Набор и условие берём из общего расчёта (PUBLISHED_ORG_IDS, orgProfiles):
  // та же проверка, что у печати ссылки «Организатор» (orgProfilePublished).
  const orgItems = new Map(); // id → { active: [{ev,date}], past: [{ev,date}] }
  const orgBucket = (id) => {
    if (!orgItems.has(id)) orgItems.set(id, { active: [], past: [] });
    return orgItems.get(id);
  };
  for (const ev of events) {
    if (typeof ev?.owner_id !== 'string' || !ev.owner_id) continue;
    orgBucket(ev.owner_id).active.push({ ev, date: String(nextOccurrenceDate(ev, TODAY_ISO) ?? '') });
  }
  for (const { ev, date } of [...pastForLinks]
    .sort((a, b) => (eventLastDay(b) || '').localeCompare(eventLastDay(a) || ''))
    .map((ev) => ({ ev, date: String(eventLastDay(ev) ?? '') }))) {
    if (typeof ev?.owner_id !== 'string' || !ev.owner_id) continue;
    orgBucket(ev.owner_id).past.push({ ev, date });
  }
  for (const bucket of orgItems.values()) {
    bucket.active.sort((a, b) => a.date.localeCompare(b.date));
    bucket.past.sort((a, b) => b.date.localeCompare(a.date));
  }
  let pageOrgs = 0;
  let pageOrgsEn = 0;
  for (const id of PUBLISHED_ORG_IDS) {
    const profile = orgProfiles.get(id);
    const name = typeof profile?.display_name === 'string' ? profile.display_name.trim() : '';
    const bio = typeof profile?.bio === 'string' ? profile.bio.trim() : '';
    const url = `${SITE_URL}/org/${encodeURIComponent(id)}/`;
    const enUrl = `${SITE_URL}/en/org/${encodeURIComponent(id)}/`;
    const title = `${snippet(name, 40)}: события и афиша | MyPins`;
    // EN-заголовок: никакой кириллицы — русское имя транслитерируем
    let seoNameEn = name;
    if (ORG_CYRILLIC_RE.test(seoNameEn)) {
      seoNameEn = latinizeOrgName(seoNameEn);
      if (!seoNameEn) seoNameEn = 'Organizer';
    }
    const titleEn = `${snippet(seoNameEn, 40)}: events and listings | MyPins`;
    const description = orgSeoDescription(name, bio, 'ru');
    const descriptionEn = orgSeoDescription(name, bio, 'en');
    const avatar =
      typeof profile.avatar_url === 'string' && profile.avatar_url.trim()
        ? profile.avatar_url.trim()
        : '';
    const image = avatar ? absPhoto(avatar) : LOGO_URL;
    const items = orgItems.get(id) ?? { active: [], past: [] };
    // Профиль БЕЗ единого события (ни активного, ни прошедшего) — индексируемая
    // посадочная с self-canonical и нулём ссылок на события: ровно тот класс
    // «пустая страница», что запрещён гейтом sitemap. Условие публикации
    // (orgProfilePublished) не трогаем — профиль с bio остаётся доступным по
    // прямой ссылке (навигация не ломается), но из индекса и sitemap выпадает:
    // у Google нет повода обходить страницу, где событий не было никогда.
    const orgIndexable = orgProfileHasEvents(items);
    // Разметка блока: h1 имя + bio + «События организатора» (ближайшие, иначе
    // прошедшие; пусто — «Пока нет событий»). Контакты — не выводятся (см. выше).
    const orgBlockHtml = (lang) => {
      const en = lang === 'en';
      const head = `  <h1>${esc(name)}</h1>${bio ? `\n  <p>${esc(bio)}</p>` : ''}`;
      // Набор событий для языка: EN-версия показывает только события с EN-страницей
      const view = {
        active: en ? items.active.filter(({ ev }) => eventHasEn(ev)) : items.active,
        past: en ? items.past.filter(({ ev }) => eventHasEn(ev)) : items.past,
      };
      const list = orgEventsBlockHtml(lang, view.active, view.past);
      // Перелинковка: есть события — строка городов «Все события: …» (ссылки на
      // городские страницы уже печатает блок событий); событий нет — блок
      // «Афиша городов» + вход на /for-organizers/. Без этого страница профиля
      // без событий оставалась сиротой (0 исходящих и 0 входящих ссылок).
      const hasEvents = view.active.length > 0 || view.past.length > 0;
      const extra = hasEvents
        ? orgCitiesLineHtml(lang, view)
        : orgCitiesBlockHtml(lang);
      return `<div id="seo-org-block">\n${head}\n${list}\n${extra}\n</div>`;
    };
    const orgJsonLd = (urlLang, lang) => {
      const en = lang === 'en';
      // EN-версия: кириллицы в JSON-LD быть не должно — имя транслитерируем,
      // русский bio не переводим (поле description опускаем целиком).
      let ldName = name;
      if (en && ORG_CYRILLIC_RE.test(ldName)) {
        ldName = latinizeOrgName(ldName);
        if (!ldName || ORG_CYRILLIC_RE.test(ldName)) ldName = 'Organizer';
      }
      const ldBio = en && ORG_CYRILLIC_RE.test(bio) ? '' : bio;
      return {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'ProfilePage',
            url: urlLang,
            inLanguage: lang,
            mainEntity: {
              '@type': 'Organization',
              name: ldName,
              url: urlLang,
              logo: image,
              ...(ldBio ? { description: ldBio } : {}),
            },
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              {
                '@type': 'ListItem',
                position: 1,
                name: lang === 'en' ? 'Home' : 'Главная',
                item: `${SITE_URL}${lang === 'en' ? '/en' : ''}/`,
              },
              { '@type': 'ListItem', position: 2, name: ldName, item: urlLang },
            ],
          },
        ],
      };
    };
    writePage(baseHtml, `org/${encodeURIComponent(id)}`, {
      title,
      description,
      canonical: url,
      ogTitle: title,
      ogDescription: description,
      ogUrl: url,
      ogImage: image,
      jsonLd: orgJsonLd(url, 'ru'),
      hreflang: [
        { hreflang: 'ru', href: url },
        { hreflang: 'en', href: enUrl },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: orgBlockHtml('ru'),
      noindex: !orgIndexable,
    });
    if (orgIndexable) {
      locs.push(url);
      hreflangPairs.set(url, enUrl);
    }
    writePage(baseHtml, `en/org/${encodeURIComponent(id)}`, {
      lang: 'en',
      title: titleEn,
      description: descriptionEn,
      canonical: enUrl,
      ogTitle: titleEn,
      ogDescription: descriptionEn,
      ogUrl: enUrl,
      ogImage: image,
      jsonLd: orgJsonLd(enUrl, 'en'),
      hreflang: [
        { hreflang: 'en', href: enUrl },
        { hreflang: 'ru', href: url },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: orgBlockHtml('en'),
      noindex: !orgIndexable,
    });
    if (orgIndexable) locs.push(enUrl);
    pageOrgs += 1;
    pageOrgsEn += 1;
    console.log(
      `  /org/${id}/index.html + /en/org/${id}/ (событий: активных ${items.active.length}, прошедших ${items.past.length})`,
    );
  }
  console.log(
    `  организаторов: ${pageOrgs} (RU+EN, EN ${pageOrgsEn}), страниц всего: ${locs.length}`,
  );

  // Блог: /blog/ + /blog/<slug>/ — статьи из src/content/articles.json
  // (единый источник с SPA src/pages/Blog.tsx; тексты дословно, здесь не
  // дублируются). URL со слэшем, как у городов/событий. <lastmod> статей в
  // sitemap = datePublished, у /blog/ — дата свежей статьи.
  const blogArticles = loadArticles();
  if (!blogArticles.length) {
    console.error('seo-prerender: articles.json пуст — блог не публикуем.');
    process.exit(1);
  }
  const blogUrl = `${SITE_URL}/blog/`;
  const enBlogUrl = `${SITE_URL}/en/blog/`;
  const blogLastmod = [...blogArticles]
    .map((a) => a.datePublished)
    .filter(Boolean)
    .sort()
    .at(-1);
  // Индекс блога RU (hreflang-пара на /en/blog/) + EN (контент из *_en полей)
  writePage(baseHtml, 'blog', {
    title: BLOG_META.title,
    description: BLOG_META.description,
    canonical: blogUrl,
    ogTitle: BLOG_META.title,
    ogDescription: BLOG_META.description,
    ogUrl: blogUrl,
    ogImage: LOGO_URL,
    jsonLd: blogIndexJsonLd(blogArticles),
    hreflang: [
      { hreflang: 'ru', href: blogUrl },
      { hreflang: 'en', href: enBlogUrl },
      { hreflang: 'x-default', href: enRoot },
    ],
    bodySeo: blogIndexSeoHtml(blogArticles),
  });
  locs.push(blogUrl);
  hreflangPairs.set(blogUrl, enBlogUrl);
  if (blogLastmod) lastmods.set(blogUrl, blogLastmod);
  console.log('  /blog/index.html');
  writePage(baseHtml, 'en/blog', {
    lang: 'en',
    title: 'MyPins Blog: Bali, Vietnam and Cyprus event guides | MyPins',
    description:
      'Guides to the event scenes of Nha Trang, Bali, Da Nang and Cyprus: where to go, what to see and how much events cost. Round-ups by the MyPins team.',
    canonical: enBlogUrl,
    ogTitle: 'MyPins Blog: Bali, Vietnam and Cyprus event guides | MyPins',
    ogDescription:
      'Guides to the event scenes of Nha Trang, Bali, Da Nang and Cyprus: where to go, what to see and how much events cost. Round-ups by the MyPins team.',
    ogUrl: enBlogUrl,
    ogImage: LOGO_URL,
    jsonLd: blogIndexJsonLd(blogArticles, 'en'),
    hreflang: [
      { hreflang: 'en', href: enBlogUrl },
      { hreflang: 'ru', href: blogUrl },
      { hreflang: 'x-default', href: enRoot },
    ],
    bodySeo: blogIndexSeoHtml(blogArticles, 'en'),
  });
  locs.push(enBlogUrl);
  if (blogLastmod) lastmods.set(enBlogUrl, blogLastmod);
  console.log('  /en/blog/index.html');
  for (const a of blogArticles) {
    if (!a || typeof a.slug !== 'string' || !a.slug) continue;
    const url = `${SITE_URL}/blog/${a.slug}/`;
    const enUrl = `${SITE_URL}/en/blog/${a.slug}/`;
    writePage(baseHtml, `blog/${a.slug}`, {
      title: String(a.title ?? ''),
      description: String(a.description ?? ''),
      canonical: url,
      ogTitle: String(a.title ?? ''),
      ogDescription: String(a.description ?? ''),
      ogUrl: url,
      ogImage: LOGO_URL,
      jsonLd: articleJsonLd(a, url),
      hreflang: [
        { hreflang: 'ru', href: url },
        { hreflang: 'en', href: enUrl },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: articleSeoHtml(a, 'ru', linkCtx(`/blog/${a.slug}/`)),
    });
    locs.push(url);
    hreflangPairs.set(url, enUrl);
    // EN-версия статьи — только если есть *_en контент (иначе 404, SPA
    // покажет RU-статью с переводом UI — см. 1.3 промпта R)
    if (a.h1_en || a.sections_en) {
      const titleEn = a.title_en || a.title;
      const descEn = a.description_en || a.description;
      writePage(baseHtml, `en/blog/${a.slug}`, {
        lang: 'en',
        title: String(titleEn ?? ''),
        description: String(descEn ?? ''),
        canonical: enUrl,
        ogTitle: String(titleEn ?? ''),
        ogDescription: String(descEn ?? ''),
        ogUrl: enUrl,
        ogImage: LOGO_URL,
        jsonLd: articleJsonLd(a, enUrl, 'en'),
        hreflang: [
          { hreflang: 'en', href: enUrl },
          { hreflang: 'ru', href: url },
          { hreflang: 'x-default', href: enRoot },
        ],
        bodySeo: articleSeoHtml(a, 'en', linkCtx(`/en/blog/${a.slug}/`)),
      });
      locs.push(enUrl);
      if (a.datePublished) lastmods.set(enUrl, a.datePublished);
      console.log(`  /en/blog/${a.slug}/index.html`);
    }
    if (a.datePublished) lastmods.set(url, a.datePublished);
    console.log(`  /blog/${a.slug}/index.html`);
  }
  console.log(`  статей: ${blogArticles.length}, страниц всего: ${locs.length}`);

  // B2B-страница «Для организаторов»: /for-organizers/ — контент из
  // src/content/forOrganizers.json (единый источник с SPA, тексты здесь не
  // дублируются). JSON-LD: AboutPage + BreadcrumbList + FAQPage.
  // EN-версия /en/for-organizers/ — из *_en полей (заголовки, intro_en,
  // sections_en, faq_en, final_en).
  const organizers = loadForOrganizers();
  const organizersUrl = `${SITE_URL}/for-organizers/`;
  const enOrganizersUrl = `${SITE_URL}/en/for-organizers/`;
  writePage(baseHtml, 'for-organizers', {
    title: String(organizers.title ?? ''),
    description: String(organizers.description ?? ''),
    canonical: organizersUrl,
    ogTitle: String(organizers.title ?? ''),
    ogDescription: String(organizers.description ?? ''),
    ogUrl: organizersUrl,
    ogImage: LOGO_URL,
    jsonLd: forOrganizersJsonLd(organizers, organizersUrl),
    hreflang: [
      { hreflang: 'ru', href: organizersUrl },
      { hreflang: 'en', href: enOrganizersUrl },
      { hreflang: 'x-default', href: enRoot },
    ],
    bodySeo: forOrganizersSeoHtml(organizers, 'ru', linkCtx('/for-organizers/')),
  });
  locs.push(organizersUrl);
  hreflangPairs.set(organizersUrl, enOrganizersUrl);
  lastmods.set(organizersUrl, TODAY_ISO);
  console.log('  /for-organizers/index.html');
  writePage(baseHtml, 'en/for-organizers', {
    lang: 'en',
    title: String((organizers.title_en || organizers.title) ?? ''),
    description: String((organizers.description_en || organizers.description) ?? ''),
    canonical: enOrganizersUrl,
    ogTitle: String((organizers.title_en || organizers.title) ?? ''),
    ogDescription: String((organizers.description_en || organizers.description) ?? ''),
    ogUrl: enOrganizersUrl,
    ogImage: LOGO_URL,
    jsonLd: forOrganizersJsonLd(organizers, enOrganizersUrl, 'en'),
    hreflang: [
      { hreflang: 'en', href: enOrganizersUrl },
      { hreflang: 'ru', href: organizersUrl },
      { hreflang: 'x-default', href: enRoot },
    ],
    bodySeo: forOrganizersSeoHtml(organizers, 'en', linkCtx('/en/for-organizers/')),
  });
  locs.push(enOrganizersUrl);
  lastmods.set(enOrganizersUrl, TODAY_ISO);
  console.log('  /en/for-organizers/index.html');

  // Страница «О проекте»: /about/ — контент из src/content/about.json (единый
  // источник с SPA, тексты здесь не дублируются). JSON-LD: AboutPage +
  // Organization (контакт редакции) + BreadcrumbList. EN — /en/about/ из *_en.
  const about = loadAbout();
  const aboutUrl = `${SITE_URL}/about/`;
  const enAboutUrl = `${SITE_URL}/en/about/`;
  writePage(baseHtml, 'about', {
    title: String(about.title ?? ''),
    description: String(about.description ?? ''),
    canonical: aboutUrl,
    ogTitle: String(about.title ?? ''),
    ogDescription: String(about.description ?? ''),
    ogUrl: aboutUrl,
    ogImage: LOGO_URL,
    jsonLd: aboutJsonLd(about, aboutUrl),
    hreflang: [
      { hreflang: 'ru', href: aboutUrl },
      { hreflang: 'en', href: enAboutUrl },
      { hreflang: 'x-default', href: enRoot },
    ],
    bodySeo: aboutSeoHtml(about, 'ru', linkCtx('/about/')),
  });
  locs.push(aboutUrl);
  hreflangPairs.set(aboutUrl, enAboutUrl);
  lastmods.set(aboutUrl, TODAY_ISO);
  console.log('  /about/index.html');
  writePage(baseHtml, 'en/about', {
    lang: 'en',
    title: String((about.title_en || about.title) ?? ''),
    description: String((about.description_en || about.description) ?? ''),
    canonical: enAboutUrl,
    ogTitle: String((about.title_en || about.title) ?? ''),
    ogDescription: String((about.description_en || about.description) ?? ''),
    ogUrl: enAboutUrl,
    ogImage: LOGO_URL,
    jsonLd: aboutJsonLd(about, enAboutUrl, 'en'),
    hreflang: [
      { hreflang: 'en', href: enAboutUrl },
      { hreflang: 'ru', href: aboutUrl },
      { hreflang: 'x-default', href: enRoot },
    ],
    bodySeo: aboutSeoHtml(about, 'en', linkCtx('/en/about/')),
  });
  locs.push(enAboutUrl);
  lastmods.set(enAboutUrl, TODAY_ISO);
  console.log('  /en/about/index.html');

  // Главная (RU / + EN /en/) регистрируется в sitemap ЗДЕСЬ (до его записи);
  // сами файлы пишутся в самом конце main() из baseHtml (см. ниже).
  hreflangPairs.set(`${SITE_URL}/`, enRoot);
  locs.push(enRoot);

  // sitemap.xml (перезапись). <lastmod> = дата сборки (TODAY_ISO) — сигнал
  // поисковикам, что контент страницы мог измениться; статьи блога несут
  // <lastmod> = datePublished (см. lastmods). У парных <url> (RU↔EN) — по два
  // <xhtml:link rel="alternate" hreflang="ru|en"> + x-default на главную /en/
  // (один urlset, xmlns:xhtml объявлен).
  const pairLinks = (u) => {
    const isEn = u.startsWith(`${SITE_URL}/en/`);
    // RU-версия: прямая пара из map; EN-версия: ищем RU по значению
    let ruUrl = hreflangPairs.get(u) ? u : null;
    if (isEn) {
      ruUrl = [...hreflangPairs.entries()].find(([, v]) => v === u)?.[0] ?? null;
    } else if (!hreflangPairs.has(u)) {
      ruUrl = null;
    }
    if (!ruUrl) {
      // НЕПАРНАЯ страница (RU-only ячейка, событие без перевода, org и т.п.):
      // две self-аннотации — язык страницы + x-default на тот же адрес.
      // Раньше таких <url> в карте было 10 без единой аннотации; инвариант:
      // у каждого <url> ровно 3 (парные) или ровно 2 (непарные) xhtml:link.
      const ownLang = isEn ? 'en' : 'ru';
      return `\n    <xhtml:link rel="alternate" hreflang="${ownLang}" href="${esc(u)}" />\n    <xhtml:link rel="alternate" hreflang="x-default" href="${esc(u)}" />`;
    }
    const enUrl = isEn ? u : hreflangPairs.get(u);
    const selfRu = `    <xhtml:link rel="alternate" hreflang="ru" href="${esc(ruUrl)}" />\n`;
    const selfEn = `    <xhtml:link rel="alternate" hreflang="en" href="${esc(enUrl)}" />\n`;
    return `\n${selfRu}${selfEn}    <xhtml:link rel="alternate" hreflang="x-default" href="${esc(enRoot)}" />`;
  };
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...locs
      .slice()
      .sort((a, b) => a.localeCompare(b))
      .map(
        (u) =>
          `  <url><loc>${esc(u)}</loc><lastmod>${lastmods.get(u) ?? TODAY_ISO}</lastmod>${pairLinks(u)}\n  </url>`,
      ),
    '</urlset>',
    '',
  ].join('\n');
  mark('прочие страницы (города/категории/блог/о проекте)');
  mark('ИТОГО');
  writeFileSync(join(DIST, 'sitemap.xml'), xml);
  console.log(`  dist/sitemap.xml: ${locs.length} URL`);
  // Ссылки статей — по фактическим файлам dist (все страницы уже записаны)
  fixArticleLinks();

  // Главная — в САМУЮ ПОСЛЕДНЮЮ очередь и из того же baseHtml (он не
  // менялся: renderPage возвращает новую строку, а dist/index.html
  // перезаписывается только здесь): в body добавляется статический видимый
  // блок #seo-home-block, в head — canonical https://mypins.site/
  // (в базовом index.html canonical не было). Остальные страницы уже
  // отрендерены, поэтому блок главной на них не попадает. Писать главную
  // раньше — значит отдать renderPage index.html с блоком на все страницы.
  // writePage не подходит: пустой path не создаст файл.
  const homeTitle = /<title>([\s\S]*?)<\/title>/i.exec(baseHtml)?.[1] ?? '';
  const homeDescription =
    /<meta\s+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(baseHtml)?.[1] ?? '';
  writeFileSync(
    join(DIST, 'index.html'),
    renderPage(baseHtml, {
      lang: 'ru',
      title: homeTitle,
      description: homeDescription,
      canonical: `${SITE_URL}/`,
      ogTitle: homeTitle,
      ogDescription: homeDescription,
      ogUrl: `${SITE_URL}/`,
      ogImage: LOGO_URL,
      hreflang: [
        { hreflang: 'ru', href: `${SITE_URL}/` },
        { hreflang: 'en', href: enRoot },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: homeSeoHtml(homeEvents(events)),
      introPreview: '/images/map-preview-main.webp',
    }),
  );
  hreflangPairs.set(`${SITE_URL}/`, enRoot);
  console.log('  dist/index.html: seo-home-block (главная)');

  // EN-главная /en/: dist/en/index.html — из того же baseHtml, lang="en",
  // EN-title/description, canonical/og:url /en/, hreflang-пара на / + x-default
  // (на себя — x-default /en/ — как у всех EN-страниц), EN-блок #seo-home-block.
  const homeTitleEn = 'Events on the Map: Bali, Da Nang, Nha Trang, Cyprus | MyPins';
  const homeDescriptionEn =
    'MyPins is an events map for travellers and expats: concerts, parties, yoga and markets in Bali, Da Nang, Nha Trang and Cyprus with dates, venues and prices.';
  writeFileSync(
    join(DIST, 'en/index.html'),
    renderPage(baseHtml, {
      lang: 'en',
      title: homeTitleEn,
      description: homeDescriptionEn,
      canonical: enRoot,
      ogTitle: homeTitleEn,
      ogDescription: homeDescriptionEn,
      ogUrl: enRoot,
      ogImage: LOGO_URL,
      hreflang: [
        { hreflang: 'en', href: enRoot },
        { hreflang: 'ru', href: `${SITE_URL}/` },
        { hreflang: 'x-default', href: enRoot },
      ],
      bodySeo: homeSeoHtmlEn(homeEvents(events, true)),
      introPreview: '/images/map-preview-main.webp',
    }),
  );
  console.log('  dist/en/index.html: seo-home-block EN (главная /en/)');

  // Итог по мёртвым /event/-ссылкам в контенте (статьи, /about/, /for-organizers/):
  // ссылка снята, текст пункта сохранён. Сборку не прерываем (exit 0) — контент
  // мог устареть, а ночной CI-деплой блокировать нельзя.
  for (const d of deadEventLinks) {
    console.log(`SEO: мёртвая ссылка ${d.href} на странице ${d.context}`);
  }
  console.log(`SEO: битых ссылок на события в контенте: ${deadEventLinks.length}`);
  // Переписанные ссылки (RU-текст → RU-адрес, EN-текст → EN-адрес события):
  // печатаем каждую и итог, чтобы расхождение слоёв было видно в логе сборки.
  for (const r of articleLinkRewrites) {
    console.log(`SEO: article-link: ${r.context} ${r.from} → ${r.to}`);
  }
  console.log(`SEO: article-link: переписано ссылок на события: ${articleLinkRewrites.length}`);
}

export { isFactsPlaceholder, eventDescriptionRu, eventDescriptionEn, monthPageHtml, orgProfileHasEvents, eventJsonLd, catMonthPageHtml, catMonthEvents, catMonthKeys, catCellFacts, catShortText, catMonthSeed, catMonthH1, catMonthTitle, catMonthDescription, catVenueOf, seoBlockText, textSimilarity, textSimilaritySym, smMatchingBlocks, catMonthCrossTitles };

// SEO_NO_RUN=1 — импорт модуля ради юнит-проверки функций без сборки страниц
if (!process.env.SEO_NO_RUN) {
  main().catch((e) => {
    if (isQuotaError(e)) quotaSkip();
    console.error(`seo-prerender: критическая ошибка: ${e.stack || e.message}`);
    process.exit(1);
  });
}
