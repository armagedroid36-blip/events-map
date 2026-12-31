// Посадочные страницы «город × категория» (/<city>/<category>/, Фаза 4):
// гейт качества, тексты и мета — ЕДИНЫЙ источник для SPA (Home, EventCard,
// lib/seo). Живое зеркало — scripts/seo-prerender.mjs (обычный JS, импорт TS
// невозможен): MIN_CATEGORY_EVENTS, categoryCells/categoryPageExists/
// categoryPageHref/cellFacts/categoryH1/categoryTitle/categoryDescription/
// categoryIntro/categoryFaq — при правках менять ОБА места, тексты и формулы
// держать посимвольно одинаковыми (проверка — scripts/check-category-pages.py
// скилла: проверяет все критерии приёмки по dist, в т.ч. паритет текстов).
//
// Гейт: страница пары (город, категория) существует, только если в этом городе
// >= MIN_CATEGORY_EVENTS АКТИВНЫХ событий этой категории (набор активных =
// list_active_events, он же грузится в SPA) — иначе 404 и вне sitemap.
// ИСКЛЮЧЕНИЕ — RESTORED_CELLS (13 пар из списка 404 Google Search Console,
// 21.09.2026): их страницы отдаются ВСЕГДА (200) и есть в sitemap, даже когда
// активных событий меньше порога; наполнение добирается прошедшими событиями
// (блок «Прошедшие события этой категории в <городе>»).
//
// Уникальность (гайдлайны programmatic, >=40% уникального текста на страницу):
// вступление и FAQ строятся на ФАКТАХ ЯЧЕЙКИ — названия ближайших событий, их
// даты, число событий, площадки из адресов, цены. Плюс каждая шаблонная фраза
// (городская справка, даты, цены, подводка списка, концовки FAQ) имеет 3
// варианта, выбираемых детерминированно по ключу ячейки (cellVariant) — общий
// текст у страниц одного города сведён к минимуму (difflib < 60%, проверено на
// реальном наборе; порядок вариантов должен совпадать со статикой).
import type { Category, EventItem } from './types';
import { cityPath, cityParentCrumb, CYRILLIC_RE } from './address';
import type { CityPath } from './address';

/** Порог качества: страница ячейки существует, только если в городе
 *  >= 3 АКТИВНЫХ события этой категории (набор list_active_events). Ячейки с
 *  1–2 событиями — тонкие страницы: их нет физически, они вне sitemap, а SPA
 *  отдаёт существующую 404-заглушку (снижение порога до 1 дало 26 таких
 *  страниц в индексе — «Crawled — currently not indexed»). */
export const MIN_CATEGORY_EVENTS = 3;

/** RU/EN названия городов по пути (как в JSON-LD и городских страницах) */
const CITY_NAME_RU: Record<CityPath, string> = {
  bali: 'Бали',
  'da-nang': 'Дананг',
  'nha-trang': 'Нячанг',
  cyprus: 'Кипр',
  nicosia: 'Никосия',
  limassol: 'Лимасол',
  larnaca: 'Ларнака',
  paphos: 'Пафос',
};

const CITY_NAME_EN: Record<CityPath, string> = {
  bali: 'Bali',
  'da-nang': 'Da Nang',
  'nha-trang': 'Nha Trang',
  cyprus: 'Cyprus',
  nicosia: 'Nicosia',
  limassol: 'Limassol',
  larnaca: 'Larnaca',
  paphos: 'Paphos',
};

/** Предлог + город в предложном падеже (RU): «на Бали», «в Дананге» */
const CITY_WHERE_RU: Record<CityPath, string> = {
  bali: 'на Бали',
  'da-nang': 'в Дананге',
  'nha-trang': 'в Нячанге',
  cyprus: 'на Кипре',
  nicosia: 'в Никосии',
  limassol: 'в Лимасоле',
  larnaca: 'в Ларнаке',
  paphos: 'в Пафосе',
};

/** Локализованное имя города по пути */
export function categoryCityName(path: CityPath, lang: 'ru' | 'en'): string {
  return lang === 'en' ? CITY_NAME_EN[path] : CITY_NAME_RU[path];
}

/** «на Бали» / «в Дананге» (RU), «in Bali» (EN) */
export function categoryWhere(path: CityPath, lang: 'ru' | 'en'): string {
  return lang === 'en' ? `in ${CITY_NAME_EN[path]}` : CITY_WHERE_RU[path];
}

/** Звено видимой хлебной крошки: href=null — звено без ссылки (последнее) */
export interface CrumbItem {
  name: string;
  href: string | null;
}

/**
 * Видимая крошка страницы «город» / «город × категория» — ЗЕРКАЛО
 * pageCrumbChain в scripts/seo-prerender.mjs (там же JSON-LD BreadcrumbList
 * из того же массива). У кипрских городов со своей посадочной
 * (nicosia/limassol/larnaca/paphos) между «Главная» и городом стоит страна:
 * «Главная › Кипр › Никосия › Афиша»; у Бали/Дананга/Нячанга уровня страны
 * нет — три звена. cityIsLink=false — у хаба город без ссылки (как в статике).
 */
export function pageBreadcrumb(
  path: CityPath,
  lang: 'ru' | 'en',
  last: string,
  opts: { cityIsLink?: boolean } = {},
): CrumbItem[] {
  const en = lang === 'en';
  const home = `${en ? '/en' : ''}/`;
  const cityHref = `${en ? '/en' : ''}/${path}/`;
  const items: CrumbItem[] = [{ name: en ? 'Home' : 'Главная', href: home }];
  const parent = cityParentCrumb(path, lang);
  if (parent) items.push({ name: parent.label, href: parent.href });
  items.push({
    name: en ? CITY_NAME_EN[path] : CITY_NAME_RU[path],
    href: opts.cityIsLink === false ? null : cityHref,
  });
  items.push({ name: last, href: null });
  return items;
}

