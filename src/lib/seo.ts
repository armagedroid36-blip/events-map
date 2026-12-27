// Живые мета-теги в SPA (SEO, промпт B): при клиентских переходах head
// отражает открытую страницу — title, meta description, link canonical и
// Open Graph. Шаблоны строк СИНХРОННЫ со статическим пре-рендером
// scripts/seo-prerender.mjs (титулы/описания городов — CITY_PAGES там же,
// логика описания события — функции snippet/ruDate/cutSafe ниже, копия из
// скрипта). При правке шаблонов менять оба места.
//
// ЯЗЫК ПУБЛИЧНОЙ СТРАНИЦЫ = язык из URL (промпт R): /en/* — 'en', корневые
// пути — 'ru'. Все apply* определяют его сами (isEnPath) и строят
// canonical/og:url с префиксом /en; на парных страницах (главная, города,
// blog/статьи, for-organizers, about) выставляется link rel=alternate
// hreflang (ru/en + x-default = https://mypins.site/en/), на непарных
// (событие без перевода, 404, /org/<id>, личные hash-разделы) hreflang-теги
// удаляются.
//
// Маршруты:
//   '/' / '/en'           — базовые (RU/EN), canonical https://mypins.site(/en)/
//   /bali, /da-nang, ...  — CITY_PAGES, canonical https://mypins.site/<city>/ (со слэшем)
//   /event/<id>/<slug>    — «<название> — <дата ближайшего вхождения> · <город>»,
//                           описание «Город, дата. текст»,
//                           canonical https://mypins.site/event/<id>/<slug>/ + og:*;
//                           EN-версия (title_en) — canonical /en/event/...
//   вне списка (404, /org/<id>, hash-разделы) — базовые title/description,
//                           canonical и og:url УДАЛЯЮТСЯ (как в статике, где
//                           их в index.html нет)
import { config } from '../config';
import { eventTitleCore } from './titleCore.mjs';
import { photoUrl } from './api';
import { todayIso, isArchiveIndexable } from './dates';
import { eventHasEn, eventSlug } from './slug';
import { nextOccurrenceDate } from './recurrence';
import {
  CITY_NAME_BY_PATH,
  CITY_NAME_RU,
  CITY_NAME_RU_LOCATIVE,
  cityCrumbLabel,
  cityLocativeRu,
  placeCityLabel,
  placeCityPrefix,
  placeLabel,
} from './address';
import type { CityPath } from './address';
import { categoryDescription, categoryPageHref, categoryTitle } from './categoryPages';
import type { CellFacts } from './categoryPages';
import type {
  AboutContent,
  Article,
  Category,
  EventItem,
  ForOrganizersContent,
  OrgProfile,
} from './types';

/** Адрес сайта без хвостового слэша (config.siteUrl = 'https://mypins.site/') */
const SITE_URL = config.siteUrl.replace(/\/+$/, '');

/** Публичный путь начинается с /en → EN-версия страницы (единственный
 * источник языка публичных путей — URL; браузер/localStorage не учитываем) */
export function isEnPath(p: string): boolean {
  return p === '/en' || p.startsWith('/en/');
}

/** Путь БЕЗ языкового префикса: '/en/bali' → '/bali', '/en' → '/' */
export function stripLangPrefix(p: string): string {
  if (!isEnPath(p)) return p;
  const s = p.replace(/^\/en/, '');
  return s === '' ? '/' : s;
}

// Базовые title/description главной — синхронно с index.html (RU) и с
// EN-версией пре-рендера dist/en/index.html (EN). НЕ читать из DOM при
// загрузке модуля: SPA может стартовать на /en (document.title уже EN),
// и RU-версия '/' получила бы чужие EN-значения. Константы обеих версий.
const BASE_TITLE =
  'События на карте: Бали, Дананг, Нячанг, Кипр';
const BASE_DESCRIPTION =
  'Концерты, фестивали и вечеринки на карте Бали, Дананга, Нячанга и Кипра. Concerts, festivals and parties on the map of Bali, Da Nang, Nha Trang and Cyprus.';

// EN-версия главной /en/ — синхронно с пре-рендером (homeTitleEn в main()).
const BASE_TITLE_EN = 'Events on the Map: Bali, Da Nang, Nha Trang, Cyprus | MyPins';
const BASE_DESCRIPTION_EN =
  'MyPins is an events map for travellers and expats: concerts, parties, yoga and markets in Bali, Da Nang, Nha Trang and Cyprus with dates, venues and prices.';

// Города — ровно те, что в CITY_PAGES (scripts/seo-prerender.mjs:76-95);
// путь = slugify(labelEn) из config.quickLocations. EN-версии — CITY_PAGES_EN.
const CITY_META: Record<string, { title: string; description: string }> = {
  bali: {
    title: 'Мероприятия на Бали: афиша и куда сходить | Events in Bali',
    description:
      'Мероприятия на Бали: концерты, вечеринки, йога, маркеты и фестивали. Афиша с датами, местами и ценами. Bali events on the map.',
  },
  'da-nang': {
    title: 'Мероприятия в Дананге: афиша и куда сходить | Da Nang',
    description:
      'Мероприятия в Дананге: концерты, вечеринки, йога и фестивали. Афиша для экспатов и туристов с датами, местами и ценами.',
  },
  'nha-trang': {
    title: 'Мероприятия в Нячанге: афиша и куда сходить | Nha Trang',
    description:
      'Мероприятия в Нячанге: вечеринки, концерты, шоу и встречи. Афиша с датами, местами и ценами для туристов и экспатов.',
  },
  nicosia: {
    title: 'Мероприятия в Никосии: афиша и куда сходить | Nicosia',
    description:
      'Афиша Никосии: театр, концерты, выставки и лекции в столице Кипра круглый год — в Старом городе, Строволосе и Лации. Даты, площадки и цены на карте MyPins.',
  },
  limassol: {
    title: 'Мероприятия в Лимасоле: афиша и куда сходить | Limassol',
    description:
      'Афиша Лимасола: концерты, фестивали, вечеринки и open-air события на набережной Молос и в старом порту. Даты, площадки и цены на карте MyPins.',
  },
  larnaca: {
    title: 'Мероприятия в Ларнаке: афиша и куда сходить | Larnaca',
    description:
      'Афиша Ларнаки: концерты на набережной Финикудес, спорт, яхтинг, выставки и семейные события у моря. Даты, площадки и цены — на карте MyPins.',
  },
  paphos: {
    title: 'Мероприятия в Пафосе: афиша и куда сходить | Paphos',
    description:
      'Афиша Пафоса: концерты в античном одеоне, фестивали у гавани и события курортов Корал-Бэй, Пейя и Полиса. Даты, площадки и цены на карте MyPins.',
  },
  cyprus: {
    title: 'Мероприятия на Кипре: афиша и куда сходить | Events in Cyprus',
    description:
      'Мероприятия на Кипре: фестивали, концерты, спорт и экскурсии в Лимасоле, Никосии, Ларнаке, Пафосе и Ая-Напе. Афиша с датами, местами и ценами.',
  },
};

// EN-версии title/description городов — синхронно с CITY_PAGES_EN пре-рендера.
const CITY_META_EN: Record<string, { title: string; description: string }> = {
  bali: {
    title: 'Events in Bali: concerts, parties and festivals | MyPins',
    description:
      'Bali events map for travellers and expats: concerts, parties, yoga, markets and festivals with dates, venues and prices.',
  },
  'da-nang': {
    title: 'Events in Da Nang: parties, concerts and meetups | MyPins',
    description:
      'Da Nang events map for expats and travellers: parties, concerts, yoga and meetups with dates, venues and prices.',
  },
  'nha-trang': {
    title: 'Events in Nha Trang: concerts, shows and parties | MyPins',
    description:
      'Nha Trang events map for travellers and expats: concerts, shows, parties and speaking clubs with dates, venues and prices.',
  },
  nicosia: {
    title: 'Events in Nicosia: theatre, concerts and what to do | MyPins',
    description:
      'Nicosia events map: theatre, concerts, exhibitions and talks in the capital of Cyprus all year round — Old Town, Strovolos and Latsia. Dates and prices.',
  },
  limassol: {
    title: 'Events in Limassol: festivals, concerts and parties | MyPins',
    description:
      'Limassol events map: concerts, festivals, parties and open-air shows at the Molos promenade and the old port. Dates, venues and prices on MyPins.',
  },
  larnaca: {
    title: 'Events in Larnaca: seaside concerts and sport | MyPins',
    description:
      'Larnaca events map: concerts on Finikoudes, sailing, kitesurfing, exhibitions and family events by the sea. Dates, venues and prices on MyPins.',
  },
  paphos: {
    title: 'Events in Paphos: Odeon concerts and festivals | MyPins',
    description:
      'Paphos events map: concerts at the ancient Odeon, harbour festivals and events in Coral Bay, Peyia and Polis. Dates, venues and prices on MyPins.',
  },
  cyprus: {
    title: "Events in Cyprus: concerts, festivals and what's on | MyPins",
    description:
      'Cyprus events map for travellers and expats: festivals, concerts, sport and tours in Limassol, Nicosia, Larnaca, Paphos, Ayia Napa with dates and prices.',
  },
};

