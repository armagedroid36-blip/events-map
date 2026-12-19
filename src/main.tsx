// Точка входа SPA. Сам React/App/i18n грузятся ЛЕНИВО (beta 2.11):
// на мобильном интро-экране хаба (статический оверлей пре-рендера с городским
// SEO-блоком) первый экран целиком рисуется из первичного HTML — h1, абзац,
// «Ближайшие события», FAQ и ссылки лежат в #seo-intro-static. Раньше здесь же
// исполнялся весь бандл (React + i18n + App), и Lighthouse видел Script
// Evaluation ~0,8-1 с и TBT 500-900 мс до первого экрана.
// Теперь на таком экране монтирование откладывается до первого действия
// пользователя (тап/клик/скролл в интро, кнопка «Открыть карту», переход на
// десктопную ширину); на всех прочих страницах и на десктопе boot() идёт сразу,
// как раньше.
import './index.css';
import { isMobileIntroActive, keepSeoBlocksForIntro, noteStaticBlocks } from './lib/mobileIntro';
import { noteSeoAliasMap } from './lib/seo';

// Статические SEO-блоки кладёт в HTML пре-рендер (scripts/seo-prerender.mjs):
// главная (h1+абзацы+ссылки, id=seo-home-block), городские страницы
// (h1+интро+события+FAQ, id=seo-city-block), профили
// организаторов (h1+bio, id=seo-org-block), страницы событий (h1+дата+место+
// цена+описание, id=seo-event-block), страницы блога (h1+секции статьи,
// id=seo-article-block), B2B-страница «Для организаторов» (h1+интро+секции+
// FAQ, id=seo-b2b-block) и страница «О проекте» (h1+секции,
// id=seo-about-block) — их видит краулер без JS. При
// живом React страницу рисует сам SPA (Home — городской текст из i18n,
// OrgProfilePage — свой h1, EventCard — h1 события, BlogIndex/ArticlePage —
// заголовок блога/статьи, ForOrganizers/About — свой h1), поэтому статические
// блоки удаляем — на странице должен остаться ровно один h1. Элементы есть
// только на пре-рендеренных страницах (/ и bali/da-nang/nha-trang, /org/<id>,
// /event/<id>/<slug>, /blog, /blog/<slug>, /for-organizers и /about).
//
// ИСКЛЮЧЕНИЕ — мобильный интро-экран: краулер Googlebot smartphone ходит на
// ~411px с пустым localStorage, а SPA в этом режиме не рисует ни городской
// блок, ни главный. Городской блок при этом лежит прямо в статическом
// оверлее (#seo-intro-static, пре-рендер beta 2.11) и остаётся на месте.
//
// Ещё одно исключение — посадочные «город × категория»: пре-рендер публикует их
// по снимку БД, и SPA обязан согласовать свой гейт с фактом публикации, иначе
// на одном URL статика отдаёт 200, а рендер — 404 (soft-404). Факт публикации
// фиксируем ДО удаления блоков, пока #seo-category-block ещё в DOM.
// Исключение — страница-алиас исторического URL: карта #seo-alias-map нужна
// SPA, чтобы не перетереть canonical главной копии (см. lib/seo.ts). Читаем
// её ДО удаления статических блоков.
noteSeoAliasMap();
noteStaticBlocks();
/** Категорийная посадочная «город × категория» на мобильной ширине (beta 2.12):
 *  #seo-category-block — первый экран до первого действия пользователя. Флаг
 *  считаем ДО keepSeoBlocksForIntro(): на десктопе она блок удаляет, на ≤767px
 *  оставляет (data-intro-inline) — см. mobileIntro.ts. От map_intro_dismissed_v1
 *  не зависит (этот ключ управляет интро-хабом). */
const staticInlineCategory =
  window.matchMedia('(max-width: 767px)').matches &&
  document.getElementById('seo-category-block') !== null;
keepSeoBlocksForIntro();

/** Мобильный интро-хаб, у которого городской блок уже в статическом оверлее:
 *  React до первого действия пользователя не монтируем. */
const staticInlineIntro =
  isMobileIntroActive() && Boolean(document.querySelector('#seo-intro-static #seo-city-block'));

let booted = false;

