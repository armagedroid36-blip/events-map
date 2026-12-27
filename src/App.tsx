// Точка входа приложения.
// Публичная часть — «чистые» URL через History API (клиентская маршрутизация):
//   /                     — карта (главная),
//   /bali, /da-nang, /nha-trang — карта города с фильтром,
//   /event/<id>/<slug>    — карточка события,
//   /org/<id>             — публичный профиль организатора,
//   /blog, /blog/<slug>   — блог и статья,
//   /for-organizers       — B2B-страница «Для организаторов»,
//   /about                — страница «О проекте».
// Личные разделы остаются на hash: #/admin, #/my-events, #/profile,
// #/favorites, #/history, #/privacy, #/contacts, #/unsubscribe и recovery
// (#access_token). На пути '/' работает прежняя hash-логика; старые публичные
// hash-ссылки (#/?e=<id>, #/org/<id>) редиректят на чистые URL.
// Ограничение GitHub Pages: на неизвестные пути отдаётся 404.html с кодом
// 404 (SPA-оболочка без статики главной, noindex — scripts/build-404.mjs), для
// SPA это нормально, хостинг не чинить.
import { lazy, Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getApi } from './lib/api';
import { trackVisit } from './lib/trackVisit';
import { config } from './config';
import { navigate, slugify } from './lib/navigate';
import { applyGenericMeta, isEnPath, stripLangPrefix } from './lib/seo';
import NotFound from './components/NotFound';
import { cityPath } from './lib/address';
import type { CityPath } from './lib/address';