const RU_MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const EN_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** «2026-09-05» → «5 сентября 2026» (русские месяцы вручную, без TZ-сюрпризов Intl) */
export function ruDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = RU_MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : (iso ?? '');
}

/** «2026-09-05» → «September 5, 2026» (EN, без TZ-сюрпризов Intl) */
export function enDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = EN_MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : (iso ?? '');
}

/** Короткие месяцы — только для title: дата сжимается, чтобы название влезло
 *  целиком (каскад в titleCore). Description/крошки/JSON-LD остаются на полной. */
const RU_MONTHS_SHORT = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
];
const EN_MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** «2026-09-05» → «5 сен 2026» (короткая форма для title, год обязателен) */
export function ruDateShort(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = RU_MONTHS_SHORT[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : (iso ?? '');
}

/** «2026-09-05» → «Sep 5, 2026» (короткая форма для title, год обязателен) */
export function enDateShort(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = EN_MONTHS_SHORT[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : (iso ?? '');
}

/** Дата на языке интерфейса (страницы): для публичных страниц язык = из URL */
export function lDate(iso: string | null | undefined, lang: 'ru' | 'en'): string {
  return lang === 'en' ? enDate(iso) : ruDate(iso);
}

/** Обрезка без разрыва суррогатной пары (эмодзи) — иначе в строке U+FFFD */
function cutSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const code = cut.charCodeAt(cut.length - 1);
  // Высокий суррогат без низкого — отрезать, чтобы не писать U+FFFD
  return code >= 0xd800 && code <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Вычистить HTML/переносы, обрезать по границе слова (title ~65, desc ~160) */
function snippet(text: string | null | undefined, max: number): string {
  const clean = String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.length <= max) return clean;
  const cut = cutSafe(clean, max);
  const space = cut.lastIndexOf(' ');
  const head = (space > max * 0.6 ? cut.slice(0, space) : cut)
    .replace(/[\s,.;:—–-]+$/, '')
    .trim();
  return `${head}…`;
}

/** Заголовок событийной страницы: название сохраняется ЦЕЛИКОМ, пока влезает
 *  в 65 знаков, и сжимается хвост — сначала дата (короткая форма), потом город,
 *  и только последним режется название. Формула — в общем модуле titleCore.mjs
 *  (тот же каскад в seo-prerender.mjs). dateShort пуст → прежнее поведение. */
function eventTitle(
  name: string | null | undefined,
  date: string,
  city: string,
  lang: 'ru' | 'en' = 'ru',
  cityShort = '',
  dateShort = '',
): string {
  const cleanName =
    String(name ?? '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || (lang === 'en' ? 'Event' : 'Событие');
  return eventTitleCore(cleanName, date, city, lang, cityShort, dateShort);
}

/**
 * Финальный title страницы, пересобранный в сборке из-за коллизии
 * (суффикс-различитель · время/площадка). Карта #seo-title-override лежит в
 * HTML только у страниц-коллизий; обычные страницы её не имеют.
 */
let titleOverrideCache: { id: string; lang: string; title: string } | null | undefined;
function readTitleOverride(): { id: string; lang: string; title: string } | null {
  if (titleOverrideCache !== undefined) return titleOverrideCache;
  titleOverrideCache = null;
  const el = document.getElementById('seo-title-override');
  if (el) {
    try {
      const raw = JSON.parse(el.textContent || '');
      if (raw && typeof raw.id === 'string' && typeof raw.title === 'string') {
        titleOverrideCache = { id: raw.id, lang: String(raw.lang || ''), title: raw.title };
      }
    } catch {
      /* битый JSON — работаем по базовому правилу */
    }
  }
  return titleOverrideCache;
}

interface HeadMeta {
  title: string;
  description: string;
  /** 'en' для /en/* (язык публичной страницы = язык из URL) */
  lang?: 'ru' | 'en';
  /** null — canonical удаляется (маршрут вне списка/404) */
  canonical: string | null;
  /** null — og-теги удаляются; на обычных страницах их нет (как в index.html) */
  og: Record<string, string> | null;
  /**
   * hreflang-аннотации страницы. Парная страница (RU↔EN) — полный набор
   * (ru + en + x-default = /en/). Страница без пары (событие без перевода,
   * RU-only ячейка) — две self-аннотации: язык её URL + x-default на неё же
   * (как sitemap.xml и статика). null/undefined — тегов нет вовсе (404,
   * маршрут вне списка, консолидированный дубль): старые теги удаляются.
   */
  hreflang: { hreflang: string; href: string }[] | null;
  /**
   * Содержимое <meta name="robots">. undefined/null — тега нет (обычные
   * страницы). Архивная страница вне окна индексируемости получает
   * 'noindex, follow': статический тег уже стоит в HTML и при гидратации
   * обновляется, а не удаляется (см. setRobots).
   */
  robots?: string | null;
}

const OG_PROPS = ['og:title', 'og:description', 'og:url', 'og:image'] as const;

/** hreflang на парной странице: ru/en + x-default = /en/. Вызывается во всех
 * apply*: парные страницы передают пары, непарные — null (теги удаляются). */
function setHreflang(pairs: { hreflang: string; href: string }[] | null): void {
  document.head
    .querySelectorAll('link[rel="alternate"][hreflang]')
    .forEach((el) => el.remove());
  for (const p of pairs ?? []) {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.hreflang = p.hreflang;
    link.href = p.href;
    document.head.appendChild(link);
  }
}

/** Хвост URL события по языку: слаг названия на языке страницы (RU — title_ru,
 *  EN — title_en; та же функция у пре-рендера — src/lib/slug.ts) */
function eventTail(ev: EventItem, en: boolean): string {
  return eventSlug(ev, en ? 'en' : 'ru');
}

/** Полный URL события на языке страницы (en → /en/event/... при EN-версии) */
function eventUrl(ev: EventItem, en: boolean): string {
  const tail = eventTail(ev, en);
  return `${SITE_URL}${en ? '/en' : ''}/event/${encodeURIComponent(ev.id)}/${tail}/`;
}

function setMetaDescription(content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!el) {
    el = document.createElement('meta');
    el.name = 'description';
    document.head.appendChild(el);
  }
  el.content = content;
}

/**
 * <meta name="robots"> — ровно один тег на страницу. null/undefined — тег
 * удаляется (в базовом index.html его нет). На архивной странице вне окна
 * индексируемости статический тег уже стоит в HTML: при гидратации он не
 * удаляется, а обновляется тем же значением — noindex переживает SPA-рендер.
 */
function setRobots(content: string | null | undefined): void {
  const els = document.head.querySelectorAll<HTMLMetaElement>('meta[name="robots"]');
  if (!content) {
    els.forEach((el) => el.remove());
    return;
  }
  if (els.length > 0) {
    els.forEach((el, i) => {
      if (i === 0) el.content = content;
      else el.remove();
    });
    return;
  }
  const meta = document.createElement('meta');
  meta.name = 'robots';
  meta.content = content;
  document.head.appendChild(meta);
}

function setCanonical(href: string | null): void {
  const el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!href) {
    el?.remove();
    return;
  }
  if (el) {
    el.href = href;
    return;
  }
  const link = document.createElement('link');
  link.rel = 'canonical';
  link.href = href;
  document.head.appendChild(link);
}

function setOgTags(og: Record<string, string> | null): void {
  for (const prop of OG_PROPS) {
    const value = og?.[prop];
    const el = document.head.querySelector<HTMLMetaElement>(`meta[property="${prop}"]`);
    if (!value) {
      el?.remove();
      continue;
    }
    if (el) {
      el.content = value;
      continue;
    }
    const meta = document.createElement('meta');
    meta.setAttribute('property', prop);
    meta.content = value;
    document.head.appendChild(meta);
  }
}

