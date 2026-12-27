// Мобильный интро-экран страниц с картой (главная и города, <768px) и его
// влияние на статические SEO-блоки пре-рендера (scripts/seo-prerender.mjs).
//
// ПРОБЛЕМА. Googlebot smartphone ходит в мобильном viewport (~411px) и с
// ПУСТЫМ localStorage — значит видит мобильный интро-экран (Home.tsx:
// introActive), а SPA в этом режиме НЕ рисует ни городской SEO-блок, ни
// главный: в отрендеренном DOM остаются только шапка, интро (h2 + кнопка
// «Открыть карту») и скрытая панель фильтров — без h1, городского текста и
// внутренних ссылок. Статика же этих страниц полная (блоки #seo-city-block /
// #seo-home-block кладёт пре-рендер ПОСЛЕ <div id="root">), но main.tsx при
// живом React их удалял — вместе с контентом для краулера.
//
// РЕШЕНИЕ. В мобильном интро-режиме #seo-city-block и #seo-home-block НЕ
// удаляем, а переносим в контейнер #seo-intro-keep в конце <body>; интро-экран
// забирает его в слот #seo-intro-slot и показывает (beta 1.14: h1 города,
// вводный текст, «Ближайшие события», FAQ и ссылки категорий видны и
// пользователю, и Googlebot'у mobile-first). Как только интро закрыто
// (клик «Открыть карту» на мобильном или окно расширено до десктопа), SPA
// рисует свои блоки, а перенесённый контейнер удаляется.
//
// ОДИН h1 НА СТРАНИЦУ. На главной («/» и «/en») бренд шапки (Header.tsx,
// isBrandH1) — уже h1, поэтому у переносимого #seo-home-block заголовок
// ПОНИЖАЕТСЯ до h2 (тег, классы и текст сохраняются, статика пре-рендера не
// трогается — правится только JS-копия). Иначе в DOM главной было бы два h1.
// Понижение делается и для видимой панели десктопа (см. ниже). На городских
// страницах бренд не h1, перенесённый городской h1 — единственный, понижать
// его НЕЛЬЗЯ.
//
// ВИДИМАЯ ПАНЕЛЬ ГЛАВНОЙ НА ДЕСКТОПЕ. Без мобильного интро (>=768px) SPA
// главную рисует сама: шапка + карта, а статический блок главной удалялся —
// на / и /en не оставалось ни текста о сервисе, ни ссылок на города. Теперь
// на путях главной при НЕактивном интро блок не удаляется, а переезжает в
// видимый контейнер #seo-home-panel с классами городской панели
// (#city-seo-block: стекло, правый нижний угол на lg) — показ/скрытие решает
// Home (setHomePanelHidden) тем же условием, что у городского блока
// (!selected && !listOpen && !mobileFiltersOpen && !formOpen && !authOpen) и
// только на десктопной ширине. Содержимое — СТАТИЧЕСКАЯ разметка пре-рендера
// (h2 + <p> + <a> без классов), её оформляет CSS в src/index.css по
// селектору #seo-home-panel. Статика пре-рендера (scripts/seo-prerender.mjs)
// не меняется.
//
// Прочие статические блоки (#seo-category-block, #seo-org-block, #seo-event-block,
// #seo-article-block, #seo-b2b-block, #seo-about-block) удаляются как раньше:
// интро-экран на этих путях не показывается (introEligiblePath в Home.tsx —
// только '/' и '/<город>'), дублей с SPA-блоками не возникает.
//
// Ключ localStorage и медиазапрос — ТОТ ЖЕ расчёт, что в Home.tsx (интро-режим
// здесь и там обязан совпадать, отсюда единый источник констант).

/** localStorage-ключ «мобильный интро-экран показан» (версионируется, чтобы
 *  сбросить показ при изменении дизайна/текстов: смена суффикса _vN) */
export const MAP_INTRO_KEY = 'map_intro_dismissed_v1';

/**
 * Превью карты для интро-экрана. У кипрских городов своих файлов нет
 * (map-preview-nicosia.webp и т.п. не существуют — интро показывало битую
 * картинку, а LCP-элемента не было вовсе): им отдаём карту Кипра.
 * Список синхронен с INTRO_PREVIEW_FALLBACK в scripts/seo-prerender.mjs —
 * статика и SPA обязаны просить ОДИН и тот же файл, иначе при передаче
 * управления React картинка меняется.
 */