/** Ключ ячейки «город × категория» */
export function cellKey(path: CityPath, categoryId: string): string {
  return `${path}|${categoryId}`;
}

/** Стабильный «отпечаток» ячейки (0..999) — выбор вариантов шаблонных фраз.
 * Тот же алгоритм в scripts/seo-prerender.mjs: у статики и SPA тексты обязаны
 * совпадать. */
export function cellSeed(path: CityPath, categoryId: string): number {
  const key = cellKey(path, categoryId);
  let sum = 0;
  for (let i = 0; i < key.length; i += 1) sum = (sum * 31 + key.charCodeAt(i)) % 997;
  return sum;
}

/** Вариант фразы номер k для ячейки (3 варианта в каждом наборе) */
export function cellVariant(seed: number, k: number): number {
  return (seed + k * 7) % 3;
}

/** Счётчики ячеек по активному набору: ключ cellKey → число событий */
export function categoryCells(events: EventItem[]): Map<string, number> {
  const cells = new Map<string, number>();
  for (const ev of events) {
    const cp = cityPath(ev.city);
    if (!cp || !ev.category_id) continue;
    const k = cellKey(cp, ev.category_id);
    cells.set(k, (cells.get(k) ?? 0) + 1);
  }
  return cells;
}

/** События ячейки (город + категория) — та же фильтрация, что у счётчика */
export function categoryCellEvents(
  events: EventItem[],
  path: CityPath,
  categoryId: string,
): EventItem[] {
  return events.filter((ev) => cityPath(ev.city) === path && ev.category_id === categoryId);
}

/** Страница ячейки существует (прошла гейт MIN_CATEGORY_EVENTS) */
export function categoryPageExists(
  cells: Map<string, number>,
  path: CityPath,
  categoryId: string,
): boolean {
  return (cells.get(cellKey(path, categoryId)) ?? 0) >= MIN_CATEGORY_EVENTS;
}

/** Восстановленные ячейки «город × категория» — URL, которые Google уже
 *  проиндексировал, а страница ИСЧЕЗЛА, когда активных событий стало меньше
 *  порога (GSC 21.09.2026: 13 таких посадочных отдавали 404).
 *  Для этих пар страница отдаётся ВСЕГДА (200) и попадает в sitemap; порог
 *  MIN_CATEGORY_EVENTS продолжает действовать только для НОВЫХ ячеек —
 *  тонких страниц не плодим. Наполнение восстановленной страницы при
 *  count === 0: h1, интро/FAQ без «ближайших» дат (см. categoryIntro и
 *  categoryFaq), блок «Прошедшие события этой категории в <городе>»
 *  (до RESTORED_ARCHIVE_LIMIT, свежие сверху) и ссылки на афишу города и карту.
 *  Список ЗАФИКСИРОВАН — эти ячейки больше не должны пропадать.
 *  ЗЕРКАЛО: scripts/seo-prerender.mjs (RESTORED_CELLS) — при правке менять оба
 *  файла; рассинхрон останавливает сборку (assertRestoredCellsSync, exit 1). */
export const RESTORED_CELLS: readonly string[] = [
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

const RESTORED_CELL_SET = new Set<string>(RESTORED_CELLS);

/** Сколько прошедших событий показывает блок архива восстановленной страницы */
export const RESTORED_ARCHIVE_LIMIT = 20;

/** Ячейка восстановлена принудительно (страница есть даже ниже порога) */
export function isRestoredCell(path: CityPath, categoryId: string): boolean {
  return RESTORED_CELL_SET.has(cellKey(path, categoryId));
}

/** Страница ячейки доступна: прошла гейт ИЛИ ячейка восстановлена */
export function categoryPagePublished(
  cells: Map<string, number>,
  path: CityPath,
  categoryId: string,
): boolean {
  return categoryPageExists(cells, path, categoryId) || isRestoredCell(path, categoryId);
}

/** Относительный href страницы ячейки своего языка: /bali/party/ или /en/bali/party/ */
export function categoryPageHref(
  path: CityPath,
  categoryId: string,
  lang: 'ru' | 'en',
): string {
  return `${lang === 'en' ? '/en' : ''}/${path}/${categoryId}/`;
}

const RU_MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const EN_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** «2026-09-11» → «11 сентября 2026» (без TZ-сюрпризов Intl) */
function ruDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = RU_MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : iso;
}

/** «2026-09-11» → «September 11, 2026» */
function enDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const month = EN_MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : iso;
}

function day(iso: string, lang: 'ru' | 'en'): string {
  return lang === 'en' ? enDay(iso) : ruDay(iso);
}

/** Короткая дата (день и месяц, без года) для списка ближайших */
export function shortDay(iso: string, lang: 'ru' | 'en'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso ?? '';
  return lang === 'en'
    ? `${EN_MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`
    : `${Number(m[3])} ${RU_MONTHS[Number(m[2]) - 1]}`;
}

/** Русское склонение: 3 события, 5 событий */
function pluralRu(n: number, forms: [string, string, string]): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b > 1 && b < 5) return forms[1];
  if (b === 1) return forms[0];
  return forms[2];
}

/** «5 событий» / «5 events» */
function eventsWord(n: number, lang: 'ru' | 'en'): string {
  return lang === 'en'
    ? `${n} ${n === 1 ? 'event' : 'events'}`
    : `${n} ${pluralRu(n, ['событие', 'события', 'событий'])}`;
}

/** Название для текста: обрезка по границе слова (без разрыва суррогатной пары) */
export function shortName(title: string, max = 46): string {
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const i = cut.lastIndexOf(' ');
  const head = i > max * 0.6 ? cut.slice(0, i) : cut;
  return `${head.replace(/[\s,.;:—–-]+$/, '')}…`;
}