function apply(meta: HeadMeta): void {
  document.title = meta.title;
  // Язык публичной страницы отражается и в <html lang> (SPA-переходы
  // между /en/* и корневыми путями не перезагружают документ)
  document.documentElement.lang = meta.lang ?? 'ru';
  setMetaDescription(meta.description);
  setCanonical(meta.canonical);
  setOgTags(meta.og);
  setHreflang(meta.hreflang ?? null);
  setRobots(meta.robots ?? null);
}

/**
 * hreflang НЕПАРНОЙ страницы (нет EN-версии): две self-аннотации — язык самого
 * URL (ru для /event/…, en для /en/…) и x-default на тот же адрес. Ровно то,
 * что sitemap.xml отдаёт у непарного <url> (seo-prerender.mjs, pairLinks) и что
 * статика ставит на «эту неделю»/месячные страницы; без этого гидратация
 * снимала статические теги и head расходился с картой.
 */
function hreflangSelf(url: string): { hreflang: string; href: string }[] {
  const lang = url.startsWith(`${SITE_URL}/en/`) ? 'en' : 'ru';
  return [
    { hreflang: lang, href: url },
    { hreflang: 'x-default', href: url },
  ];
}

/** hreflang-пары пары (главная/город/статья/…): полный набор для обеих версий */
function hreflangPairsFor(ruUrl: string, enUrl: string): { hreflang: string; href: string }[] {
  return [
    { hreflang: 'ru', href: ruUrl },
    { hreflang: 'en', href: enUrl },
    { hreflang: 'x-default', href: `${SITE_URL}/en/` },
  ];
}

/** Главная карта '/': базовые title/description, canonical https://mypins.site/.
 * EN-версия (/en): EN-title/description, canonical https://mypins.site/en/. */
export function applyHomeMeta(): void {
  const en = isEnPath(window.location.pathname);
  const url = `${SITE_URL}${en ? '/en' : ''}/`;
  const title = en ? BASE_TITLE_EN : BASE_TITLE;
  const description = en ? BASE_DESCRIPTION_EN : BASE_DESCRIPTION;
  apply({
    title,
    description,
    lang: en ? 'en' : 'ru',
    canonical: url,
    // og — как в статике (og:description обязан совпадать с description):
    // og:null стирал теги пре-рендера при гидратации главной.
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': url,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hreflangPairsFor(`${SITE_URL}/`, `${SITE_URL}/en/`),
  });
}

/**
 * Маршруты вне списка (404-заглушка, /org/<id>, hash-разделы #/profile и пр.):
 * базовые title/description, canonical и og-теги удаляются — нельзя оставлять
 * canonical/og предыдущей страницы на 404 или чужом маршруте. hreflang тоже
 * удаляется (у этих страниц нет EN-версии).
 */
export function applyGenericMeta(): void {
  const en = isEnPath(window.location.pathname);
  // Страница-алиас #seo-alias-map: канонический адрес берётся из карты и НЕ
  // снимается базовой метой. Гонка гидратации (мета применена до данных
  // ячейки) иначе оставляла алиас без canonical — гейт рендера краснел
  // «нет canonical» на /bali/cinema/ (прогоны 493-496, 18.12.2026).
  const aliasCanonical = categoryAliasCanonical(window.location.pathname);
  apply({
    title: en ? BASE_TITLE_EN : BASE_TITLE,
    description: en ? BASE_DESCRIPTION_EN : BASE_DESCRIPTION,
    lang: en ? 'en' : 'ru',
    canonical: aliasCanonical,
    og: null,
    hreflang: null,
  });
}

/** Город (/bali и т.п.): title/description как в CITY_PAGES, canonical со слэшем.
 * EN-версия (/en/bali): CITY_META_EN, canonical https://mypins.site/en/<city>/. */
export function applyCityMeta(path: string): void {
  const en = isEnPath(window.location.pathname);
  const city = en ? CITY_META_EN[path] : CITY_META[path];
  if (!city) {
    applyGenericMeta();
    return;
  }
  apply({
    title: city.title,
    description: city.description,
    lang: en ? 'en' : 'ru',
    canonical: `${SITE_URL}${en ? '/en' : ''}/${path}/`,
    og: null,
    hreflang: hreflangPairsFor(`${SITE_URL}/${path}/`, `${SITE_URL}/en/${path}/`),
  });
}

/**
 * Посадочная страница «город × категория» (/bali/party/, /en/bali/party/):
 * title/description по формулам src/lib/categoryPages (те же тексты пишет
 * пре-рендер в статический HTML), canonical со слэшем, hreflang self+пара+
 * x-default, og:title/description/url. Факты ячейки (число событий, даты,
 * цены) считает вызывающая сторона по уже загруженному набору событий.
 */
export function applyCategoryMeta(
  path: CityPath,
  category: Category,
  facts: CellFacts,
  hasEn = true,
  /** 'noindex, follow' — тонкая восстановленная страница (активных + прошедших
   *  меньше MIN_CATEGORY_EVENTS): статика уже несёт этот тег, SPA обязана его
   *  сохранить, иначе гидратация снимет noindex. null — обычная страница (тег
   *  снимается). undefined — решение ещё не принято (архив грузится): оставляем
   *  статический тег как есть, чтобы noindex не мигал при гидратации. */
  robots?: string | null,
): void {
  const en = isEnPath(window.location.pathname);
  const lang = en ? 'en' : 'ru';
  const title = categoryTitle(category, path, lang);
  const description = categoryDescription(category, path, lang, facts);
  const href = categoryPageHref(path, category.id, lang);
  const url = `${SITE_URL}${href}`;
  // Страница-алиас категорийной посадочной (карта #seo-alias-map в HTML алиаса):
  // живой счётчик ячейки упал ниже MIN_CATEGORY_EVENTS, и статика отдаёт этот
  // URL как алиас с canonical на живого «соседа» (RU-версия ячейки или городская
  // страница). Гидратация не должна перетирать canonical на self — берём его из
  // карты и не выводим hreflang (аннотации вели бы на несуществующий URL).
  const aliasCanonical = categoryAliasCanonical(window.location.pathname);
  const canonical = aliasCanonical ?? url;
  apply({
    title,
    description,
    lang,
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    // Аннотации: у парной страницы — полный набор (ru + en + x-default=/en/),
    // у НЕпарной (EN-версии нет: EN-событий меньше порога, в т.ч. восстановленные
    // RU-URL из RESTORED_CELLS) — две self-аннотации на собственный canonical
    // (ru/en + x-default). Индексируемый URL без hreflang рядом с парными
    // соседями — дыра в языковой карте; статика пишет то же самое.
    // У алиаса аннотаций нет вовсе (canonical ведёт на чужую страницу).
    hreflang: aliasCanonical
      ? null
      : hasEn
        ? hreflangPairsFor(
            `${SITE_URL}${categoryPageHref(path, category.id, 'ru')}`,
            `${SITE_URL}${categoryPageHref(path, category.id, 'en')}`,
          )
        : [
            { hreflang: lang, href: canonical },
            { hreflang: 'x-default', href: canonical },
          ],
    // undefined — архив ячейки ещё грузится: оставляем тег из статики как есть
    // (иначе noindex мигал бы: сняли при монтировании, вернули после ответа).
    robots: aliasCanonical
      ? null
      : robots === undefined
        ? (document.head.querySelector<HTMLMetaElement>('meta[name="robots"]')?.content ?? null)
        : robots,
  });
}

// --- «Город × на этой неделе» (§4.1.7) — мета для SPA -------------------
const WEEK_MONTHS_RU_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];
const WEEK_MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** «16–22 ноября 2026» / «November 16–22, 2026» — зеркало статики. */
function weekRangeText(startIso: string, endIso: string, lang: 'ru' | 'en'): string {
  const [ys, ms, ds] = startIso.split('-').map(Number);
  const [ye, me, de] = endIso.split('-').map(Number);
  const ru = lang === 'ru';
  if (ys === ye && ms === me) {
    return ru
      ? `${ds}–${de} ${WEEK_MONTHS_RU_GEN[ms - 1]} ${ys}`
      : `${WEEK_MONTHS_EN[ms - 1]} ${ds}–${de}, ${ys}`;
  }
  return ru
    ? `${ds} ${WEEK_MONTHS_RU_GEN[ms - 1]} – ${de} ${WEEK_MONTHS_RU_GEN[me - 1]} ${ye}`
    : `${WEEK_MONTHS_EN[ms - 1]} ${ds} – ${WEEK_MONTHS_EN[me - 1]} ${de}, ${ye}`;
}