const INTRO_PREVIEW_FALLBACK: Record<string, string> = {
  nicosia: 'cyprus',
  limassol: 'cyprus',
  larnaca: 'cyprus',
  paphos: 'cyprus',
};

export const INTRO_PREVIEW_MAIN = '/images/map-preview-main.webp';

/** URL превью карты для города-слага ('' — главная) */
export function introPreviewUrl(citySlug: string): string {
  if (!citySlug) return INTRO_PREVIEW_MAIN;
  return `/images/map-preview-${INTRO_PREVIEW_FALLBACK[citySlug] ?? citySlug}.webp`;
}

/**
 * Снять статический интро-оверлей пре-рендера (#seo-intro-static, лежит в
 * <body> перед #root). Узел НЕ удаляем: LCP-запись статической картинки
 * привязана к элементу в дереве — после remove() браузер её выбрасывает, и
 * LCP переезжает на картинку React-интро (замер 07.12.2026 на /bali/:
 * 760 мс вместо 124 мс). Скрываем display:none — запись сохраняется, узел
 * не перехватывает клики.
 */
export function hideStaticIntro(): void {
  const el = document.getElementById('seo-intro-static');
  if (!el) return;
  el.style.display = 'none';
  el.setAttribute('hidden', '');
}

/** Медиазапрос мобильного интро-экрана (Home.tsx) */
export const MOBILE_INTRO_QUERY = '(max-width: 767px)';

/** id контейнера, в который переезжают блоки, нужные краулеру при интро */
export const INTRO_KEEP_ID = 'seo-intro-keep';

/** id слота на интро-экране, куда переезжает ВИДИМЫЙ SEO-блок (beta 1.14) */
export const INTRO_SLOT_ID = 'seo-intro-slot';

/** id видимой панели блока главной на десктопе (Home показывает её, когда
 *  открытых карточек/панелей нет; содержимое — статический #seo-home-block) */
export const HOME_PANEL_ID = 'seo-home-panel';

/** id контейнера ПЕРВОГО ЭКРАНА страницы события (beta 1.19): в него
 *  переезжает статический #seo-event-block, пока React-карточка не готова.
 *  Слой убирает Home (removeEventFirstScreen) — первым кадром страницы события
 *  служит статика, а не пустая «Загрузка». */
export const EVENT_FIRST_ID = 'seo-event-first';

/** Страница события (/event/… или /en/event/…), путь без нормализации */
function isEventPagePath(pathname: string): boolean {
  return /^\/(?:en\/)?event\//.test(pathname);
}

/** Страница события: статический #seo-event-block НЕ удаляем, а переносим в
 *  контейнер первого экрана (#seo-event-first, оформление — src/index.css).
 *  Геометрия контейнера совпадает с карточкой EventCard: на мобильном — лист
 *  снизу от 45 % экрана, на десктопе — панель 380 px справа. Когда карточка
 *  отрисована, Home убирает слой ОДНИМ удалением — сдвига вёрстки нет
 *  (фиксированный слой ничего не толкает). */
function wrapEventFirstScreen(block: Element): void {
  const holder = document.createElement('div');
  holder.id = EVENT_FIRST_ID;
  holder.className = 'seo-event-first';
  holder.appendChild(block);
  document.body.appendChild(holder);
  // Статика печатает абсолютные ссылки (https://mypins.site/…): в SPA
  // перехватываются только относительные — без нормализации клик по ссылке
  // уходил бы в полную перезагрузку страницы.
  const origin = window.location.origin;
  holder.querySelectorAll<HTMLAnchorElement>(`a[href^="${origin}/"]`).forEach((a) => {
    const href = a.getAttribute('href');
    if (href) a.setAttribute('href', href.slice(origin.length));
  });
}

/** Убрать статический первый экран страницы события (React-карточка готова).
 *  НЕ удаляем узел из DOM: LCP-элемент (заголовок статики) должен остаться в
 *  дереве, иначе Lighthouse/Lantern теряет его и считает LCP по более поздней
 *  отрисовке (замер: observed LCP 677 мс → simulated 4,1 с). Слой скрывается
 *  (display:none) и заголовок понижается до h2 — на странице остаётся ровно
 *  один видимый h1 (заголовок карточки). */
