// Страница «город × на этой неделе» (§4.1.7 плана SEO).
//
// Статику пишет scripts/seo-prerender.mjs (блок #seo-week-block): крошка, h1,
// интро из фактов недели и список событий окна. Здесь — тот же экран для SPA,
// чтобы клиент после гидратации не расходился со статикой. Набор — уже
// загруженные активные события (api.listEvents), фильтр по городу и окну
// [сегодня; +6 дней] — то же правило, что у пре-рендера.
//
// Гейт (≥3 события в окне) решается на данных: пока набор не пришёл — ничего
// не показываем, после — либо панель, либо прежняя 404-заглушка. URL, которых
// нет в статике, сюда и не приходят: пре-рендер такие страницы не пишет.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Header from '../components/Header';
import NotFound from '../components/NotFound';
import { getApi } from '../lib/api';
import {
  CITY_NAME_BY_PATH,
  CITY_NAME_RU_LOCATIVE,
  cityLocativeRu,
  cityPath,
  isCyprusCity,
  placeLabel,
} from '../lib/address';
import type { CityPath } from '../lib/address';
import { nextOccurrenceDate } from '../lib/recurrence';
import { eventPageHref } from '../lib/slug';
import { applyWeekMeta, enDate, ruDate } from '../lib/seo';
import { cityTodayIso } from '../lib/localToday';
import type { EventItem } from '../lib/types';
import type { Category } from '../lib/types';

const WEEK_MIN_EVENTS = 3;
const WEEK_LIST_LIMIT = 50;

function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const RU_MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];
const EN_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function weekRange(start: string, end: string, en: boolean): string {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  if (ys === ye && ms === me) {
    return en ? `${EN_MONTHS[ms - 1]} ${ds}–${de}, ${ys}` : `${ds}–${de} ${RU_MONTHS_GEN[ms - 1]} ${ys}`;
  }
  return en
    ? `${EN_MONTHS[ms - 1]} ${ds} – ${EN_MONTHS[me - 1]} ${de}, ${ye}`
    : `${ds} ${RU_MONTHS_GEN[ms - 1]} – ${de} ${RU_MONTHS_GEN[me - 1]} ${ye}`;
}

function priceText(ev: EventItem, en: boolean): string {
  const price = ev.price != null ? Number(ev.price) : null;
  if (price != null && price > 0) {
    return `${price} ${(ev.currency || 'usd').toUpperCase()}`;
  }
  if (ev.donation) return en ? 'Donation' : 'Донат';
  if (price === 0) return en ? 'Free' : 'Бесплатно';
  return '';
}