/**
 * Мета страницы «город × на этой неделе»: title/description из фактов окна,
 * canonical self со слэшем, hreflang как у статики (пара ru/en/x-default=/en/;
 * у RU-only — две self-аннотации). noindex снимается — страница индексируемая.
 */
export function applyWeekMeta(
  path: CityPath,
  lang: 'ru' | 'en',
  count: number,
  startIso: string,
  endIso: string,
  hasEn: boolean,
): void {
  const en = lang === 'en';
  const loc = en ? CITY_NAME_BY_PATH[path] : CITY_NAME_RU_LOCATIVE[path];
  const range = weekRangeText(startIso, endIso, lang);
  const title = en
    ? `Events in ${loc} this week: ${range} | MyPins`
    : `События ${loc} на этой неделе: ${range} | MyPins`;
  const description = en
    ? `${count} events in ${loc} from ${range}: concerts, meetups and workshops with dates, venues and prices.`
    : `${count} событий ${loc} с ${range}: концерты, встречи и мастер-классы с датами, площадками и ценами.`;
  const ruUrl = `${SITE_URL}/${path}/this-week/`;
  const enUrl = `${SITE_URL}/en/${path}/this-week/`;
  const canonical = en ? enUrl : ruUrl;
  apply({
    title,
    description,
    lang,
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hasEn
      ? hreflangPairsFor(ruUrl, enUrl)
      : [
          { hreflang: lang, href: canonical },
          { hreflang: 'x-default', href: canonical },
        ],
    robots: null,
  });
}

// --- «Город × сегодня» — мета для SPA -------------------------------------
/** «1 событие» / «2 события» / «5 событий» — зеркало todayPlural в пре-рендере */
function todayPluralRu(n: number): string {
  const abs = Math.abs(Number(n) || 0);
  const tail100 = abs % 100;
  const tail10 = abs % 10;
  if (tail100 > 10 && tail100 < 20) return 'событий';
  if (tail10 === 1) return 'событие';
  if (tail10 >= 2 && tail10 <= 4) return 'события';
  return 'событий';
}

/**
 * Мета страницы «город × сегодня» — ЗЕРКАЛО статики (todayTitle /
 * todayDescription в scripts/seo-prerender.mjs): title без суффикса, описание
 * 140–160 знаков, canonical self со слэшем. Пара hreflang — только когда обе
 * версии индексируемые (hasEn); x-default = https://mypins.site/en/.
 * Индексируемость: >= 3 событий дня → robots снимается; иначе noindex, follow —
 * ровно как в статике, иначе SPA «оживляет» пустую страницу для краулера.
 */
export function applyTodayMeta(
  path: CityPath,
  lang: 'ru' | 'en',
  count: number,
  dateIso: string,
  hasEn: boolean,
  venues: string[] = [],
): void {
  const en = lang === 'en';
  const name = en ? CITY_NAME_BY_PATH[path] : CITY_NAME_RU_LOCATIVE[path];
  const date = en ? enDate(dateIso) : ruDate(dateIso);
  const title = en
    ? `Events today in ${CITY_NAME_BY_PATH[path]} — ${date}`
    : `События сегодня: ${CITY_NAME_RU[path]} — ${date}`;
  const head = en
    ? `${count} ${count === 1 ? 'event' : 'events'} ${name} on ${date}: concerts, meetups and workshops.`
    : `${count} ${todayPluralRu(count)} ${name} ${date}: концерты, встречи и мастер-классы.`;
  const venueText = venues.length
    ? en
      ? ` Venues: ${venues.join(', ')}.`
      : ` Площадки: ${venues.join(', ')}.`
    : '';
  const tail = en ? ' Dates and prices on the MyPins map.' : ' Даты и цены — на карте MyPins.';
  let description = `${head}${venueText}${tail}`;
  if (description.length <= 140) {
    description += en ? ' The list is updated every day.' : ' Афиша обновляется каждый день.';
  }
  if (description.length > 160) description = trimText(description, 160);
  if (description.length < 140) {
    description = `${description}${en ? ' Full list on the map.' : ' Полный список — на карте.'}`.slice(0, 160);
  }
  const ruUrl = `${SITE_URL}/${path}/today/`;
  const enUrl = `${SITE_URL}/en/${path}/today/`;
  const canonical = en ? enUrl : ruUrl;
  apply({
    title,
    description,
    lang,
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hasEn
      ? hreflangPairsFor(ruUrl, enUrl)
      : [
          { hreflang: lang, href: canonical },
          { hreflang: 'x-default', href: `${SITE_URL}/en/` },
        ],
    robots: count >= 3 ? null : 'noindex, follow',
  });
}

// --- «Город × месяц» (Фаза 4, батч 2) — мета для SPA ---------------------
const MONTHS_EN_LOWER = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const RU_MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];
const RU_MONTHS_PREP = [
  'январе', 'феврале', 'марте', 'апреле', 'мае', 'июне',
  'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре',
];

/** 'november-2026' → { idx0, year } (или null, если ключ не месяц). */
function parseMonthKey(monthKey: string): { idx0: number; year: number } | null {
  const m = /^([a-z]+)-(\d{4})$/.exec(String(monthKey));
  if (!m) return null;
  const idx0 = MONTHS_EN_LOWER.indexOf(m[1]);
  return idx0 < 0 ? null : { idx0, year: Number(m[2]) };
}

/** Подпись месяца: EN «November 2026», RU «ноябрь 2026» / «в ноябре 2026». */
function monthLabelText(monthKey: string, lang: 'ru' | 'en', mode: 'plain' | 'prep' | 'cap' = 'plain'): string {
  const p = parseMonthKey(monthKey);
  if (!p) return monthKey;
  if (lang === 'en') return `${WEEK_MONTHS_EN[p.idx0]} ${p.year}`;
  if (mode === 'prep') return `${RU_MONTHS_PREP[p.idx0]} ${p.year}`;
  if (mode === 'cap') return `${RU_MONTHS_NOM[p.idx0]} ${p.year}`;
  return `${RU_MONTHS_NOM[p.idx0].toLowerCase()} ${p.year}`;
}

/** Обрезка по границе слова до max символов — как snippet() в статике. */
function trimText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim();
}

/**
 * Мета страницы «город × месяц»: title ≤65, description 145–160, canonical self,
 * hreflang как у статики (пара либо две self-аннотации у RU-only).
 */
export function applyMonthMeta(
  path: CityPath,
  lang: 'ru' | 'en',
  count: number,
  monthKey: string,
  hasEn: boolean,
  /** Месяц уже прошёл: страница-алиас, canonical на хаб, без hreflang. */
  past = false,
): void {
  const en = lang === 'en';
  const loc = en ? CITY_NAME_BY_PATH[path] : CITY_NAME_RU_LOCATIVE[path];
  const label = monthLabelText(monthKey, lang);
  const labelPrep = monthLabelText(monthKey, lang, 'prep');
  const title = trimText(
    en
      ? `Events in ${loc} in ${label}: what's on | MyPins`
      : `События ${loc} в ${labelPrep}: афиша и куда сходить | MyPins`,
    65,
  );
  const base = en
    ? `${count} events in ${loc} in ${label}: concerts, meetups and workshops. `
    : `${count} событий ${loc} в ${labelPrep}: концерты, встречи и мастер-классы. `;
  const tail = en
    ? 'Dates, venues and prices are on the MyPins map.'
    : 'Даты, места и цены — на карте MyPins.';
  let description = `${base}${tail}`;
  if (description.length < 145) {
    description = en
      ? `${base}Concerts, meetups, workshops and parties with dates and venues. ${tail}`
      : `${base}Концерты, встречи, мастер-классы и вечеринки с датами и площадками. ${tail}`;
  }
  description = trimText(description, 160);
  const ruUrl = `${SITE_URL}/${path}/${monthKey}/`;
  const enUrl = `${SITE_URL}/en/${path}/${monthKey}/`;
  const hubUrl = `${SITE_URL}${en ? '/en' : ''}/${path}/`;
  const canonical = past ? hubUrl : en ? enUrl : ruUrl;
  apply({
    title: past
      ? en
        ? trimText(`Events in ${loc} in ${label}: past month | MyPins`, 65)
        : trimText(`События ${loc} в ${labelPrep}: архив месяца | MyPins`, 65)
      : title,
    description: past
      ? trimText(
          count > 0
            ? en
              ? `${count} events took place in ${loc} in ${label}. Archive of the listing with dates and venues.`
              : `Прошло ${count} событий ${loc} в ${labelPrep}. Архив афиши: что было — даты и площадки.`
            : en
              ? `Past month in ${loc}: archive of the ${label} listing with dates and venues.`
              : `Завершившийся месяц ${loc} в ${labelPrep}: архив афиши с датами и площадками.`,
          160,
        )
      : description,
    lang,
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: past
      ? null
      : hasEn
        ? hreflangPairsFor(ruUrl, enUrl)
        : [
            { hreflang: lang, href: canonical },
            { hreflang: 'x-default', href: canonical },
          ],
    robots: null,
  });
}