/** Городская справка: 3 КОРОТКИХ варианта на город (выбор — cellVariant, k=0).
 * Основную уникальность дают факты ячейки, поэтому общий текст держим минимальным */
const CITY_BLURB: Record<CityPath, { ru: string[]; en: string[] }> = {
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

/** Категорийный блок (по id категории; неизвестная — DEFAULT_BLURB) */
const CATEGORY_BLURB: Record<string, { ru: string; en: string }> = {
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
const DEFAULT_BLURB = {
  ru: 'Афиша этой категории обновляется организаторами каждый день: даты, места и цены — в карточках.',
  en: 'This category is refreshed by organizers every day: dates, venues and prices are in the event cards.',
};

/** Служебные слова, по которым сегмент адреса не считается названием места */
const PLACE_SKIP = [
  'индонезия', 'indonesia', 'вьетнам', 'vietnam', 'бали', 'bali', 'дананг', 'da nang',
  'нячанг', 'nha trang', 'малайзия', 'malaysia', 'таиланд', 'thailand',
  'камбоджа', 'сингапур', 'филиппины', 'центр', 'район', 'city', 'город', 'улица',
  'кипр', 'cyprus',
];

/** Первое слово сегмента — признак улицы/адреса, а не названия места */
const STREET_WORDS = /^(jl|jalan|gang|gg|duong|đường|street|str|st|улица|ул|проспект|пер)[.\s]/i;

const CYRILLIC_OR_LATIN = /[A-Za-z\u0400-\u04FF]/;

/** Название площадки одного события (та же фильтрация, что у topVenues):
 * первый сегмент адреса, похожий на имя места — заглавная и строчная буквы,
 * 4–28 знаков, без цифр/координат/«:»/скобок и служебных слов. Пусто →
 * площадка не определяется. На EN-странице строка с кириллицей не годится:
 * русское название площадки/района в видимый текст EN-страницы не попадает. */
export function venueOf(ev: EventItem, lang: 'ru' | 'en'): string {
  const raw = String(ev.address ?? '').split(',')[0]?.trim() ?? '';
  if (!raw) return '';
  if (lang === 'en' && CYRILLIC_RE.test(raw)) return '';
  if (raw.length < 4 || raw.length > 48) return '';
  if (/\d/.test(raw) || /[:()"°]/.test(raw) || raw.endsWith('.')) return '';
  if (!CYRILLIC_OR_LATIN.test(raw)) return '';
  if (!/[A-ZА-ЯЁ]/.test(raw) || !/[a-zа-яё]/.test(raw)) return '';
  if (STREET_WORDS.test(raw)) return '';
  const low = raw.toLowerCase();
  if (PLACE_SKIP.some((w) => low === w || low.startsWith(`${w} `))) return '';
  return raw;
}

/** Названия площадок из адресов ячейки (до 3, порядок стабильный).
 * Пусто → площадки не упоминаем. */
function topVenues(items: CellItem[], lang: 'ru' | 'en'): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const { ev } of items) {
    const raw = venueOf(ev, lang);
    if (!raw) continue;
    const low = raw.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(raw);
    if (out.length >= 3) break;
  }
  return out;
}

/** Число с разделителем тысяч: 100000 → «100 000» (одинаково в SPA и статике) */
export function fmtNum(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Событие ячейки с датой ближайшего вхождения (ISO) */
export interface CellItem {
  ev: EventItem;
  date: string;
}

/** События ячейки, отсортированные по ближайшему вхождению.
 * dateOf — nextOccurrenceDate: SPA считает от сегодняшней даты, пре-рендер —
 * от даты сборки (TODAY_ISO). */
export function cellItems(
  events: EventItem[],
  path: CityPath,
  categoryId: string,
  dateOf: (ev: EventItem) => string,
): CellItem[] {
  return categoryCellEvents(events, path, categoryId)
    .map((ev) => ({ ev, date: String(dateOf(ev) ?? '') }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export interface CellFacts {
  count: number;
  /** Ближайшее вхождение (ISO) */
  nearest: string;
  /** Последнее вхождение в наборе (ISO) */
  last: string;
  /** Сколько событий с бесплатным входом или донатом */
  freeCount: number;
  /** Минимальная и максимальная ненулевая цена (нет платных → null) */
  priceFrom: number | null;
  priceTo: number | null;
  currency: string;
  venues: string[];
  /** До восьми ближайших событий: название, дата, площадка (если определилась) */
  upcoming: { name: string; date: string; venue: string }[];
  /** Название самого дальнего события в наборе (для FAQ) */
  lastName: string;
  /** Фрагмент описания ближайшего события (уникальный текст страницы) */
  nearestText: string;
}

/** Фрагмент описания для текста блока: без HTML и переносов, обрезка по слову */
export function shortText(text: string | null | undefined, max = 150): string {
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
export function cellFacts(items: CellItem[], lang: 'ru' | 'en'): CellFacts {
  const evs = items.map((i) => i.ev);
  const dates = items.map((i) => i.date).filter(Boolean).sort();
  const prices = evs
    .map((e) => (e.price != null ? Number(e.price) : 0))
    .filter((p) => p > 0);
  const currencies = evs
    .map((e) => (typeof e.currency === 'string' && e.currency ? e.currency : 'usd').toUpperCase())
    .filter((c) => c);
  const nameOf = (ev: EventItem): string =>
    lang === 'en'
      ? ev.title_en || ev.title || ''
      : ev.title_ru || ev.title || ev.title_en || '';
  const textOf = (ev: EventItem): string =>
    lang === 'en'
      ? ev.description_en || ev.description || ev.description_ru || ''
      : ev.description_ru || ev.description || ev.description_en || '';
  const upcoming = items.slice(0, 8).map((i) => ({
    name: shortName(nameOf(i.ev)),
    date: i.date,
    venue: venueOf(i.ev, lang),
  }));
  const lastItem = items[items.length - 1];
  const first = items[0];
  return {
    count: evs.length,
    nearest: dates[0] ?? '',
    last: dates[dates.length - 1] ?? '',
    freeCount: evs.filter((e) => !(e.price != null && Number(e.price) > 0)).length,
    priceFrom: prices.length ? Math.min(...prices) : null,
    priceTo: prices.length ? Math.max(...prices) : null,
    currency: currencies[0] ?? 'USD',
    venues: topVenues(items, lang),
    upcoming,
    lastName: lastItem ? shortName(nameOf(lastItem.ev)) : '',
    nearestText: first ? shortText(textOf(first.ev)) : '',
  };
}

/** Фраза с датами афиши: 3 варианта (k=1) */
function datesPhrase(f: CellFacts, lang: 'ru' | 'en', v: number): string {
  const en = lang === 'en';
  const d1 = day(f.nearest, lang);
  const d2 = day(f.last, lang);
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
    return [
      ` Ближайшее — ${d1}.`,
      ` Ближайшее событие — ${d1}.`,
      ` Все события подборки — ${d1}.`,
    ][v];
  }
  return [
    ` Ближайшее — ${d1}, последнее в подборке — ${d2}.`,
    ` Первое событие списка — ${d1}, последнее — ${d2}.`,
    ` Афиша охватывает период с ${d1} по ${d2}.`,
  ][v];
}

/** Фраза о ценах: 3 варианта (k=2) */
function pricePhrase(f: CellFacts, lang: 'ru' | 'en', v: number): string {
  const en = lang === 'en';
  const from = f.priceFrom;
  const to = f.priceTo;
  const currency = f.currency;
  const free = ` ${f.freeCount} ${en ? 'of' : 'из'} ${f.count} ${en ? 'events are' : 'событий'} ${
    en ? 'free or donation-based.' : 'бесплатные или за донат.'
  }`;
  if (from == null || to == null) {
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
  if (from === to) {
    const p = `${fmtNum(from)} ${currency}`;
    return en
      ? [
          ` Tickets are ${p},${free}`,
          ` The ticket price is ${p};${free}`,
          ` Admission costs ${p}.${free}`,
        ][v]
      : [
          ` Билеты — ${p},${free}`,
          ` Цена билета — ${p};${free}`,
          ` Вход стоит ${p}.${free}`,
        ][v];
  }
  const range = `${fmtNum(from)}–${fmtNum(to)} ${currency}`;
  const rangeText = en
    ? `${fmtNum(from)} to ${fmtNum(to)} ${currency}`
    : `от ${fmtNum(from)} до ${fmtNum(to)} ${currency}`;
  return en
    ? [
        ` Tickets cost from ${rangeText},${free}`,
        ` Prices for tickets range from ${rangeText};${free}`,
        ` Tickets are ${range}.${free}`,
      ][v]
    : [
        ` Билеты — от ${fmtNum(from)} до ${fmtNum(to)} ${currency},${free}`,
        ` Цены на билеты — ${rangeText};${free}`,
        ` Билеты стоят ${range}.${free}`,
      ][v];
}

/** Вступление ячейки (>=300 знаков, не mad-libs: город + категория + факты
 * ячейки — ближайшие события по названиям и датам, площадки, цены).
 * Восстановленная ячейка БЕЗ активных событий (count === 0): фразы про
 * «ближайшее» событие и его даты бессмысленны, поэтому свой текст — он
 * строится только на названиях города/категории и потому ПОСИМВОЛЬНО
 * совпадает в статике и SPA без запросов к БД (см. categoryIntro в
 * scripts/seo-prerender.mjs). Порядок вариантов фиксирован: k=1 — «новых дат
 * нет», k=4 — концовка (в обычной ячейке k=4 занят подводкой списка
 * ближайших событий, а при count === 0 такого списка нет). */
export function categoryIntro(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  f: CellFacts,
): string {
  const en = lang === 'en';
  const seed = cellSeed(path, cat.id);
  const name = en ? cat.name_en : cat.name_ru;
  const blurb = (CATEGORY_BLURB[cat.id] ?? DEFAULT_BLURB)[en ? 'en' : 'ru'];
  const city = CITY_BLURB[path][en ? 'en' : 'ru'][cellVariant(seed, 0)];
  const where = categoryWhere(path, lang);
  const price = pricePhrase(f, lang, cellVariant(seed, 2));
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
  const head = `${name} ${where}: ${eventsWord(f.count, lang)} ${en ? 'on the map.' : 'в афише.'}`;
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
  const dates = datesPhrase(f, lang, cellVariant(seed, 1));
  const lead = en
    ? [' Coming up:', ' Next events:', ' On the schedule:'][cellVariant(seed, 4)]
    : [
        ' События на ближайшие дни:',
        ' Ближайшие события:',
        ' Что происходит в ближайшие дни:',
      ][cellVariant(seed, 4)];
  const upcoming = f.upcoming.length
    ? ` ${lead} ${f.upcoming
        .map((u) =>
          en
            ? `“${u.name}” on ${shortDay(u.date, lang)}${u.venue ? ` (${u.venue})` : ''}`
            : `«${u.name}» — ${shortDay(u.date, lang)}${u.venue ? ` (${u.venue})` : ''}`,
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

/** Вопросы-ответы ячейки (3 шт.): ответы — с фактами ячейки (названия
 * ближайшего и дальнего события, число событий, цены), формулировки вопросов
 * и концовок — в трёх вариантах (cellVariant) */
export function categoryFaq(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  f: CellFacts,
): { q: string; a: string }[] {
  const en = lang === 'en';
  const seed = cellSeed(path, cat.id);
  const name = en ? cat.name_en : cat.name_ru;
  const where = categoryWhere(path, lang);
  const next = f.upcoming[0];
  const from = f.priceFrom;
  const to = f.priceTo;
  const currency = f.currency;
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
  // набор (тот же расчёт в статике, менять синхронно). Текст не зависит от
  // данных → SPA и статика совпадают посимвольно.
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
    ? `There are ${eventsWord(f.count, 'en')}: from “${next ? next.name : ''}” on ${
        next ? shortDay(next.date, 'en') : ''
      } to “${f.lastName}” on ${shortDay(f.last, 'en')}.`
    : `Сейчас ${eventsWord(f.count, 'ru')}: от «${next ? next.name : ''}» ${
        next ? shortDay(next.date, 'ru') : ''
      } до «${f.lastName}» ${shortDay(f.last, 'ru')}.`;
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
      ? `“${next.name}” on ${shortDay(next.date, 'en')}${f.venues[0] ? `, ${f.venues[0]}` : ''}.`
      : `«${next.name}» — ${shortDay(next.date, 'ru')}${f.venues[0] ? `, ${f.venues[0]}` : ''}.`
    : null;
  const noPaid = from == null || to == null || f.freeCount === f.count;
  const q3 =
    noPaid
      ? en
        ? ['Are these events free?', 'Do I need to buy a ticket?', 'Is entry free?'][v2]
        : ['Есть ли бесплатные события?', 'Нужно ли покупать билет?', 'Вход бесплатный?'][v2]
      : en
        ? ['How much do tickets cost?', 'What are the ticket prices?', 'How much is entry?'][v2]
        : ['Сколько стоит вход?', 'Какие цены на билеты?', 'Сколько стоят билеты?'][v2];
  const a3 =
    noPaid
      ? en
        ? `Entry is free or donation-based; the exact price is always shown in the event card.`
        : `Вход бесплатный или за донат; точная цена всегда указана в карточке события.`
      : from === to
        ? en
          ? `${fmtNum(from)} ${currency}; ${f.freeCount} of ${f.count} events are free or donation-based.`
          : `${fmtNum(from)} ${currency}; ${f.freeCount} из ${f.count} событий бесплатные или за донат.`
        : en
          ? `From ${fmtNum(from)} to ${fmtNum(to)} ${currency}; ${f.freeCount} of ${f.count} events are free or donation-based.`
          : `От ${fmtNum(from)} до ${fmtNum(to)} ${currency}; ${f.freeCount} из ${f.count} событий бесплатные или за донат.`;
  const list: ({ q: string; a: string } | null)[] = [
    { q: q1, a: a1 },
    q2 && a2 ? { q: q2, a: a2 } : null,
    { q: q3, a: a3 },
  ];
  return list.filter(Boolean) as { q: string; a: string }[];
}

/** h1 ячейки: «Вечеринки на Бали: афиша и мероприятия» / «Parties in Bali: what's on» */
export function categoryH1(cat: Category, path: CityPath, lang: 'ru' | 'en'): string {
  return lang === 'en'
    ? `${cat.name_en} in ${CITY_NAME_EN[path]}: what's on`
    : `${cat.name_ru} ${CITY_WHERE_RU[path]}: афиша и мероприятия`;
}

/** Длина строки ПОСЛЕ HTML-экранирования (esc в пре-рендере: & → &amp;,
 * ' → &#39;, " → &quot;, < > → &lt;/&gt;). Лимиты title (<=60) и description
 * (140–160) обязаны соблюдаться и в СЫРОМ HTML: в SPA те же строки уходят в
 * head без экранирования, поэтому plain-длина тоже остаётся в диапазоне. */
export function escLen(s: string): number {
  let n = s.length;
  for (const ch of s) {
    if (ch === '&' || ch === "'") n += 4;
    else if (ch === '"') n += 5;
    else if (ch === '<' || ch === '>') n += 3;
  }
  return n;
}

/** title страницы (<=60 знаков; длинное имя категории — короткий шаблон) */
export function categoryTitle(cat: Category, path: CityPath, lang: 'ru' | 'en'): string {
  if (lang === 'en') {
    const full = `${cat.name_en} in ${CITY_NAME_EN[path]}: what's on | MyPins`;
    if (escLen(full) <= 60) return full;
    return `${cat.name_en} in ${CITY_NAME_EN[path]} | MyPins`;
  }
  const full = `${cat.name_ru} ${CITY_WHERE_RU[path]}: афиша и куда сходить | MyPins`;
  if (escLen(full) <= 60) return full;
  return `${cat.name_ru} ${CITY_WHERE_RU[path]}: афиша событий | MyPins`;
}

/** Концовки и добивки description: собираем 140–160 знаков (та же логика в
 * пре-рендере — менять синхронно). Порядок: от длинных к коротким. */
const DESC_TAILS_RU = [
  ' Афиша обновляется каждый день, а события публикуют сами организаторы.',
  ' Даты, места и цены — на живой карте MyPins.',
  ' Даты и цены — в карточках событий.',
];

const DESC_FILL_RU = [
  ' Смотрите даты, места и цены в карточках.',
  ' События публикуют сами организаторы.',
  ' Выбирайте дату и место на карте.',
  ' Даты и цены в карточках.',
  ' Все события на карте.',
  ' Живая афиша MyPins.',
];

const DESC_TAILS_EN = [
  ' The map is updated every day by the organizers themselves.',
  ' Dates, venues and prices are on the live MyPins map.',
  ' Dates and prices are in the event cards.',
];

const DESC_FILL_EN = [
  ' See dates, venues and prices in the event cards.',
  ' Organizers publish their events themselves.',
  ' Pick a date and a venue on the map.',
  ' Dates and prices in the cards.',
  ' All events on the map.',
  ' The live MyPins map.',
];

/** Добивает строку до 140–160 знаков: самая длинная концовка, влезающая в
 * лимит, затем короткие доборы до нижней границы. Обе границы считаются по
 * длине ПОСЛЕ HTML-экранирования (escLen): сырой meta content тоже обязан
 * укладываться в 140–160, а plain-длина (её ставит SPA) — тем более. */
function fitDescription(lead: string, tails: string[], fills: string[]): string {
  const delta = escLen(lead) - lead.length;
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

/** description страницы ячейки (140–160 знаков). Восстановленная ячейка без
 * активных событий (count === 0) — свой лид: «0 событий» в сниппете выглядит
 * как пустая страница. Текст не зависит от данных (совпадает в SPA и статике). */
export function categoryDescription(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  f: CellFacts,
): string {
  if (lang === 'en') {
    const lead =
      f.count === 0
        ? `${cat.name_en} in ${CITY_NAME_EN[path]}: past events of this category and the city listings.`
        : `${cat.name_en} in ${CITY_NAME_EN[path]}: ${eventsWord(f.count, 'en')} and what is on this month.`;
    return fitDescription(lead, DESC_TAILS_EN, DESC_FILL_EN);
  }
  const lead =
    f.count === 0
      ? `${cat.name_ru} ${CITY_WHERE_RU[path]}: прошедшие события категории и афиша мероприятий города.`
      : `${cat.name_ru} ${CITY_WHERE_RU[path]}: ${eventsWord(f.count, 'ru')} и афиша мероприятий с датами, местами и ценами.`;
  return fitDescription(lead, DESC_TAILS_RU, DESC_FILL_RU);
}

/** Заголовок блока перелинковки на городской странице */
export function categoriesBlockTitle(path: CityPath, lang: 'ru' | 'en'): string {
  return lang === 'en'
    ? `Categories in ${CITY_NAME_EN[path]}`
    : `Категории ${CITY_WHERE_RU[path]}`;
}

// --- «Город × категория × месяц» (батч 1) — ЗЕРКАЛО пре-рендера ----------
// Тексты обязаны совпадать со статикой (scripts/seo-prerender.mjs:
// catMonthH1 / catMonthTitle / catMonthDescription / catMonthIntro).
const CATMONTH_MONTHS_EN_LOWER = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const CATMONTH_RU_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];
const CATMONTH_RU_PREP = [
  'январе', 'феврале', 'марте', 'апреле', 'мае', 'июне',
  'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре',
];

/** Границы месяца по ключу 'january-2027' → { start, end } | null */
export function categoryMonthWindow(monthKey: string): { start: string; end: string } | null {
  const m = /^([a-z]+)-(\d{4})$/.exec(String(monthKey));
  if (!m) return null;
  const idx0 = CATMONTH_MONTHS_EN_LOWER.indexOf(m[1]);
  if (idx0 < 0) return null;
  const year = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, idx0 + 1, 0)).getUTCDate();
  return {
    start: `${year}-${String(idx0 + 1).padStart(2, '0')}-01`,
    end: `${year}-${String(idx0 + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
}

/** Ключи месяцев горизонта каталога — как monthHorizonKeys().slice(1) в
 *  пре-рендере (MONTH_HORIZON = 3): следующие два месяца от текущего.
 *  Нужны для crossTitles (повторяющиеся в разных месяцах названия) в SPA. */
export function categoryMonthHorizonKeys(): string[] {
  const now = new Date();
  const out: string[] = [];
  for (let i = 1; i < 3; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    out.push(`${CATMONTH_MONTHS_EN_LOWER[d.getUTCMonth()]}-${d.getUTCFullYear()}`);
  }
  return out;
}

/** «январе 2027» / «Январь 2027» / «January 2027» */
export function categoryMonthLabel(
  monthKey: string,
  lang: 'ru' | 'en',
  mode: 'plain' | 'prep' | 'cap' = 'plain',
): string {
  const m = /^([a-z]+)-(\d{4})$/.exec(String(monthKey));
  if (!m) return monthKey;
  const idx0 = CATMONTH_MONTHS_EN_LOWER.indexOf(m[1]);
  if (idx0 < 0) return monthKey;
  if (lang === 'en') return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}`;
  if (mode === 'prep') return `${CATMONTH_RU_PREP[idx0]} ${m[2]}`;
  if (mode === 'cap') return `${CATMONTH_RU_NOM[idx0]} ${m[2]}`;
  return `${CATMONTH_RU_NOM[idx0].toLowerCase()} ${m[2]}`;
}

/** h1: «Вечеринки на Бали в январе 2027» / «Parties in Bali in January 2027» */
export function categoryMonthH1(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  monthKey: string,
): string {
  return lang === 'en'
    ? `${cat.name_en} in ${CITY_NAME_EN[path]} in ${categoryMonthLabel(monthKey, 'en')}`
    : `${cat.name_ru} ${CITY_WHERE_RU[path]} в ${categoryMonthLabel(monthKey, 'ru', 'prep')}`;
}

/** title: полный суффикс; если > 70 знаков — короткий («: афиша | MyPins»). */
export function categoryMonthTitle(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  monthKey: string,
): string {
  const h1 = categoryMonthH1(cat, path, lang, monthKey);
  // ЗЕРКАЛО catMonthTitle: EN-хвост «: what's on» на длинных h1 вылезал за 70.
  if (lang === 'en') {
    const full = `${h1}: what's on | MyPins`;
    if (escLen(full) <= 70) return full;
    const short = `${h1} | MyPins`;
    if (escLen(short) <= 70) return short;
    return `${shortName(h1, 56)} | MyPins`;
  }
  const full = `${h1}: афиша и куда сходить | MyPins`;
  if (escLen(full) <= 70) return full;
  return `${h1}: афиша | MyPins`;
}

/** description 140–160: факты ячейки за месяц (число, площадки) + добивка. */
export function categoryMonthDescription(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  f: CellFacts,
  monthKey: string,
): string {
  const en = lang === 'en';
  const month = categoryMonthLabel(monthKey, lang, en ? 'plain' : 'prep');
  const head = en
    ? `${cat.name_en} in ${CITY_NAME_EN[path]} in ${month}: ${eventsWord(f.count, 'en')}`
    : `${cat.name_ru} ${CITY_WHERE_RU[path]} в ${month}: ${eventsWord(f.count, 'ru')}`;
  const venues = f.venues.length
    ? en
      ? ` Venues: ${f.venues.join(', ')}.`
      : ` Площадки: ${f.venues.join(', ')}.`
    : en
      ? ' The venue is shown on each card.'
      : ' Площадка указана в карточке события.';
  const lead = `${head}${en ? ' with dates, venues and prices.' : ' с датами, площадками и ценами.'}${venues}`;
  return fitDescription(lead, en ? DESC_TAILS_EN : DESC_TAILS_RU, en ? DESC_FILL_EN : DESC_FILL_RU);
}

/** Даты месяца кратко: «5 января, 12 января» / «January 5, January 12» (до 5). */
export function categoryMonthDatesText(dates: string[], lang: 'ru' | 'en'): string {
  return (dates || []).filter(Boolean).slice(0, 5).map((d) => day(d, lang)).join(', ');
}

/** Расписание месяца по неделям (5 корзин) — различает месяцы одной ячейки. */
export function categoryMonthWeeks(dates: string[]): number[] {
  const counts = [0, 0, 0, 0, 0];
  for (const d of dates || []) {
    const m = /^\d{4}-\d{2}-(\d{2})/.exec(String(d));
    if (!m) continue;
    counts[Math.min(4, Math.floor((Number(m[1]) - 1) / 7))] += 1;
  }
  return counts;
}

/** Семя месяца ячейки — по нему выбираются варианты фраз (ЗЕРКАЛО
 *  catMonthSeed в пре-рендере). */
export function monthSeed(path: CityPath, catId: string, monthKey: string): number {
  let h = 0;
  for (const ch of `${path}|${catId}|${monthKey}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Интро месяца: свои фразы (3 варианта по семени месяца) + факты ячейки +
 *  расписание по неделям и даты месяца. ЗЕРКАЛО catMonthIntro пре-рендера. */
export function categoryMonthIntro(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  f: CellFacts,
  monthKey: string,
  listLength: number,
  totalCount: number,
  _dates: string[] = [],
): string {
  const en = lang === 'en';
  const seed = monthSeed(path, cat.id, monthKey);
  const v = (k: number) => cellVariant(seed, k);
  const name = en ? cat.name_en : cat.name_ru;
  const where = en ? `in ${CITY_NAME_EN[path]}` : CITY_WHERE_RU[path];
  const month = categoryMonthLabel(monthKey, lang, en ? 'plain' : 'prep');
  const n = f.count;
  const capFirst = (x: string) => (x ? x.charAt(0).toUpperCase() + x.slice(1) : x);
  const parts: string[] = [];
  // Число событий ячейки — короткая фраза, без повторов «даты, площадки и цены»
  // (площадки/даты дальше идут отдельными предложениями). ЗЕРКАЛО catMonthIntro.
  if (en) {
    parts.push(
      [
        `${eventsWord(n, 'en')} ${where} in ${month}.`,
        `What is on ${where} in ${month}: ${name}, ${eventsWord(n, 'en')}.`,
        `The ${month} ${name} listing ${where}: ${eventsWord(n, 'en')}.`,
      ][v(0)],
    );
  } else {
    parts.push(
      [
        `${capFirst(name)} ${where} в ${month}: ${eventsWord(n, 'ru')}.`,
        `Афиша в ${month}: ${name} ${where} — ${eventsWord(n, 'ru')}.`,
        `Что посмотреть ${where} в ${month}: ${name}, ${eventsWord(n, 'ru')}.`,
      ][v(0)],
    );
  }
  const d1 = f.nearest ? day(f.nearest, lang) : '';
  const d2 = f.last ? day(f.last, lang) : '';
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
  // Площадки/бесплатные/недели/серии — в абзаце «Главное о месяце» (monthGlance).
  if (totalCount > listLength) {
    parts.push(
      en
        ? ` Showing the ${listLength} nearest of ${totalCount} events this month.`
        : ` Показаны ${listLength} ближайших из ${totalCount} событий месяца.`,
    );
  }
  return parts.join('');
}

/** Абзац «Главное о <месяце>» / «<Month> at a glance»: месячно-специфичные
 *  факты ячейки — число событий, период, площадки, бесплатные/платные, недели,
 *  повторяющиеся серии. ЗЕРКАЛО catMonthGlance (пре-рендер). */
export function monthGlance(
  lang: 'ru' | 'en',
  monthKey: string,
  items: CellItem[],
  f: CellFacts,
  path: CityPath,
  catId: string,
): string {
  const en = lang === 'en';
  // Вариант формулировок и порядок реплик: база — хеш ячейки (path|cat), месяц
  // сдвигает вариант. Разные ячейки одного месяца и соседние месяцы одной
  // ячейки получают разные формулировки (гейт 0.60 в обе стороны), факты те же.
  // ЗЕРКАЛО monthGlance (SPA).
  const mIdx = Math.max(0, CATMONTH_MONTHS_EN_LOWER.indexOf(String(monthKey).split('-')[0]));
  // Вариант формулировки — свой для КАЖДОГО предложения: индекс берётся из
  // битов хеша ячейки (path|cat) + номер месяца. Тогда две разные ячейки
  // совпадают разве что в одном предложении из семи, а у jan/feb одной
  // ячейки формулировки разные во всех (гейт 0.60 в обе стороны).
  const cellHash = monthSeed(path, catId, '');
  const vsel = (k: number) => ((cellHash >>> (k * 3)) + mIdx) % 4;
  const dates = items.map((it) => it.date).filter(Boolean).sort();
  const first = dates[0] || '';
  const last = dates[dates.length - 1] || '';
  const n = items.length;
  const weeks = categoryMonthWeeks(dates);
  // Недели — только счётчиками (ТЗ 1904), как в статике catMonthGlance.
  const wkNums = weeks.map((x) => String(x));
  // Время начала (реальные данные) — как в статике.
  const timeMap = new Map<string, number>();
  for (const { ev } of items) {
    const t = typeof (ev as { start_time?: unknown }).start_time === 'string' ? String((ev as { start_time: string }).start_time).slice(0, 5) : '';
    if (/^\d{2}:\d{2}$/.test(t)) timeMap.set(t, (timeMap.get(t) || 0) + 1);
  }
  const timeList = [...timeMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const timeTxt = timeList.length > 1 ? timeList.map(([t, c]) => `${t} (${c})`).join(', ') : timeList[0]?.[0] || '';
  const S: Record<string, string | undefined> = {};
  if (en) {
    S.count = [`Events: ${n}.`, `${n} events in the month.`, `Total: ${n} events.`, `The month has ${n} events.`][vsel(1)];
    if (first) {
      S.dates =
        first === last
          ? [`Date: ${day(first, 'en')}.`, `Only date: ${day(first, 'en')}.`, `It all happens on ${day(first, 'en')}.`, `Single date: ${day(first, 'en')}.`][vsel(2)]
          : [`Dates: ${day(first, 'en')} – ${day(last, 'en')}.`, `Runs from ${day(first, 'en')} to ${day(last, 'en')}.`, `From ${day(first, 'en')} until ${day(last, 'en')}.`, `The window is ${day(first, 'en')} – ${day(last, 'en')}.`][vsel(2)];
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
    S.count = [`Событий: ${n}.`, `Всего ${eventsWord(n, 'ru')}.`, `В месяце ${eventsWord(n, 'ru')}.`, `Насчитали ${eventsWord(n, 'ru')}.`][vsel(1)];
    if (first) {
      S.dates =
        first === last
          ? [`Дата: ${day(first, 'ru')}.`, `Единственная дата: ${day(first, 'ru')}.`, `Всё проходит ${day(first, 'ru')}.`, `Одна дата: ${day(first, 'ru')}.`][vsel(2)]
          : [`Период: ${day(first, 'ru')} – ${day(last, 'ru')}.`, `Даты: с ${day(first, 'ru')} по ${day(last, 'ru')}.`, `С ${day(first, 'ru')} до ${day(last, 'ru')}.`, `Длится с ${day(first, 'ru')} по ${day(last, 'ru')}.`][vsel(2)];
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
  const wdOf = (iso: string) => {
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
      cur = { n: 0, name: shortName(name, 44), dates: [], wds: new Set<number>() };
      byId.set(key, cur);
    }
    cur.n += 1;
    if (date) {
      cur.dates.push(shortDay(date, lang));
      const w = wdOf(date);
      if (w >= 0) cur.wds.add(w);
    }
  }
  const wdText = (wds: Set<number>) => {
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
          series.map((r) => `«${r.name}» — ${r.n} ${pluralRu(r.n, ['дата', 'даты', 'дат'])}${wdText(r.wds)}`).join('; ') + '.';
  }
  const wnd = categoryMonthWindow(monthKey);
  if (wnd) {
    const daysInMonth = Number(String(wnd.end).slice(8, 10));
    const daySet = new Set(dates.map((x) => String(x).slice(0, 10)));
    S.days = en
      ? [`Days with events: ${daySet.size} of ${daysInMonth}.`, `Events fall on ${daySet.size} days of ${daysInMonth}.`, `Active days: ${daySet.size} out of ${daysInMonth}.`, `There are events on ${daySet.size} days of ${daysInMonth}.`][vsel(7)]
      : [`Дней с событиями: ${daySet.size} из ${daysInMonth}.`, `События идут ${daySet.size} ${pluralRu(daySet.size, ['день', 'дня', 'дней'])} из ${daysInMonth}.`, `Активных дней: ${daySet.size} из ${daysInMonth}.`, `Задействовано ${daySet.size} ${pluralRu(daySet.size, ['день', 'дня', 'дней'])} из ${daysInMonth}.`][vsel(7)];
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

/** FAQ месяца — свои вопросы и ответы; формулировки выбираются по семени
 *  месяца (3 варианта), чтобы страницы разных месяцев одной ячейки не
 *  совпадали дословно. ЗЕРКАЛО catMonthFaq в пре-рендере. */
export function categoryMonthFaq(
  cat: Category,
  path: CityPath,
  lang: 'ru' | 'en',
  f: CellFacts,
  monthKey: string,
  _dates: string[] = [],
): { q: string; a: string }[] {
  const en = lang === 'en';
  const seed = monthSeed(path, cat.id, monthKey);
  const v = (k: number) => (seed + k * 7) % 4;
  const name = en ? cat.name_en : cat.name_ru;
  const where = categoryWhere(path, lang);
  const month = categoryMonthLabel(monthKey, lang, en ? 'plain' : 'prep');
  const ven = f.venues.length ? f.venues.join(', ') : '';
  // Два коротких вопроса (ЗЕРКАЛО catMonthFaq): сколько событий и даты/площадки.
  if (en) {
    return [
      {
        q: [
          `How many ${name} events ${where} in ${month}?`,
          `How many ${name} events are listed for ${month}?`,
          `How many ${name} events can I find ${where} in ${month}?`,
          `How many ${name} events take place ${where} in ${month}?`,
        ][v(0)],
        a: `${eventsWord(f.count, 'en')}.`,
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
      a: `${eventsWord(f.count, 'ru')}.`,
    },
    {
      q: ['Когда и где?', 'Какие даты и площадки?', 'На какие числа и куда идти?', 'Где это проходит?'][v(1)],
      a: ven ? `Площадки: ${ven}.` : 'Подробности — в карточках событий.',
    },
  ];
}