function boot(): void {
  if (booted) return;
  booted = true;

  // Категорийная посадочная: #root на время первого экрана скрыт (см. ниже) —
  // возвращаем контейнер SPA перед монтированием.
  const rootEl = document.getElementById('root');
  if (rootEl && rootEl.style.display === 'none') rootEl.style.display = '';

  // СТРАНИЦА СОБЫТИЯ (/event/<id>/…, /en/event/<id>/…): карточка рисуется первым
  // же рендером, и ей нужны и список категорий (подпись категории в фактах), и
  // полный объект события (описание/фото/серия — в снимке их нет). Оба запроса
  // стартуют ЗДЕСЬ, до загрузки чанка Home: иначе они начинаются только после
  // снимка событий (t≈1,7 с), категории отвечают ~2,5 с и карточка/LCP уезжают
  // за 6 с (замер Lighthouse mobile на beta 1.18). Home ждёт ТЕ ЖЕ промисы —
  // кэш в lib/api.ts (категории) и карта незавершённых запросов события, поэтому
  // двойных сетевых вызовов нет.
  const eventWarmMatch = /^\/(?:en\/)?event\/([^/?#]+)/.exec(window.location.pathname);
  if (eventWarmMatch) {
    const eventId = decodeURIComponent(eventWarmMatch[1]);
    void import('./lib/api')
      .then(({ getApi }) => {
        const api = getApi();
        // Полный объект события нужен первым: из него Home узнаёт город и качает
        // компактный снимок СВОЕГО города (data/events-<city>.json, ~50 КБ gzip)
        // вместо общего файла на 187 КБ. Категории приезжают тем же снимком.
        void api.getPublicEvent(eventId).catch(() => {});
      })
      .catch(() => {});
  }

  void (async () => {
    // Словарь языка страницы грузится лениво (beta 1.21): в бандл попадает только
    // ru.ts ИЛИ en.ts, а не оба. Монтируемся после инициализации i18next — первый
    // рендер по-прежнему сразу на нужном языке.
    try {
      const { loadI18n } = await import('./i18n');
      await loadI18n();
    } catch {
      // Словарь не загрузился (сеть/CDN) — монтируемся как есть: лучше показать
      // интерфейс с ключами, чем пустой экран.
    }
    const [{ StrictMode }, { createRoot }, { default: App }, { AuthProvider }] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('./App'),
      import('./lib/auth'),
    ]);
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <AuthProvider>
          <App />
        </AuthProvider>
      </StrictMode>,
    );
    // Категорийная посадочная: статический блок-первый экран снимаем ПОСЛЕ
    // первого рендера SPA (пока React не смонтирован, блок — единственный h1 и
    // контент страницы; синхронное удаление на pointerdown убивало бы клик по
    // ссылке события). Дальше SPA рисует свой h1 и панель.
    document.querySelectorAll('#seo-category-block[data-intro-inline]').forEach((el) => el.remove());
  })();
}

// #root по умолчанию height:100% (index.css) и, будучи пустым, занимал бы
// первую вьюпорту целиком — статический блок уезжал ниже фолда. Прячем пустой
// контейнер до boot(); boot() возвращает display перед рендером.
if (staticInlineCategory) {
  const rootEl = document.getElementById('root');
  if (rootEl) rootEl.style.display = 'none';
}

if (staticInlineIntro || staticInlineCategory) {
  // Boot по первому действию пользователя в статическом блоке-первом экране
  // (тап/клавиша/скролл), по кнопке «Открыть карту» (map-intro-open от
  // boot-скрипта оверлея/категории) или при переходе на десктопную ширину.
  const cleanup = () => {
    document.removeEventListener('pointerdown', onAct, true);
    document.removeEventListener('keydown', onAct, true);
    document.removeEventListener('scroll', onAct, true);
    window.removeEventListener('map-intro-open', start);
    window.removeEventListener('resize', onResize);
  };
  const start = () => {
    cleanup();
    boot();
  };
  function onAct(e: Event): void {
    const t = e.target;
    if (t instanceof Element) {
      // Хаб — действие в интро-оверлее; категория — действие в её статическом блоке.
      const hit = staticInlineIntro
        ? t.closest('#seo-intro-static, #seo-intro-slot, [data-map-intro]')
        : t.closest('#seo-category-block');
      if (hit) start();
    } else {
      // scroll целится в документ/окно — считаем действием на первом экране
      start();
    }
  }
  function onResize(): void {
    if (!window.matchMedia('(max-width: 767px)').matches) start();
  }
  document.addEventListener('pointerdown', onAct, true);
  document.addEventListener('keydown', onAct, true);
  document.addEventListener('scroll', onAct, true);
  window.addEventListener('map-intro-open', start);
  window.addEventListener('resize', onResize);
} else {
  boot();
}

// Service worker (push-уведомления) — только production. Путь абсолютный от
// корня: на вложенных чистых URL (/event/<id>/...) относительная регистрация
// ушла бы в подпапку маршрута. Сайт развёрнут на корневом домене (mypins.site).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .catch((err) => console.error('SW registration failed:', err));
  });
}