/**
 * Хосты картинок, ссылки которых ВСЕГДА мёртвые в мете: Telegram CDN
 * (cdn4/cdn5.telesco.pe и др.) — ссылки подписанные и истекают (отдают 404
 * text/html), ubudcenter.com — анти-бот заглушка (202 text/html).
 * Синхронно со статикой: scripts/seo-prerender.mjs, isDeadImageHost /
 * DEAD_IMAGE_HOSTS — список менять в ОБОИХ файлах.
 */
/** Список мёртвых хостов (см. комментарий выше): держать синхронно со статикой */
const DEAD_IMAGE_HOSTS = ['telesco.pe', 'ubudcenter.com'];

/** Хост URL входит в DEAD_IMAGE_HOSTS (равен или поддомен через точку) */
function isDeadImageHost(url: string): boolean {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return DEAD_IMAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

// --- Карта алиасов исторических URL (страницы-алиасы клонов) ---
// Клоны, снятые дедупликацией, своих страниц не имеют, но их прежние URL
// остались в индексе Google. Пре-рендер пишет по такому URL страницу-алиас с
// метой ГЛАВНОЙ копии и встраивает в её <head> карту соответствия:
//   <script type="application/json" id="seo-alias-map">
//     {"cloneId":"<id клона>","keptId":"<id главной копии>","ru":"<URL RU>","en":"<URL EN|null>"}
// SPA при гидратации ставит canonical/og:url/hreflang главной копии — иначе
// canonical получал адрес с id КЛОНА и свежим слагом (такого URL на сайте нет,
// GET = 404), и консолидация, ради которой писались алиасы, терялась.
// Карту читаем ОДИН раз при старте (noteSeoAliasMap, src/main.tsx) — до
// удаления статических SEO-блоков.
interface SeoAliasMap {
  /** id события-клона и главной копии (алиасы исторических URL событий) */
  cloneId: string;
  keptId: string;
  /** Адреса RU/EN главной копии события (алиас события) */
  ru: string | null;
  en: string | null;
  /** Алиас категорийной посадочной: относительный путь алиаса («/en/bali/cinema/») */
  aliasFrom?: string;
  /** Алиас категорийной посадочной: canonical живого «соседа» (абсолютный URL) */
  aliasTo?: string;
}

let seoAliasMap: SeoAliasMap | null = null;

/** Прочитать #seo-alias-map из HTML алиаса. Вызывается из main.tsx до
 *  удаления статических блоков. На обычных страницах карты нет — no-op.
 *  Значения принимаем только как абсолютные URL нашего сайта (canonical) и
 *  относительные пути (адрес самого алиаса). */
export function noteSeoAliasMap(): void {
  const el = document.getElementById('seo-alias-map');
  if (!el) return;
  const own = (v: unknown): v is string => typeof v === 'string' && v.startsWith(`${SITE_URL}/`);
  const ownPath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');
  try {
    const raw = JSON.parse(el.textContent ?? '') as Partial<SeoAliasMap>;
    // Алиас события: нужны оба id и хотя бы один живой адрес главной копии.
    const eventOk =
      typeof raw.cloneId === 'string' &&
      typeof raw.keptId === 'string' &&
      (own(raw.ru) || own(raw.en));
    // Алиас категорийной посадочной («город × категория»): относительный путь
    // страницы-алиаса + абсолютный canonical живого «соседа» (RU-версия ячейки
    // или городская страница).
    const categoryOk = ownPath(raw.aliasFrom) && own(raw.aliasTo);
    if (!eventOk && !categoryOk) return;
    seoAliasMap = {
      cloneId: typeof raw.cloneId === 'string' ? raw.cloneId : '',
      keptId: typeof raw.keptId === 'string' ? raw.keptId : '',
      ru: own(raw.ru) ? raw.ru : null,
      en: own(raw.en) ? raw.en : null,
      aliasFrom: categoryOk ? raw.aliasFrom : undefined,
      aliasTo: categoryOk ? raw.aliasTo : undefined,
    };
  } catch {
    /* битая карта — работаем как на обычной странице */
  }
}

/** Путь без завершающего слэша — сравнение «та же ли это страница» устойчиво
 *  к /x и /x/ (как normalizedPath в lib/mobileIntro) */
function normalizeAliasPath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/** Canonical живого «соседа» для страницы-алиаса категорийной посадочной:
 *  живой счётчик ячейки упал ниже MIN_CATEGORY_EVENTS, и URL из выдачи Google
 *  статика отдаёт как алиас с canonical на RU-версию ячейки либо городскую
 *  страницу. Текущий путь совпал с путём алиаса из карты → возвращаем canonical;
 *  null — страница не алиас (обычная категорийная или другой маршрут). */
export function categoryAliasCanonical(pathname: string): string | null {
  const from = seoAliasMap?.aliasFrom;
  const to = seoAliasMap?.aliasTo;
  if (!from || !to) return null;
  return normalizeAliasPath(pathname) === normalizeAliasPath(from) ? to : null;
}

/** Адреса главной копии для события, если текущая страница — алиас её клона */
function aliasUrlsFor(ev: EventItem): { ru: string; en: string | null } | null {
  if (!seoAliasMap?.ru) return null;
  if (String(ev.id).toLowerCase() !== seoAliasMap.cloneId.toLowerCase()) return null;
  return { ru: seoAliasMap.ru, en: seoAliasMap.en };
}

// --- Фактовое описание события (meta description + видимый абзац) ---
// ЗЕРКАЛО scripts/seo-prerender.mjs: FACTS_TEXT / eventFactsText /
// eventDescriptionRu|En. Одна и та же строка идёт в meta description,
// og:description и в видимый абзац карточки (EventCard, p.event-facts).
// При правке текстов или формул менять ОБА файла: расхождение ломает
// приёмку «description в статике == description в SPA».
const FACTS_MIN_TEXT = 40;
const FACTS_MIN_LEN = 120;
const FACTS_MAX_LEN = 160;
// Итоговое описание короче — тоже повод взять фактовое: 67–69 знаков в выдаче
// выглядят обрезком (правило приёмки: ни одной страницы события с description
// < 70 знаков). У этих событий свой текст есть, но он в одну строку.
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
} as const;

/** Детерминированный выбор варианта закрывающей фразы по id события (тот же
 * хеш в seo-prerender.mjs — шаблон не должен совпадать у всех страниц) */
function factsVariant(id: string | null | undefined, count: number): number {
  const s = String(id ?? '');
  let h = 7;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 100003;
  return count > 0 ? h % count : 0;
}