export function removeEventFirstScreen(): void {
  const holder = document.getElementById(EVENT_FIRST_ID);
  if (!holder || holder.classList.contains('seo-event-first--done')) return;
  holder.classList.add('seo-event-first--done');
  holder.style.display = 'none';
  demoteHeadings(holder);
}

/** Есть ли статический первый экран (страница пришла из пре-рендера) */
export function hasEventFirstScreen(): boolean {
  return document.getElementById(EVENT_FIRST_ID) !== null;
}

/** Медиазапрос десктопного показа панели главной — тот же брейкпоинт, что у
 *  lg:-классов панели (1024px). Ниже него панель не показывается: интро-режим
 *  и планшетная вёрстка остаются как были (блок главной не удаляется только
 *  при активном интро — он живёт в #seo-intro-keep). */
export const HOME_PANEL_QUERY = '(min-width: 1024px)';

/** localStorage-ключ «панель главной закрыта крестиком» (beta 0.61). Пока
 *  флага нет — панель показывается как раньше; после клика по крестику больше
 *  не появляется на / и /en (сбрасывается только очисткой localStorage или
 *  сменой версии ключа _vN).
 *  v2 (16.09.2026): в панели появился список «Ближайшие события», поэтому старый
 *  флаг v1 игнорируем — иначе у всех, кто когда-то закрыл панель, новое
 *  содержимое не показалось бы вообще. */
export const HOME_PANEL_KEY = 'home_panel_dismissed_v2';

/** Классы видимой панели главной — те же, что у городского SEO-блока
 *  (#city-seo-block в Home.tsx): стекло, на lg — правый нижний угол 400px.
 *  Отличие одно: bottom-32 на lg (вместо bottom-24) — на ширине 1024px панель
 *  иначе срезает центрированную кнопку «События списком» (bottom-safe =
 *  4.5rem). Менять синхронно с Home.tsx.
 *  Прокрутка и отступы переехали на внутренний #seo-home-panel-body
 *  (beta 0.61): крестик закрытия лежит в самой панели и не должен
 *  уезжать при прокрутке текста. */
const HOME_PANEL_CLASS =
  'glass absolute inset-x-2 bottom-36 z-[1140] mx-auto w-auto ' +
  'max-w-xl rounded-xl shadow-xl ' +
  'lg:inset-x-auto lg:right-4 lg:mx-0 lg:w-[400px] lg:max-w-[calc(100vw-2rem)] lg:bottom-32';

/** Классы внутреннего контейнера панели главной: скролл + отступы */
const HOME_PANEL_BODY_CLASS = 'thin-scroll max-h-[42vh] overflow-y-auto p-3';

/** id внутреннего контейнера панели главной (в него кладут статический блок) */
export const HOME_PANEL_BODY_ID = 'seo-home-panel-body';

/** Все статические SEO-блоки пре-рендера (главная, города, категории,
 *  организаторы, события, блог/статьи, B2B, «О проекте») */
export const SEO_BLOCK_SELECTOR =
  '#seo-home-block, #seo-city-block, #seo-category-block, #seo-week-block, ' +
  '#seo-today-block, #seo-month-block, #seo-catmonth-block, ' +
  '#seo-org-block, #seo-event-block, #seo-article-block, #seo-b2b-block, ' +
  '#seo-about-block, #seo-city-archive, #seo-category-archive';

/** Блоки, которые остаются в DOM при активном мобильном интро-экране
 *  (страницы, где интро вообще показывается: главная и города) */
const KEEP_IDS = ['#seo-home-block', '#seo-city-block'];

/** id статических блоков-первых экранов, которые на ≤767px остаются в DOM
 *  (data-intro-inline) до первого действия пользователя (main.tsx откладывает
 *  boot SPA): категорийные посадочные и датовые (месяц/неделя/сегодня). */
export const inlineFirstScreenIds = [
  'seo-category-block',
  'seo-month-block',
  'seo-week-block',
  'seo-today-block',
  'seo-catmonth-block',
];

/** Путь главной без хвостового слэша (как cleanPath в Header.tsx: '/en/' → '/en').
 *  Только на главной бренд шапки — h1, поэтому только здесь понижается h1
 *  перенесённого блока главной. */
function isHomePath(pathname: string): boolean {
  const clean = pathname === '/index.html' ? '/' : pathname.replace(/\/+$/, '') || '/';
  return clean === '/' || clean === '/en';
}