// Страницы грузятся по требованию (code-split): тяжёлые зависимости
// (карта, админка) уходят в отдельные чанки, основной чанк меньше.
const Home = lazy(() => import('./pages/Home'));
const CityWeek = lazy(() => import('./pages/CityWeek'));
const CityToday = lazy(() => import('./pages/CityToday'));
const CityMonth = lazy(() => import('./pages/CityMonth'));
const CityCategoryMonth = lazy(() => import('./pages/CityCategoryMonth'));
const Admin = lazy(() => import('./pages/Admin'));
const MyEvents = lazy(() => import('./pages/MyEvents'));
const HistoryPage = lazy(() => import('./pages/History'));
const Privacy = lazy(() => import('./pages/Privacy'));
const Contacts = lazy(() => import('./pages/Contacts'));
const Profile = lazy(() => import('./pages/Profile'));
const Favorites = lazy(() => import('./pages/Favorites'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const OrgProfilePage = lazy(() => import('./pages/OrgProfilePage'));
const UnsubscribePage = lazy(() => import('./pages/UnsubscribePage'));
const BlogIndex = lazy(() => import('./pages/Blog').then((m) => ({ default: m.BlogIndex })));
const ArticlePage = lazy(() => import('./pages/Blog').then((m) => ({ default: m.ArticlePage })));
const ForOrganizers = lazy(() => import('./pages/ForOrganizers'));
const About = lazy(() => import('./pages/About'));

// Пути городов из быстрых кнопок: labelEn 'Bali'/'Da Nang'/'Nha Trang'
// → '/bali', '/da-nang', '/nha-trang'
const CITY_ROUTES = new Map<string, string>(
  config.quickLocations.map((q) => [`/${slugify(q.labelEn)}`, q.labelEn]),
);

/** Нормализация pathname: без хвостового слэша; /index.html и пустота → '/' */
function normPath(p: string): string {
  if (p === '/index.html') return '/';
  const s = p.replace(/\/+$/, '');
  return s === '' ? '/' : s;
}

/**
 * Посадочная страница «город × категория» (Фаза 4): /bali/party/ или
 * /en/bali/party/. Возвращает город (labelEn из CITY_ROUTES) и id категории;
 * null — не этот маршрут (или город не из быстрых кнопок). Существует ли пара
 * на самом деле (>= MIN_CATEGORY_EVENTS активных событий) — решает Home по
 * загруженному набору: нет набора → существующая 404-заглушка.
 */
function categoryRoute(pub: string): { city: string; categoryId: string } | null {
  const m = /^\/([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(pub);
  if (!m) return null;
  // «this-week» — слаг недельной посадочной, «today» — дневной («сегодня»),
  // «november-2026» — месячной: все зарезервированы и категориями не считаются
  if (m[2] === 'this-week' || m[2] === 'today' || /^[a-z]+-\d{4}$/.test(m[2])) return null;
  const label = CITY_ROUTES.get(`/${m[1]}`);
  return label ? { city: label, categoryId: m[2] } : null;
}

/**
 * /<city>/this-week — посадочная «город × на этой неделе» (§4.1.7).
 * Страницу пишет только статика, и только при гейте ≥3 событий в окне недели;
 * SPA проверяет тот же гейт по загруженному набору и при недоборе показывает
 * прежнюю 404-заглушку.
 */
/**
 * /<city>/<month>-<year> — посадочная «город × месяц» (Фаза 4, батч 2).
 * Публикуются только текущий месяц и два следующих при гейте ≥3 событий;
 * прошедшие месяцы отдают 404 (статика такую страницу не пишет).
 */
function monthRoute(pub: string): { path: CityPath; monthKey: string } | null {
  const m = /^\/([a-z0-9-]+)\/([a-z]+-\d{4})$/.exec(pub);
  if (!m) return null;
  const label = CITY_ROUTES.get(`/${m[1]}`);
  if (!label) return null;
  const path = cityPath(label);
  return path ? { path, monthKey: m[2] } : null;
}

/** /<city>/<cat>/<month>-<year> — «город × категория × месяц» (батч 1).
 *  Разбирается ДО monthRoute: три сегмента, месяц — как у месячных страниц. */
function catMonthRoute(pub: string): { path: CityPath; categoryId: string; monthKey: string } | null {
  const m = /^\/([a-z0-9-]+)\/([a-z0-9-]+)\/([a-z]+-\d{4})$/.exec(pub);
  if (!m) return null;
  if (m[2] === 'this-week' || m[2] === 'today') return null;
  const label = CITY_ROUTES.get(`/${m[1]}`);
  if (!label) return null;
  const path = cityPath(label);
  if (!path) return null;
  return { path, categoryId: m[2], monthKey: m[3] };
}

function weekRoute(pub: string): { path: CityPath; city: string } | null {
  const m = /^\/([a-z0-9-]+)\/this-week$/.exec(pub);
  if (!m) return null;
  const label = CITY_ROUTES.get(`/${m[1]}`);
  if (!label) return null;
  const path = cityPath(label);
  return path ? { path, city: label } : null;
}

/**
 * /<city>/today — посадочная «город × сегодня» (интент «events today …»).
 * В отличие от недельной/месячной страница существует ВСЕГДА: статика пишет
 * её при любом числе событий (при < 3 — noindex, follow), SPA рисует панель с
 * тем же составом и тем же robots, без 404-заглушки.
 */
function todayRoute(pub: string): { path: CityPath; city: string } | null {
  const m = /^\/([a-z0-9-]+)\/today$/.exec(pub);
  if (!m) return null;
  const label = CITY_ROUTES.get(`/${m[1]}`);
  if (!label) return null;
  const path = cityPath(label);
  return path ? { path, city: label } : null;
}

export default function App() {
  const { t, i18n } = useTranslation();
  // path — чистый маршрут (pathname), route — hash (личные разделы на '/')
  const [path, setPath] = useState(() => normPath(window.location.pathname));
  const [route, setRoute] = useState(() => window.location.hash);
  // Ссылка восстановления пароля: Supabase кладёт в hash
  // #access_token=...&type=recovery&... — рендерим страницу сброса
  const [recovery, setRecovery] = useState(() => window.location.hash.includes('type=recovery'));

  // Счётчик посещений: одна загрузка страницы = одно посещение
  // (+ трекинг по странам через Edge Function).
  // beta 1.20: запросы уходят ПОСЛЕ первого кадра (requestIdleCallback,
  // timeout 3000): в Lighthouse их сеть и обработка ответов попадали в окно TBT,
  // хотя к отрисовке страницы они отношения не имеют.
  useEffect(() => {
    const run = () => {
      getApi()
        .incrementCounter('visits')
        .catch(() => {});
      trackVisit();
    };
    const idle = window.requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined;
    const timeoutId = window.setTimeout(run, 3000);
    const idleId = idle ? idle(run, { timeout: 3000 }) : 0;
    return () => {
      window.clearTimeout(timeoutId);
      if (idleId && window.cancelIdleCallback) window.cancelIdleCallback(idleId);
    };
  }, []);

  useEffect(() => {
    // navigate() шлёт popstate; кнопки браузера «назад/вперёд» — тоже.
    // hash-переходы личных разделов приходят как hashchange.
    const onPop = () => {
      setPath(normPath(window.location.pathname));
      setRoute(window.location.hash);
    };
    const onHash = () => setRoute(window.location.hash);
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  useEffect(() => {
    // Живые мета-теги head (src/lib/seo.ts). Home (карта/город/событие) ставит
    // их сам — у него данные события и города; здесь — страницы вне списка
    // (404, /org/<id>, личные hash-разделы): базовые title/description и БЕЗ
    // canonical/og — чужой canonical с прошлой страницы не оставляем
    // (в статическом index.html canonical/og нет вовсе). EN-маршруты (/en/*)
    // разбираются по пути БЕЗ префикса (isHomeRoute одинаков для обеих версий).
    if (recovery) {
      applyGenericMeta();
      return;
    }
    if (path !== '/') {
      const pub = stripLangPrefix(path);
      const isHomeRoute =
        pub.startsWith('/event/') ||
        // /org/<id> — мету ставит OrgProfilePage (applyOrgMeta); generic её не
        // должен перебивать (до правки живой title/description профиля
        // затирались описанием главной — статика при этом была верной)
        pub.startsWith('/org/') ||
        CITY_ROUTES.has(pub) ||
        categoryRoute(pub) !== null ||
        weekRoute(pub) !== null ||
        todayRoute(pub) !== null ||
        monthRoute(pub) !== null ||
        pub === '/blog' ||
        pub.startsWith('/blog/') ||
        pub === '/for-organizers' ||
        pub === '/about' ||
        pub === '/';
      // /blog, статьи, «Для организаторов», «О проекте» и карты (включая
      // EN-главную /en) мету ставят сами (как Home)
      if (!isHomeRoute) applyGenericMeta();
      return;
    }
    const isPrivateRoute =
      route.startsWith('#/admin') ||
      route.startsWith('#/my-events') ||
      route.startsWith('#/history') ||
      route.startsWith('#/privacy') ||
      route.startsWith('#/contacts') ||
      route.startsWith('#/profile') ||
      route.startsWith('#/favorites') ||
      route.startsWith('#/org/') ||
      route.startsWith('#/unsubscribe');
    if (isPrivateRoute) applyGenericMeta();
    // Остальное на '/' — Home (карта/карточка события): мету ставит сам
  }, [path, route, recovery]);

  // Язык публичного пути = язык из URL (промпт R): /en/* → en; корневые
  // публичные пути (кроме '/' с личными hash-разделами) → ru. Синхронизируем
  // i18n при клиентских переходах (navigate не трогает язык сам по себе).
  useEffect(() => {
    const lang = i18n.language;
    if (isEnPath(path)) {
      if (!lang.startsWith('en')) i18n.changeLanguage('en');
    } else if (path !== '/' && path !== '/index.html') {
      if (lang.startsWith('en')) i18n.changeLanguage('ru');
    }
    // На '/' язык не трогаем: там личные hash-разделы со своим выбором
    // (localStorage) и карта RU.
  }, [path, i18n]);

  // Внутренние ссылки в SPA: hash-ссылки (#/...) на чистом пути (например
  // /bali) не сработали бы — hash-логика App живёт только на '/'. Перехватываем
  // клик и уходим на '/' с этим hash. На '/' — обычное поведение браузера.
  // Плюс чистые внутренние ссылки (href="/bali", "/blog/..." — тексты статей
  // блога, карточки /blog): открываем navigate() без перезагрузки страницы.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      ) {
        return;
      }
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || a.target === '_blank') return;
      const href = a.getAttribute('href');
      if (!href) return;
      if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/#')) {
        // Внутренний чистый путь (город, статья блога, событие) — SPA-переход
        e.preventDefault();
        navigate(href);
        return;
      }
      if (!href.startsWith('#/')) return;
      if (window.location.pathname === '/') return; // на '/' hash работает как раньше
      e.preventDefault();
      navigate(href === '#/' ? '/' : `/${href}`);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  let page: ReactNode;
  if (recovery) {
    page = <ResetPassword onFinish={() => setRecovery(false)} />;
  } else if (path !== '/') {
    // --- Чистые URL: публичные страницы ---
    // /en/* — EN-версия той же страницы (та же логика, путь БЕЗ /en);
    // префикс участвует в ключах, чтобы компонент перемонтировался при
    // смене языка (RU ↔ EN — разный контент и разная мета в head)
    const en = isEnPath(path);
    const pub = stripLangPrefix(path);
    const evM = pub.match(/^\/event\/([^/]+)(?:\/[^/]+)?$/);
    if (evM) {
      page = <Home key={`${en ? 'en:' : ''}event:${evM[1]}`} eventId={decodeURIComponent(evM[1])} />;
    } else if (pub === '/') {
      // EN-главная /en (как RU '/', но интерфейс EN)
      page = <Home key={en ? 'home:en' : 'home'} />;
    } else {
      // /org/<id> — публичный профиль организатора; с 21.09.2026 есть и
      // EN-версия /en/org/<id>/ (её пишет пре-рендер, страницы парные) —
      // раньше под /en путь организатора отдавал 404.
      const orgM = pub.match(/^\/org\/([^/]+)$/);
      if (orgM) {
        page = <OrgProfilePage key={`${en ? 'en:' : ''}org:${orgM[1]}`} orgId={decodeURIComponent(orgM[1])} />;
      } else if (pub === '/blog') {
        page = <BlogIndex key={`${en ? 'en:' : ''}blog`} />;
      } else {
        const artM = pub.match(/^\/blog\/([^/]+)$/);
        if (artM) {
          // Неизвестный slug: ArticlePage сам рисует заглушку 404
          page = (
            <ArticlePage
              key={`${en ? 'en:' : ''}article:${artM[1]}`}
              slug={decodeURIComponent(artM[1])}
            />
          );
        } else if (pub === '/for-organizers') {
          // «Для организаторов» — отдельная B2B-страница (контент в
          // forOrganizers.json), до проверки CITY_ROUTES
          page = <ForOrganizers key={`${en ? 'en:' : ''}for-organizers`} />;
        } else if (pub === '/about') {
          // «О проекте» — E-E-A-T-страница (контент в about.json),
          // до проверки CITY_ROUTES
          page = <About key={`${en ? 'en:' : ''}about`} />;
        } else {
          const cityLabel = CITY_ROUTES.get(pub);
          const cat = categoryRoute(pub);
          const wk = weekRoute(pub);
          const td = todayRoute(pub);
          const mo = monthRoute(pub);
          const ctm = catMonthRoute(pub);
          page = cityLabel ? (
            <Home key={`${en ? 'en:' : ''}city:${cityLabel}`} city={cityLabel} />
          ) : ctm ? (
            <CityCategoryMonth
              key={`${en ? 'en:' : ''}catmonth:${ctm.path}:${ctm.categoryId}:${ctm.monthKey}`}
              path={ctm.path}
              categoryId={ctm.categoryId}
              monthKey={ctm.monthKey}
            />
          ) : wk ? (
            <CityWeek key={`${en ? 'en:' : ''}week:${wk.path}`} path={wk.path} />
          ) : td ? (
            <CityToday key={`${en ? 'en:' : ''}today:${td.path}`} path={td.path} />
          ) : mo ? (
            <CityMonth
              key={`${en ? 'en:' : ''}month:${mo.path}:${mo.monthKey}`}
              path={mo.path}
              monthKey={mo.monthKey}
            />
          ) : cat ? (
            <Home
              key={`${en ? 'en:' : ''}city:${cat.city}:${cat.categoryId}`}
              city={cat.city}
              categoryId={cat.categoryId}
            />
          ) : (
            <NotFound key="404" />
          );
        }
      }
    }
  } else if (route.startsWith('#/admin')) {
    page = <Admin />;
  } else if (route.startsWith('#/my-events')) {
    page = <MyEvents />;
  } else if (route.startsWith('#/history')) {
    page = <HistoryPage />;
  } else if (route.startsWith('#/privacy')) {
    page = <Privacy />;
  } else if (route.startsWith('#/contacts')) {
    page = <Contacts />;
  } else if (route.startsWith('#/profile')) {
    page = <Profile />;
  } else if (route.startsWith('#/favorites')) {
    page = <Favorites />;
  } else if (route.startsWith('#/org/')) {
    // Старая ссылка #/org/<id> — сразу чистый URL /org/<id>
    const orgId = decodeURIComponent(route.slice('#/org/'.length).replace(/\/+$/, ''));
    window.history.replaceState(null, '', `/org/${encodeURIComponent(orgId)}`);
    page = <OrgProfilePage orgId={orgId} />;
  } else {
    // Старые ссылки на событие: #/?e=<id> или #/event/<id>/... → карточка;
    // Home сам заменит URL на чистый /event/<id>/<slug> после загрузки
    const em = route.match(/[?&]e=([^&]+)/);
    const eventId = em
      ? decodeURIComponent(em[1])
      : route.startsWith('#/event/')
        ? decodeURIComponent(route.slice('#/event/'.length).split('/')[0])
        : undefined;
    if (eventId) {
      page = <Home key={`event:${eventId}`} eventId={eventId} />;
    } else if (route.startsWith('#/unsubscribe')) {
      page = <UnsubscribePage />;
    } else {
      page = <Home key="home" />;
    }
  }

  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center text-sm text-gray-400">
          {t('common.loading')}
        </div>
      }
    >
      {page}
    </Suspense>
  );
}