/** Дата+время для фактового описания — зеркало localizedDateTime пре-рендера */
function factsDateTime(iso: string, time: string, lang: 'ru' | 'en'): string {
  if (!iso) return '';
  const date = lang === 'en' ? enDate(iso) : ruDate(iso);
  if (!time) return date;
  if (lang !== 'en') {
    const rh = /^(\d{1,2}):(\d{2})/.exec(time);
    return `${date}, ${rh ? `${rh[1]}:${rh[2]}` : time}`;
  }
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!m) return `${date}, ${time}`;
  let h = Number(m[1]);
  const min = m[2];
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${date}, ${h}:${min} ${ap}`;
}

/** Вычистить HTML/переносы и схлопнуть пробелы (как cleanText пре-рендера) */
function factsClean(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Склейка фактовых частей: точка-разделитель ставится, только если предыдущая
 *  часть не кончается знаком конца предложения (иначе «…цивилизаций?. ») */
function factsJoin(parts: string[]): string {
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

/** Самый маленький бюджет шапки: ниже него название всё равно режем, иначе
 *  дата/место/цена не попадут в описание (название занимало все 160 знаков). */
const FACTS_MIN_HEADER = 40;
/** Сколько максимум отдаём шапке (категория + город + название): остальное —
 *  фактам. Длинные названия режутся до этого бюджета, дата/место/цена целы. */
const FACTS_NAME_MAX = 90;
/** Страна-хвост площадки: EN-адрес приходит как «Limassol, Cyprus», а город в
 *  шапке — «Limassol»; без снятия хвоста город дублировался в «Venue». */
const FACTS_COUNTRY_TAIL =
  /\s*[,\s]\s*(кипр|кипра|кипре|cyprus|греция|greece|турция|turkey|вьетнам|vietnam|таиланд|thailand|индонезия|indonesia|россия|russia)\s*$/i;

/** Ключ площадки для сравнения «адрес == город»: снимаем страну-хвост
 *  («, Кипр» / «, Cyprus»), предлог и хвостовую пунктуацию. */
function factsPlaceKey(s: string | null | undefined): string {
  return String(s ?? '')
    .toLowerCase()
    .trim()
    .replace(FACTS_COUNTRY_TAIL, '')
    .replace(/^(в|на|in|the)\s+/i, '')
    .replace(/[\s,.;:!?—–-]+$/g, '')
    .trim();
}

/**
 * Фактовое описание события: собирается ТОЛЬКО из фактов записи (название,
 * категория, город, дата/время, площадка, цена) + закрывающая фраза сайта.
 * Ничего не выдумываем и ничего не переводим машинно. Длина 120–160 знаков.
 * category — локализованное имя категории (categories.name_ru/name_en);
 * не передано — часть «категория» опускается.
 */
export function eventFactsText(
  ev: EventItem,
  lang: 'ru' | 'en',
  category = '',
): string {
  const en = lang === 'en';
  const t = en ? FACTS_TEXT.en : FACTS_TEXT.ru;
  const name = factsClean(en ? ev.title_en || ev.title || '' : ev.title_ru || ev.title || ev.title_en || '');
  const cat = factsClean(category);
  const cityRaw = factsClean(ev.city);
  const cityPart = en ? placeCityLabel(ev.city, 'en') : cityLocativeRu(ev.city);
  const parts: string[] = [];

  // 2. дата и время (ближайшее вхождение — как в title/JSON-LD страницы)
  const sd = nextOccurrenceDate(ev, todayIso());
  const time = typeof ev.start_time === 'string' ? ev.start_time.trim() : '';
  const dateText = factsDateTime(sd, time, lang);
  // 3. площадка: адрес; пусто — город; совпадает с городом — не дублируем
  const address = typeof ev.address === 'string' ? ev.address.trim() : '';
  const place = factsClean(
    en
      ? address
        ? placeLabel(address, ev.city, 'en')
        : placeCityLabel(ev.city, 'en')
      : address || cityRaw,
  );
  // Адрес, который и есть город, не дублируем. RU сравнивал адрес с сырым
  // ev.city (совпадает), а EN получает «Limassol, Cyprus» против «Limassol» —
  // сравнение не ловилось, и город повторялся в «Venue». Сравниваем ключи без
  // страны-хвоста; RU-ветка — прежняя, без изменений.
  const placeIsCity = en
    ? !place || factsPlaceKey(place) === factsPlaceKey(cityPart)
    : place.toLowerCase() === cityRaw.toLowerCase();
  // 4. цена — та же семантика, что в статическом блоке
  const price = ev.price != null ? Number(ev.price) : null;
  // Валюта неизвестна — код не выдумываем (200000 VND печаталось как «200000 USD»)
  const currency = ev.currency ? String(ev.currency).toUpperCase() : '';
  let priceVal = '';
  if (price != null && price > 0) priceVal = `${price} ${currency}`.trim();
  else if (ev.donation) priceVal = t.donation;
  else if (price === 0) priceVal = t.free;
  // Хвост описания: дата, место, цена. Дата и цена не режутся никогда —
  // бюджет шапки считается от них.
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
  // («Би-2 в Лимасоле» / «BI-2 in Limassol»), город в шапке не повторяем.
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
  // «…211 Т.П. ЭЛ.ДИ.К., суббота…» — страницы без даты и места). Режем только
  // название, до FACTS_NAME_MAX знаков; префикс «категория в городе:»
  // сохраняется. Закрывающая фраза при длинном названии не добавляется.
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
  // «See it on the MyPins…» в выдаче выглядит хуже короткой фразы.
  const closeFor = (room: number): string => {
    const fits = t.close.filter((c) => room >= c.length + 1);
    return fits.length ? fits[factsVariant(ev.id, fits.length)] : '';
  };
  // Кандидаты по убыванию качества: с закрывающей фразой, с добором, без них
  const variants: string[] = [];
  const firstClose = closeFor(FACTS_MAX_LEN - base.length);
  if (firstClose) variants.push(`${base} ${firstClose}`);
  for (const p of [t.padShort, t.padLong]) {
    const head = `${base} ${p}`;
    const c = closeFor(FACTS_MAX_LEN - head.length);
    if (c) variants.push(`${head} ${c}`);
    variants.push(head);
  }
  variants.push(base);
  let text = variants.find((v) => v.length >= FACTS_MIN_LEN && v.length <= FACTS_MAX_LEN) ?? '';
  if (!text) {
    const fitting = variants.filter((v) => v.length <= FACTS_MAX_LEN);
    text = fitting.length ? fitting.reduce((a, b) => (b.length > a.length ? b : a)) : base;
  }
  return text.length > FACTS_MAX_LEN ? snippet(text, FACTS_MAX_LEN - 1) : text;
}

/**
 * Прежняя (не фактовая) формула описания события «префикс. текст» — зеркало
 * eventDescriptionRu/En из seo-prerender.mjs. Нужна только для проверки длины:
 * короткое итоговое описание тоже заменяется фактовым.
 */
function factsPlainDescription(ev: EventItem, lang: 'ru' | 'en'): string {
  const en = lang === 'en';
  const text = en
    ? ev.description_en || ev.description || ev.description_ru || ''
    : ev.description_ru ||
      (ev.source_lang === 'ru' ? ev.description : ev.description_en) ||
      ev.description ||
      '';
  const date = en ? enDate(ev.start_date) : ruDate(ev.start_date);
  const prefix = en
    ? [...placeCityPrefix(ev.city), date].filter(Boolean).join(', ')
    : [factsClean(ev.city), date].filter(Boolean).join(', ');
  return snippet(prefix ? `${prefix}. ${text}` : text, FACTS_MAX_LEN);
}

/**
 * Фактовое описание для страницы события или '' — если у события есть свой
 * текст (после trim 40 знаков и больше) И обычное описание не короче 70
 * знаков. Правило одно для meta description и для видимого абзаца SPA;
 * в пре-рендере — eventDescriptionRu|En.
 */
export function eventFactsFallback(
  ev: EventItem,
  lang: 'ru' | 'en',
  category = '',
): string {
  const text =
    lang === 'en'
      ? ev.description_en || ev.description || ev.description_ru || ''
      : ev.description_ru ||
        (ev.source_lang === 'ru' ? ev.description : ev.description_en) ||
        ev.description ||
        '';
  if (factsClean(text).length >= FACTS_MIN_TEXT) {
    const plain = factsPlainDescription(ev, lang);
    if (plain.length >= FACTS_MIN_DESC) return '';
  }
  return eventFactsText(ev, lang, category);
}

/**
 * Событие (карточка открыта / /event/<id>/<slug>): title/description как в
 * пре-рендере (seo-prerender.mjs), canonical и og со слэшем; og:image — первое
 * фото (абсолютный URL) или логотип сайта. Данные только из объекта события —
 * никаких новых запросов. EN-версия (/en/event/... с переводом события):
 * имя/текст = title_en/description_en, canonical на /en/...; событие без
 * EN-перевода, открытое по /en/event/... — мета RU-версии с canonical на RU
 * URL (как ТЗ 2.4: показать как есть, canonical на RU URL).
 * Страница-алиас (карта #seo-alias-map): canonical/og:url/hreflang берём у
 * ГЛАВНОЙ копии, а не у открытого события-клона. */
export function applyEventMeta(ev: EventItem, categories?: Category[]): void {
  const p = window.location.pathname;
  // EN-версия реально существует, только когда открыт /en/event/... У
  // события с переводом. Карточка поверх городской EN-карты URL не меняет —
  // canonical остаётся на RU-версии события (живой URL).
  const en = p.startsWith('/en/event/');
  const hasEn = eventHasEn(ev);
  const useEn = en && hasEn;
  // Страница-алиас исторического URL (карта #seo-alias-map в HTML алиаса):
  // canonical/og:url/hreflang берём у ГЛАВНОЙ копии — у события-клона своей
  // страницы нет (адрес с его id и свежим слагом отдаёт 404).
  const alias = aliasUrlsFor(ev);
  const city = typeof ev.city === 'string' ? ev.city.trim() : '';
  // RU-заголовок: перевод, иначе оригинал (если он русский), иначе EN-перевод —
  // как localizedText. Без этого у греческих афиш Кипра в мете стоял греческий.
  const titleName = useEn
    ? ev.title_en || ev.title
    : ev.title_ru || (ev.source_lang === 'en' ? ev.title : ev.title_en) || ev.title;
  // Город в мете — на языке страницы: EN-версия локализует той же логикой,
  // что крошка пре-рендера (placeCityLabel: кипрский город, Нячанг→Nha Trang,
  // Дананг→Da Nang, Бали/районы→Bali); нераспознанный город — суффикс опущен.
  // RU — как раньше.
  const enCity = useEn ? placeCityLabel(ev.city, 'en') : '';
  // Дата в title/og:title. У АКТИВНОЙ карточки — ближайшее вхождение (та же
  // логика, что в JSON-LD статики: nextOccurrenceDate). У АРХИВНОЙ
  // (status === 'archived') — СОБСТВЕННАЯ дата карточки: у дневной/недельной
  // серии nextOccurrenceDate = max(start_date, сегодня), из-за чего десятки
  // архивных страниц серии получали одинаковый title (день сборки) — 28 страниц
  // «Tiên Sa Show», 38 групп дублей. Шаблон синхронен с seo-prerender.mjs
  // (eventTitle, archiveDateIso): обрезается только название.
  const occIso =
    ev.status === 'archived' && ev.start_date
      ? ev.start_date
      : nextOccurrenceDate(ev, todayIso());
  const occDate = useEn ? enDate(occIso) : ruDate(occIso);
  const occDateShort = useEn ? enDateShort(occIso) : ruDateShort(occIso);
  const baseTitle = eventTitle(
    titleName,
    occDate,
    useEn ? enCity : city,
    useEn ? 'en' : 'ru',
    // Короткая подпись города для шага 3 каскада (titleCore.eventTitleCore):
    // RU — «Никосия» вместо «Никосия, Кипр», EN — уже короткое имя.
    useEn ? enCity : cityCrumbLabel(ev.city, 'ru') || city,
    // Короткая дата — только для title: дата сжимается раньше города.
    occDateShort,
  );
  // Страница, у которой сборка пересобрала title из-за коллизии (время/площадка):
  // берём ровно её текст, иначе React перетёр бы статику базовым заголовком.
  const titleOverride = readTitleOverride();
  const title =
    titleOverride &&
    titleOverride.lang === (useEn ? 'en' : 'ru') &&
    titleOverride.id.toLowerCase() === String(ev.id).toLowerCase()
      ? titleOverride.title
      : baseTitle;
  // Текст, который видит посетитель этой версии (как localizedText):
  // греческий оригинал не показываем, если есть хоть один перевод.
  const text = useEn
    ? ev.description_en || (ev.source_lang === 'en' ? ev.description : ev.description_ru) || ev.description
    : ev.description_ru || (ev.source_lang === 'ru' ? ev.description : ev.description_en) || ev.description || '';
  const date = useEn ? enDate(ev.start_date) : ruDate(ev.start_date);
  const prefix = useEn
    ? [...placeCityPrefix(ev.city), date].filter(Boolean).join(', ')
    : [city, date].filter(Boolean).join(', ');
  const description = snippet(prefix ? `${prefix}. ${text}` : text, 160);
  // У события нет своего текста (после trim < 40 знаков) — description
  // собирается из фактов записи: ровно та же строка, что видимый абзац
  // карточки (EventCard) и абзац статической страницы (seo-prerender.mjs).
  const catFacts = categories?.find((c) => c.id === ev.category_id);
  const facts = eventFactsFallback(
    ev,
    useEn ? 'en' : 'ru',
    (useEn ? catFacts?.name_en : catFacts?.name_ru) ?? '',
  );
  const eventDescription = facts ? snippet(facts, FACTS_MAX_LEN) : description;
  const canonical = alias ? (useEn && alias.en ? alias.en : alias.ru) : eventUrl(ev, useEn);
  const photo = ev.photos?.[0];
  // photoUrl: внешние URL как есть, свои фото — локальная статика (если есть копия)
  const absolute = photo ? photoUrl(photo) : '';
  // og:image события — только живой URL: пустое фото или ссылка мёртвого хоста
  // (DEAD_IMAGE_HOSTS — telesco.pe, ubudcenter.com) → логотип сайта. Остальные
  // фото — как есть (без сетевых проб в браузере); синхронно с пре-рендером
  // (resolveEventImages: он ДОПОЛНИТЕЛЬНО пробит остальные фото при сборке).
  const image =
    !absolute || isDeadImageHost(absolute) ? `${SITE_URL}/logo.png` : absolute;
  // Архивная страница вне окна индексируемости (и «снято с афиши» — архивная
  // запись с будущей датой) — noindex,follow. Правило одно со статикой
  // (archiveIndexable в seo-prerender.mjs): окно ARCHIVE_INDEX_WINDOW_DAYS.
  const lastDay = ev.end_date || ev.start_date;
  const robots =
    ev.status === 'archived' && !isArchiveIndexable(lastDay) ? 'noindex, follow' : null;
  apply({
    title,
    description: eventDescription,
    lang: useEn ? 'en' : 'ru',
    canonical,
    robots,
    og: {
      'og:title': title,
      'og:description': eventDescription,
      'og:url': canonical,
      'og:image': image,
    },
    // hreflang: пара — только если у события есть обе версии (после Фазы 2);
    // на алиасе — пара главной копии (обе аннотации ведут на её страницы).
    // Событие БЕЗ перевода — не null: две self-аннотации на canonical (язык
    // URL + x-default), как в статике и sitemap.xml; иначе гидратация снимала
    // бы статические теги и head расходился бы с картой.
    hreflang: alias
      ? alias.en
        ? hreflangPairsFor(alias.ru, alias.en)
        : hreflangSelf(canonical)
      : hasEn
        ? hreflangPairsFor(eventUrl(ev, false), eventUrl(ev, true))
        : hreflangSelf(canonical),
  });
}

/**
 * Организатор (/org/<id> и /en/org/<id>): title/description/OG как в
 * пре-рендере (seo-prerender.mjs, блок /org/<id>), canonical со слэшем,
 * hreflang-пара RU↔EN. og:image — аватарка (абсолютный URL через photoUrl)
 * или логотип сайта. Контакты (телефон/email/telegram и пр.) в мету и og НЕ
 * попадают никогда — даже при contacts_public=true (их показывает только
 * живая страница).
 */
/**
 * Meta description организатора — ЗЕРКАЛО orgSeoDescription из
 * scripts/seo-prerender.mjs (держать синхронно): bio ≥70 знаков — как раньше,
 * иначе шаблон + добивка до 110 и потолок 160 знаков.
 */
const ORG_DESC_MIN = 110;
const ORG_DESC_MAX = 160;
const ORG_DESC_TAIL = {
  ru: ' Все события организатора — на интерактивной карте MyPins.',
  en: ' All organizer events are on the MyPins interactive map.',
};

/** Признак кириллицы: в meta EN-страницы её быть не должно */
const ORG_CYRILLIC_RE = /[\u0400-\u04FF]/;

/** Кириллица → латиница для EN-меты организатора (display_name в профиле
 *  русский, а имя в мете EN-страницы обязано быть латиницей). */
const ORG_TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g',
};

function latinizeOrgName(text: string): string {
  let out = '';
  for (const ch of text) {
    const lower = ch.toLowerCase();
    const tr = ORG_TRANSLIT[lower];
    if (tr === undefined) {
      out += ch;
      continue;
    }
    out += ch !== lower && tr ? tr[0].toUpperCase() + tr.slice(1) : tr;
  }
  return out.trim();
}

function orgSeoDescription(name: string, bio: string, lang: 'ru' | 'en'): string {
  const en = lang === 'en';
  let cleanName = name.trim() || (en ? 'Organizer' : 'Организатор');
  // EN-мета: кириллицы быть не должно — русское имя транслитерируем
  if (en && ORG_CYRILLIC_RE.test(cleanName)) {
    cleanName = latinizeOrgName(cleanName);
    if (!cleanName || ORG_CYRILLIC_RE.test(cleanName)) cleanName = 'Organizer';
  }
  let cleanBio = bio.trim();
  // EN: bio берём только если он латиницей; русский bio пропускаем целиком
  if (en && ORG_CYRILLIC_RE.test(cleanBio)) cleanBio = '';
  if (cleanBio.length >= 70) {
    // Точка перед добивкой обязательна: иначе хвост приклеивается к последнему
    // слову bio («…все материалы включены Все события организатора…»).
    const body = /[.!?…]$/.test(cleanBio) ? cleanBio : `${cleanBio}.`;
    let t = snippet(body, 155);
    if (t.length < ORG_DESC_MIN) t += ORG_DESC_TAIL[en ? 'en' : 'ru'];
    return t.length > ORG_DESC_MAX ? t.slice(0, ORG_DESC_MAX) : t;
  }
  const bioPart = cleanBio ? ` ${/[.!?…]$/.test(cleanBio) ? cleanBio : `${cleanBio}.`}` : '';
  let text = en
    ? `${cleanName} — event organizer on MyPins.${bioPart} Event listings on the map: dates, venues and prices.`
    : `${cleanName} — организатор событий на MyPins.${bioPart} Афиша событий на карте: даты, места и цены.`;
  if (text.length < ORG_DESC_MIN) text += ORG_DESC_TAIL[en ? 'en' : 'ru'];
  if (text.length > ORG_DESC_MAX) {
    // snippet() может вернуть max+1 из-за «…» — держим жёсткий потолок 160
    const cut = snippet(text, ORG_DESC_MAX - 1);
    text = cut.length > ORG_DESC_MAX ? cut.slice(0, ORG_DESC_MAX) : cut;
  }
  return text;
}

export function applyOrgMeta(profile: OrgProfile): void {
  const name = (profile.display_name ?? '').trim();
  // Профиль-пустышка без названия: как 404 — базовые title/description без
  // canonical/og (статической страницы у такого org нет, индексировать нечего).
  if (!name) {
    applyGenericMeta();
    return;
  }
  // Язык страницы — из URL (как у остальных публичных страниц): /en/org/<id> —
  // EN-мета. Версии парные: обе пишет пре-рендер.
  const en = isEnPath(window.location.pathname);
  const bio = (profile.bio ?? '').trim();
  // EN-заголовок: кириллицы быть не должно — русское имя транслитерируем
  let seoName = name;
  if (en && ORG_CYRILLIC_RE.test(seoName)) {
    seoName = latinizeOrgName(seoName);
    if (!seoName) seoName = 'Organizer';
  }
  const title = en
    ? `${snippet(seoName, 40)}: events and listings | MyPins`
    : `${snippet(name, 40)}: события и афиша | MyPins`;
  const description = orgSeoDescription(name, bio, en ? 'en' : 'ru');
  const ruUrl = `${SITE_URL}/org/${encodeURIComponent(profile.id)}/`;
  const enUrl = `${SITE_URL}/en/org/${encodeURIComponent(profile.id)}/`;
  const canonical = en ? enUrl : ruUrl;
  const avatar = (profile.avatar_url ?? '').trim();
  const image = avatar ? photoUrl(avatar) : `${SITE_URL}/logo.png`;
  apply({
    title,
    description,
    lang: en ? 'en' : 'ru',
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': image,
    },
    // RU- и EN-версия страницы организатора парные (обе пишет пре-рендер)
    hreflang: hreflangPairsFor(ruUrl, enUrl),
  });
}

// --- Блог: /blog и /blog/<slug> ---
// Title/description — как в пре-рендере (scripts/seo-prerender.mjs, блок
// «Блог» ниже main()): держать синхронно при правке текстов.

const BLOG_META = {
  title: 'Блог MyPins: гиды по событиям и афиша | MyPins',
  description:
    'Гиды по событийной жизни Бали, Нячанга, Дананга и Кипра: куда сходить, что посмотреть, сколько стоят события. Подборки от команды MyPins.',
};

// EN-версия /en/blog/ — синхронно с пре-рендером (main()).
const BLOG_META_EN = {
  title: 'MyPins Blog: Bali, Vietnam and Cyprus event guides | MyPins',
  description:
    'Guides to the event scenes of Nha Trang, Bali, Da Nang and Cyprus: where to go, what to see and how much events cost. Round-ups by the MyPins team.',
};

/** /blog: список статей. canonical со слэшем, og — логотип сайта.
 * EN-версия (/en/blog): EN-title/description, canonical /en/blog/. */
export function applyBlogMeta(): void {
  const en = isEnPath(window.location.pathname);
  const meta = en ? BLOG_META_EN : BLOG_META;
  const canonical = `${SITE_URL}${en ? '/en' : ''}/blog/`;
  apply({
    title: meta.title,
    description: meta.description,
    lang: en ? 'en' : 'ru',
    canonical,
    og: {
      'og:title': meta.title,
      'og:description': meta.description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hreflangPairsFor(`${SITE_URL}/blog/`, `${SITE_URL}/en/blog/`),
  });
}

/** /blog/<slug>: мета статьи из articles.json (как статический пре-рендер).
 * EN-версия (/en/blog/<slug>): *_en поля, canonical /en/blog/<slug>/. */
export function applyArticleMeta(article: Article): void {
  const en = isEnPath(window.location.pathname);
  const title = en ? article.title_en || article.title : article.title;
  const description = en ? article.description_en || article.description : article.description;
  const canonical = `${SITE_URL}${en ? '/en' : ''}/blog/${article.slug}/`;
  apply({
    title,
    description,
    lang: en ? 'en' : 'ru',
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hreflangPairsFor(
      `${SITE_URL}/blog/${article.slug}/`,
      `${SITE_URL}/en/blog/${article.slug}/`,
    ),
  });
}

/**
 * Страница «Для организаторов» (/for-organizers): title/description из
 * forOrganizers.json (единый источник — как статьи из articles.json),
 * canonical и og со слэшем, og:image — логотип сайта. EN (/en/for-organizers):
 * *_en поля контента, canonical /en/for-organizers/.
 */
export function applyForOrganizersMeta(content: ForOrganizersContent): void {
  const en = isEnPath(window.location.pathname);
  const title = en ? content.title_en || content.title : content.title;
  const description = en
    ? content.description_en || content.description
    : content.description;
  const canonical = `${SITE_URL}${en ? '/en' : ''}/for-organizers/`;
  apply({
    title,
    description,
    lang: en ? 'en' : 'ru',
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hreflangPairsFor(
      `${SITE_URL}/for-organizers/`,
      `${SITE_URL}/en/for-organizers/`,
    ),
  });
}

/**
 * Страница «О проекте» (/about): title/description из about.json (единый
 * источник — как статьи из articles.json), canonical и og со слэшем,
 * og:image — логотип сайта. EN (/en/about): *_en поля, canonical /en/about/.
 */
export function applyAboutMeta(content: AboutContent): void {
  const en = isEnPath(window.location.pathname);
  const title = en ? content.title_en || content.title : content.title;
  const description = en
    ? content.description_en || content.description
    : content.description;
  const canonical = `${SITE_URL}${en ? '/en' : ''}/about/`;
  apply({
    title,
    description,
    lang: en ? 'en' : 'ru',
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: hreflangPairsFor(`${SITE_URL}/about/`, `${SITE_URL}/en/about/`),
  });
}

// --- «Город × категория × месяц» (батч 1) — мета для SPA ------------------
/**
 * Мета страницы «город × категория × месяц» — ЗЕРКАЛО статики
 * (catMonthTitle/catMonthDescription в scripts/seo-prerender.mjs): сам title и
 * description приходят готовыми из categoryPages (одинаковые со статикой),
 * здесь — canonical self, hreflang (3 аннотации у пары, 2 у RU-only),
 * og:title == title и снятие noindex.
 */
export function applyCategoryMonthMeta(
  path: CityPath,
  categoryId: string,
  monthKey: string,
  lang: 'ru' | 'en',
  title: string,
  description: string,
  paired: boolean,
): void {
  const en = lang === 'en';
  const ruUrl = `${SITE_URL}/${path}/${categoryId}/${monthKey}/`;
  const enUrl = `${SITE_URL}/en/${path}/${categoryId}/${monthKey}/`;
  const canonical = en ? enUrl : ruUrl;
  apply({
    title,
    description,
    lang,
    canonical,
    og: {
      'og:title': title,
      'og:description': description,
      'og:url': canonical,
      'og:image': `${SITE_URL}/logo.png`,
    },
    hreflang: paired
      ? hreflangPairsFor(ruUrl, enUrl)
      : [
          { hreflang: 'ru', href: ruUrl },
          { hreflang: 'x-default', href: ruUrl },
        ],
    robots: null,
  });
}