/** Заголовок перенесённого блока главной: h1 → h2 (тег меняется, классы и
 *  содержимое сохраняются — статика пре-рендера не трогается). Других h1
 *  внутри блока главной нет; querySelectorAll — на случай будущих правок. */
function demoteHeadings(root: Element): void {
  root.querySelectorAll('h1').forEach((old) => {
    const h2 = document.createElement('h2');
    Array.from(old.attributes).forEach((attr) => h2.setAttribute(attr.name, attr.value));
    while (old.firstChild) h2.appendChild(old.firstChild);
    old.replaceWith(h2);
  });
}

/** Активен ли мобильный интро-режим (расчёт как в Home.tsx: мобильная ширина
 *  и интро ещё не закрыто). localStorage может быть недоступен (приватный
 *  режим) — тогда считаем, что интро активно (как Home при ошибке чтения) */
export function isMobileIntroActive(): boolean {
  let dismissed = false;
  try {
    dismissed = localStorage.getItem(MAP_INTRO_KEY) === '1';
  } catch {
    dismissed = false;
  }
  return window.matchMedia(MOBILE_INTRO_QUERY).matches && !dismissed;
}

/** Видимая панель главной: контейнер-обёртка в конце <body> (React им не
 *  управляет). Создаётся один раз, по умолчанию скрыта — показывает Home
 *  через setHomePanelHidden, когда нет открытых карточек/панелей и ширина
 *  десктопная. Внутри — крестик закрытия (beta 0.61), см. dismissHomePanel. */
function ensureHomePanel(): HTMLElement {
  const existing = document.getElementById(HOME_PANEL_ID);
  if (existing) return existing;
  const panel = document.createElement('div');
  panel.id = HOME_PANEL_ID;
  panel.className = `${HOME_PANEL_CLASS} hidden`;
  panel.appendChild(createPanelClose());
  document.body.appendChild(panel);
  return panel;
}

/** Внутренний контейнер панели главной (скролл + отступы). Статический блок
 *  главной кладём ИМЕННО сюда — крестик остаётся в панели и не скроллится. */
function homePanelBody(): HTMLElement {
  const panel = ensureHomePanel();
  const existing = document.getElementById(HOME_PANEL_BODY_ID);
  if (existing) return existing;
  const body = document.createElement('div');
  body.id = HOME_PANEL_BODY_ID;
  body.className = HOME_PANEL_BODY_CLASS;
  panel.appendChild(body);
  return body;
}

/** Подпись крестика на языке страницы (панель живёт на / и /en/) */
function closeLabel(): string {
  return document.documentElement.lang.toLowerCase().startsWith('en') ? 'Close' : 'Закрыть';
}

/** Крестик закрытия панели главной: оформление — src/index.css
 *  (#seo-home-panel .seo-home-panel-close). Панель не модалка, но закрыть её
 *  было нечем — выглядела как «зависшее окно». */
function createPanelClose(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'seo-home-panel-close';
  btn.setAttribute('aria-label', closeLabel());
  btn.title = closeLabel();
  btn.textContent = '\u00d7';
  btn.addEventListener('click', () => dismissHomePanel());
  return btn;
}

/**
 * Показать/скрыть видимую панель блока главной (зовёт Home при изменении
 * состояния карточки/списка/фильтров/форм и ширины окна). Панель есть только
 * на путях главной — на остальных страницах вызов ничего не делает.
 * Закрытую крестиком панель (HOME_PANEL_KEY) не показываем даже когда
 * оверлеев нет — решение пользователя важнее состояния страницы.
 */
export function setHomePanelHidden(hidden: boolean): void {
  document
    .getElementById(HOME_PANEL_ID)
    ?.classList.toggle('hidden', hidden || isHomePanelDismissed());
}

/** Панель главной закрыта крестиком (флаг в localStorage) */
export function isHomePanelDismissed(): boolean {
  let dismissed = false;
  try {
    dismissed = localStorage.getItem(HOME_PANEL_KEY) === '1';
  } catch {
    // localStorage недоступен (приватный режим) — считаем, что не закрыта
    dismissed = false;
  }
  return dismissed;
}

/** Закрыть панель главной крестиком: спрятать сейчас и не показывать в
 *  последующих визитах (флаг в localStorage). Контент при этом остаётся в
 *  DOM скрытым — статический блок главной по-прежнему виден краулерам. */