export default function CityWeek({ path }: { path: CityPath }) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith('en');
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  // «Сегодня» — локальная дата города из маршрута (не UTC браузера):
  // окно недели [cityToday; +6] совпадает с пре-рендером.
  const today = cityTodayIso(path);

  useEffect(() => {
    let alive = true;
    getApi()
      .listEvents(path)
      .then((list) => {
        if (alive) setEvents(list);
      })
      .catch(() => {
        if (alive) setEvents([]);
      });
    return () => {
      alive = false;
    };
  }, [path]);

  const { full, list, total } = useMemo(() => {
    if (!events) return { full: [] as EventItem[], list: [] as EventItem[], total: 0 };
    const start = today;
    const end = addDaysIso(start, 6);
    const all = events
      .filter((ev) => {
        const inCity =
          path === 'cyprus' ? isCyprusCity(ev.city) : cityPath(ev.city) === path;
        if (!inCity) return false;
        const next = nextOccurrenceDate(ev, start);
        if (!next || next < start || next > end) return false;
        if (en && !(ev.title_en || ev.source_lang === 'en')) return false;
        return true;
      })
      .sort((a, b) => {
        const da = String(nextOccurrenceDate(a, start));
        const db = String(nextOccurrenceDate(b, start));
        return da.localeCompare(db) || String(a.id).localeCompare(String(b.id));
      });
    // total — сколько событий в окне недели ВСЕГО (до среза): число в intro,
    // FAQ, description и «Остальные N из M» (как на месячных).
    return { full: all, list: all.slice(0, WEEK_LIST_LIMIT), total: all.length };
  }, [events, path, en, today]);

  useEffect(() => {
    let alive = true;
    getApi()
      .getCategories()
      .then((items) => {
        if (alive) setCategories(items);
      })
      .catch(() => {
        /* категорий нет — строка «По категориям» просто не показывается */
      });
    return () => {
      alive = false;
    };
  }, []);

  const hasEn = useMemo(() => {
    if (!events) return false;
    const start = today;
    const end = addDaysIso(start, 6);
    return (
      events.filter((ev) => {
        const inCity =
          path === 'cyprus' ? isCyprusCity(ev.city) : cityPath(ev.city) === path;
        if (!inCity) return false;
        const next = nextOccurrenceDate(ev, start);
        return Boolean(next) && next >= start && next <= end && Boolean(ev.title_en || ev.source_lang === 'en');
      }).length >= WEEK_MIN_EVENTS
    );
  }, [events, path, today]);

  const applyMeta = useCallback(() => {
    if (!events) return;
    applyWeekMeta(
      path,
      en ? 'en' : 'ru',
      total,
      today,
      addDaysIso(today, 6),
      hasEn,
    );
  }, [events, total, path, en, hasEn, today]);

  useEffect(() => {
    applyMeta();
  }, [applyMeta]);

  if (!events) {
    return (
      <div className="flex min-h-screen flex-col bg-white">
        <Header />
        <main className="mx-auto w-full max-w-2xl flex-1 p-4" />
      </div>
    );
  }
  if (total < WEEK_MIN_EVENTS) return <NotFound />;

  const loc = en ? CITY_NAME_BY_PATH[path] : CITY_NAME_RU_LOCATIVE[path];
  const locRu = cityLocativeRu(path === 'cyprus' ? 'Кипр' : path);
  const range = weekRange(today, addDaysIso(today, 6), en);
  const hubHref = `${en ? '/en' : ''}/${path}/`;
  // Факты интро считаем по ПОЛНОМУ списку окна (как weekFacts в пре-рендере):
  // площадки, бесплатные и категории — до среза до WEEK_LIST_LIMIT.
  const venues: string[] = [];
  for (const ev of full) {
    const short = String(placeLabel(ev.address, ev.city, en ? 'en' : 'ru') || '').split(',')[0].trim();
    if (short && !venues.includes(short)) venues.push(short);
    if (venues.length >= 4) break;
  }
  const free = full.filter((ev) => ev.price != null && Number(ev.price) === 0).length;
  const catById = new Map(categories.map((c) => [c.id, c]));
  const catNames = [...new Set(full.map((ev) => ev.category_id).filter(Boolean))]
    .map((id) => {
      const cat = catById.get(id);
      return cat ? (en ? cat.name_en || cat.name_ru : cat.name_ru) : null;
    })
    .filter(Boolean)
    .slice(0, 4) as string[];
  const truncated = total > list.length;
  const introParts: string[] = [];
  introParts.push(
    truncated
      ? en
        ? `Showing the ${list.length} nearest of ${total} events this week: concerts, meetups, workshops and parties with dates, venues and prices.`
        : `Показаны ${list.length} ближайших из ${total} событий недели: концерты, встречи, мастер-классы и вечеринки с датами, площадками и ценами.`
      : en
        ? `${list.length} events are on in ${loc} from ${range}: concerts, meetups, workshops and parties with dates, venues and prices.`
        : `${list.length} событий проходит ${locRu || loc} с ${range}: концерты, встречи, мастер-классы и вечеринки с датами, площадками и ценами.`,
  );
  if (venues.length) {
    introParts.push(en ? `Venues include ${venues.join(', ')}.` : `Площадки недели: ${venues.join(', ')}.`);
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
    introParts.push(en ? `By category: ${catNames.join(', ')}.` : `По категориям: ${catNames.join(', ')}.`);
  }
  introParts.push(
    en
      ? 'The list updates every day: open the map to see what is happening today and filter by date.'
      : 'Список обновляется каждый день: откройте карту, чтобы увидеть, что происходит сегодня, и отфильтровать по дате.',
  );
  const intro = introParts.join(' ');
  // FAQ — зеркало статики (weekPageHtml): при total > 50 честно говорим
  // «Показаны 50 ближайших из N: остальные события недели — на карте города».
  const faq: [string, string][] = en
    ? [
        [
          `What is there to do in ${loc} this week?`,
          `${total} events from ${range}: ${catNames.join(', ') || 'concerts, meetups and workshops'}. ${
            truncated
              ? `Showing the ${list.length} nearest of ${total}: the rest of the week's events are on the city map.`
              : 'The full list with dates and venues is on this page.'
          }`,
        ],
        [
          'Are there free events?',
          free > 0
            ? `Yes, ${free} of ${total} events are free to attend.`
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
          `${total} событий с ${range}: ${catNames.join(', ') || 'концерты, встречи и мастер-классы'}. ${
            truncated
              ? `Показаны ${list.length} ближайших из ${total}: остальные события недели — на карте города.`
              : 'Полный список с датами и площадками — на этой странице.'
          }`,
        ],
        [
          'Есть ли бесплатные события?',
          free > 0
            ? `Да, ${free} из ${total} событий — бесплатные.`
            : 'Все события недели по билетам; цена указана в карточке.',
        ],
        [
          'Как найти событие на конкретную дату?',
          'Откройте карту и воспользуйтесь фильтром по дате — тот же список есть на странице города и в карточках событий.',
        ],
      ];

  return (
    <div className="flex min-h-screen flex-col bg-white">
      <Header />
      <main className="mx-auto w-full max-w-2xl flex-1 p-4">
        <nav aria-label={en ? 'Breadcrumbs' : 'Хлебные крошки'} className="text-sm text-gray-500">
          <p>
            <a href={en ? '/en/' : '/'} className="underline">
              {en ? 'Home' : 'Главная'}
            </a>
            {' › '}
            <a href={hubHref} className="underline">
              {loc}
            </a>
            {' › '}
            <span>{en ? 'This week' : 'На этой неделе'}</span>
          </p>
        </nav>
        <h1 className="mt-4 text-2xl font-semibold text-gray-900">
          {en ? `Events in ${loc} this week` : `События ${locRu || loc} на этой неделе`}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-gray-700">{intro}</p>
        <h2 className="mt-5 text-base font-semibold text-gray-900">
          {en ? `Events ${range}` : `События ${range}`}
        </h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-gray-700">
          {list.map((ev) => {
            const date = String(nextOccurrenceDate(ev, today));
            const href = eventPageHref(ev, en ? 'en' : 'ru') || '#';
            const name = en
              ? ev.title_en || ev.title || ev.title_ru || ''
              : ev.title_ru || ev.title || ev.title_en || '';
            const place = placeLabel(ev.address, ev.city, en ? 'en' : 'ru');
            const price = priceText(ev, en);
            return (
              <li key={ev.id}>
                <time dateTime={date}>{en ? enDate(date) : ruDate(date)}</time>
                {' — '}
                <a href={href} className="underline">
                  {name}
                </a>
                {place ? ` — ${place}` : ''}
                {price ? ` — ${price}` : ''}
              </li>
            );
          })}
        </ul>
        {truncated && (
          <p className="seo-week-more mt-3 text-sm text-gray-700">
            {en
              ? `The remaining ${total - list.length} of ${total} events are on the city map: `
              : `Остальные ${total - list.length} из ${total} событий — на карте города: `}
            <a href={hubHref} className="underline">
              {en ? `all events in ${loc}` : `все события ${loc}`}
            </a>
          </p>
        )}
        <p className="mt-5 text-sm">
          <a href={hubHref} className="underline">
            {en ? `All events in ${loc}` : `Все события ${locRu || loc}`}
          </a>
        </p>
        <section className="mt-6 space-y-2 text-sm text-gray-700">
          {faq.map(([q, a]) => (
            <details key={q} className="rounded border border-gray-200 p-3">
              <summary className="cursor-pointer font-medium">{q}</summary>
              <p className="mt-2">{a}</p>
            </details>
          ))}
        </section>
      </main>
    </div>
  );
}