export function dismissHomePanel(): void {
  try {
    localStorage.setItem(HOME_PANEL_KEY, '1');
  } catch {
    // приватный режим: скрываем до конца визита
  }
  document.getElementById(HOME_PANEL_ID)?.classList.add('hidden');
}

/**
 * URL пришёл из статики как ОПУБЛИКОВАННАЯ посадочная «город × категория»?
 *
 * Soft-404: пре-рендер публикует страницу ячейки по снимку БД (>= MIN_CATEGORY_EVENTS
 * активных событий на момент сборки), а SPA считает тот же счётчик по ЖИВЫМ данным и
 * при падении ниже порога рисовал <NotFound/> — на один URL поисковик получал два
 * несовместимых ответа: статика «страница есть» (200, h1, ItemList), рендер «страницы
 * нет». Фиксируем факт публикации ДО удаления статических блоков и отдаём Home: если
 * блок ячейки был в HTML пре-рендера, страница рисуется как посадочная даже при
 * упавшем живом счётчике. Политику гейта и пре-рендер это не меняет: у ячеек, которые
 * на сборке порог не прошли (и вообще у несуществующих URL), блока в статике нет —
 * там по-прежнему 404-заглушка с noindex.
 */
let staticCategoryPath: string | null = null;

/** Путь без завершающего слэша — сравнение «та же ли это страница» устойчиво к /x и /x/. */
function normalizedPath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/** Вызывается из src/main.tsx ДО keepSeoBlocksForIntro(): блок #seo-category-block
 *  есть в HTML — значит этот URL статика отдала как посадочную страницу ячейки.
 *  Запоминаем и путь: после клиентской навигации флаг не должен «протекать» на
 *  другую ячейку, которую гейт по живым данным не публикует (там 404-заглушка). */
export function noteStaticBlocks(): void {
  staticCategoryPath =
    document.getElementById('seo-category-block') !== null
      ? normalizedPath(window.location.pathname)
      : null;
}

/** true — страница пришла из статики как опубликованная посадочная «город × категория»
 *  И мы всё ещё на том же пути (клиентский переход на другую ячейку флаг снимает). */
export function wasCategoryPublished(): boolean {
  return staticCategoryPath !== null && staticCategoryPath === normalizedPath(window.location.pathname);
}

/**
 * Вызывается из src/main.tsx ДО монтирования React. Удаляет статические
 * SEO-блоки (при живом React страницу рисует SPA — на ней должен остаться
 * ровно один h1), кроме:
 *  * блоков главной/города при мобильном интро-режиме — они переезжают в
 *    скрытый контейнер в конце <body> и живут там, пока интро активно
 *    (удаляет их Home через dropIntroSeoBlocks);
 *  * блока главной без мобильного интро (десктоп) — он переезжает в видимую
 *    панель #seo-home-panel, которую показывает Home.
 */
export function keepSeoBlocksForIntro(): void {
  const introActive = isMobileIntroActive();
  const home = isHomePath(window.location.pathname);
  // Главная без интро (любая ширина >= 768px): блок не выбрасываем — он нужен
  // панели десктопа. Показывать ли панель, решает Home (ширина + оверлеи).
  const keepVisibleHome = home && !introActive;
  // Страница события: #seo-event-block не удаляем — он становится ПЕРВЫМ
  // ЭКРАНОМ (см. wrapEventFirstScreen), пока React-карточка не отрисована.
  const eventPage = isEventPagePath(window.location.pathname);
  const kept: Element[] = [];
  let homePanelBlock: Element | null = null;
  let eventFirstBlock: Element | null = null;
  document.querySelectorAll(SEO_BLOCK_SELECTOR).forEach((el) => {
    if (home && el.id === 'seo-home-block') {
      // На главной бренд шапки — h1 (Header.isBrandH1): в обоих режимах
      // (интро и видимая панель) заголовок блока понижается до h2 —
      // на странице остаётся ровно один h1.
      demoteHeadings(el);
      if (introActive) kept.push(el);
      else if (keepVisibleHome) homePanelBlock = el;
      return;
    }
    if (eventPage && el.id === 'seo-event-block') {
      eventFirstBlock = el;
      return;
    }
    // Городской блок уже вложен в статический интро-оверлей (пре-рендер кладёт
    // его в .intro-scroll → .seo-intro-slot): ОСТАВЛЯЕМ на месте — он нарисован
    // из первичного HTML и служит LCP-элементом; SPA-интро при этом не рисуется
    // (Home: staticIntroInline), поэтому дублей h1 нет. Удаляет его
    // dropIntroSeoBlocks, когда интро закрыто.
    if (introActive && el.id === 'seo-city-block' && el.closest('#seo-intro-static')) {
      el.setAttribute('data-intro-inline', '1');
      return;
    }
    if (introActive && KEEP_IDS.includes(`#${el.id}`)) {
      kept.push(el);
      return;
    }
    // Посадочные с блоком-первым экраном на мобильной ширине (beta 2.12–2.13):
    // #seo-category-block, #seo-month-block, #seo-week-block, #seo-today-block
    // остаются ПЕРВЫМ ЭКРАНОМ до первого действия пользователя — React в
    // main.tsx отложен (staticInlineCategory), SPA снимает блок после
    // монтирования (boot()). Ключ map_intro_dismissed_v1 тут не при чём:
    // отложенный boot не от него зависит (условие — ширина ≤767px и блок).
    // BETA 2.13: то же для датовых посадочных (месяц/неделя/сегодня) —
    // статический блок остаётся первым экраном до первого действия SPA.
    if (inlineFirstScreenIds.includes(el.id) && window.matchMedia('(max-width: 767px)').matches) {
      el.setAttribute('data-intro-inline', '1');
      return;
    }
    el.remove();
  });
  if (kept.length > 0) {
    const holder = document.createElement('div');
    holder.id = INTRO_KEEP_ID;
    // display:none (Tailwind-класс): контент в DOM для краулера, но не в вёрстке
    // (не влияет на layout, LCP и загрузку картинок внутри блока)
    holder.className = 'hidden';
    kept.forEach((el) => holder.appendChild(el));
    document.body.appendChild(holder);
  }
  if (homePanelBlock) homePanelBody().appendChild(homePanelBlock);
  if (eventFirstBlock) wrapEventFirstScreen(eventFirstBlock);
}

/**
 * Показывает перенесённые статические SEO-блоки на интро-экране (beta 1.14):
 * снимает с контейнера #seo-intro-keep класс hidden и переносит его в слот
 * #seo-intro-slot (его рисует MobileMapIntro). Без слота или контейнера —
 * no-op (десктоп, не интро-путь, старый DOM). Повторный вызов безопасен.
 * Картинки внутри блока грузим лениво и без фиксированных высот (CLS).
 */
export function attachIntroSeoBlocks(): void {
  const holder = document.getElementById(INTRO_KEEP_ID);
  const slot = document.getElementById(INTRO_SLOT_ID);
  if (!holder || !slot || slot.contains(holder)) return;
  holder.classList.remove('hidden');
  slot.appendChild(holder);
  holder.querySelectorAll('img').forEach((img) => {
    img.loading = 'lazy';
    img.decoding = 'async';
    img.removeAttribute('height');
    img.style.height = '';
  });
  // Статика печатает абсолютные ссылки (https://mypins.site/event/…): в SPA
  // перехватываются только относительные — без нормализации клик по событию
  // с интро уходил бы в полную перезагрузку страницы.
  const origin = window.location.origin;
  holder.querySelectorAll<HTMLAnchorElement>(`a[href^="${origin}/"]`).forEach((a) => {
    const href = a.getAttribute('href');
    if (href) a.setAttribute('href', href.slice(origin.length));
  });
}

/** Интро закрыто (клик «Открыть карту» или десктопная ширина) — перенесённые
 *  статические блоки больше не нужны: SPA рисует свои, второй h1 недопустим.
 *  Исключение — блок главной: его контент нужен панели десктопа, поэтому он
 *  переезжает в #seo-home-panel (скрытую до решения Home). */
export function dropIntroSeoBlocks(): void {
  // Блок, оставшийся в статическом интро-оверлее (data-intro-inline): после
  // закрытия интро его убираем — SPA рисует свой городской блок (h1 один).
  document.querySelectorAll('#seo-intro-static [data-intro-inline]').forEach((el) => el.remove());
  hideStaticIntro();
  const holder = document.getElementById(INTRO_KEEP_ID);
  if (!holder) return;
  const homeBlock = holder.querySelector('#seo-home-block');
  if (homeBlock && isHomePath(window.location.pathname)) {
    homePanelBody().appendChild(homeBlock);
  }
  holder.remove();
}
