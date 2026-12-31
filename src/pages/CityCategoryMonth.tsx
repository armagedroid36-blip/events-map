// Страница «город × категория × месяц» (батч 1: январь/февраль 2027).
//
// Статику пишет scripts/seo-prerender.mjs (#seo-catmonth-block): крошка
// «Главная › Город › Категория › Месяц», h1 «Вечеринки на Бали в январе 2027»,
// интро из фактов ячейки за месяц, список событий месяца (до 50) с честным
// «Показаны 50 ближайших из N» и «Остальные K из N — на карте города», FAQ.
// Здесь — тот же экран для SPA, чтобы после гидратации не было расхождений.
// Набор — загруженные активные события города; фильтр по категории и окну
// месяца (monthWindow); гейт ≥3 события ячейки (иначе прежняя 404-заглушка).
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Header from '../components/Header';
import NotFound from '../components/NotFound';
import { getApi } from '../lib/api';
import {
  CITY_NAME_BY_PATH,
  CITY_NAME_RU_LOCATIVE,
  cityPath,
} from '../lib/address';
import type { CityPath } from '../lib/address';
import { nextOccurrenceDate } from '../lib/recurrence';
import { eventHasEn, eventPageHref } from '../lib/slug';
import { applyCategoryMonthMeta } from '../lib/seo';
import {
  categoryMonthFaq,
  categoryMonthDescription,
  categoryMonthH1,
  categoryMonthHorizonKeys,
  categoryMonthIntro,
  categoryMonthLabel,
  categoryMonthTitle,
  categoryMonthWindow,
  cellFacts,
  monthGlance,
  shortDay,
  shortText,
  venueOf,
} from '../lib/categoryPages';
import type { CellItem } from '../lib/categoryPages';
import type { Category, EventItem } from '../lib/types';

const CATMONTH_MIN_EVENTS = 3;
const CATMONTH_LIST_LIMIT = 50;
// длина фрагмента описания в строке списка (как в статике)
const CATMONTH_DESC_CHARS = 240;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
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

export default function CityCategoryMonth({
  path,
  categoryId,
  monthKey,
}: {
  path: CityPath;
  categoryId: string;
  monthKey: string;
}) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith('en');
  const lang: 'ru' | 'en' = en ? 'en' : 'ru';
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [categories, setCategories] = useState<Category[] | null>(null);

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
    getApi()
      .getCategories()
      .then((list) => {
        if (alive) setCategories(list);
      })
      .catch(() => {
        if (alive) setCategories([]);
      });
    return () => {
      alive = false;
    };
  }, [path]);

  // items — ВСЕ события ячейки (город × категория) в окне месяца, sorted;
  // list — ближайшие CATMONTH_LIST_LIMIT, total — полное число.
  const { items, list, total, totalEn } = useMemo(() => {
    const empty = { items: [] as CellItem[], list: [] as CellItem[], total: 0, totalEn: 0 };
    const win = categoryMonthWindow(monthKey);
    if (!events || !win) return empty;
    const today = todayIso();
    // Строго по пути города (как buildCategoryCells в пре-рендере): агрегат
    // cyprus — города БЕЗ своей посадочной (Ая-Напа, Фамагуста, Паралимни…).
    const inCity = (ev: EventItem) => cityPath(ev.city) === path;
    const base = events
      .filter((ev) => {
        if (!inCity(ev)) return false;
        if (ev.category_id !== categoryId) return false;
        const d = nextOccurrenceDate(ev, today);
        return Boolean(d) && d >= win.start && d <= win.end;
      })
      .map((ev) => ({ ev, date: String(nextOccurrenceDate(ev, today) ?? '') }))
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.ev.id).localeCompare(String(b.ev.id)));
    const enCount = base.filter(({ ev }) => eventHasEn(ev)).length;
    const all = en ? base.filter(({ ev }) => eventHasEn(ev)) : base;
    return {
      items: all,
      list: all.slice(0, CATMONTH_LIST_LIMIT),
      total: all.length,
      totalEn: enCount,
    };
  }, [events, path, categoryId, en, monthKey]);

  const cat = categories?.find((c) => c.id === categoryId) ?? null;
  const paired = totalEn >= CATMONTH_MIN_EVENTS;

  useEffect(() => {
    if (!cat || !categories) return;
    if (total < CATMONTH_MIN_EVENTS) return;
    const f = cellFacts(items, lang);
    const title = categoryMonthTitle(cat, path, lang, monthKey);
    const description = categoryMonthDescription(cat, path, lang, f, monthKey);
    applyCategoryMonthMeta(path, categoryId, monthKey, lang, title, description, paired);
  }, [cat, categories, items, total, lang, path, categoryId, monthKey, paired]);

  if (!events || !categories) {
    return (
      <div className="flex min-h-screen flex-col bg-white">
        <Header />
        <main className="mx-auto w-full max-w-2xl flex-1 p-4" />
      </div>
    );
  }
  if (!cat || total < CATMONTH_MIN_EVENTS) return <NotFound />;

  const f = cellFacts(items, lang);
  const catName = en ? cat.name_en : cat.name_ru;
  const loc = en ? CITY_NAME_BY_PATH[path] : CITY_NAME_RU_LOCATIVE[path];
  const monthText = categoryMonthLabel(monthKey, lang, en ? 'plain' : 'prep');
  const dates = [...new Set(items.map((i) => i.date).filter(Boolean))].sort();
  const intro = categoryMonthIntro(cat, path, lang, f, monthKey, list.length, total, dates);
  const faq = categoryMonthFaq(cat, path, lang, f, monthKey, dates);
  // «Главное о месяце» — ВСЕМ ячейкам, как в статике catMonthPageHtml.
  const glance = monthGlance(lang, monthKey, items, f, path, categoryId);
  const glanceTitle = en
    ? `${categoryMonthLabel(monthKey, 'en')} at a glance`
    : `Главное о ${categoryMonthLabel(monthKey, 'ru', 'prep')}`;
  const truncated = total > list.length;
  const catHref = `${en ? '/en' : ''}/${path}/${categoryId}/`;
  const hubHref = `${en ? '/en' : ''}/${path}/`;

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
            <a href={catHref} className="underline">
              {catName}
            </a>
            {' › '}
            <span>{categoryMonthLabel(monthKey, lang, en ? 'plain' : 'cap')}</span>
          </p>
        </nav>
        <h1 className="mt-4 text-2xl font-semibold text-gray-900">
          {categoryMonthH1(cat, path, lang, monthKey)}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-gray-700">{intro}</p>
        <h2 className="mt-5 text-base font-semibold text-gray-900">
          {en ? `Events: ${catName}, ${monthText}` : `События: ${catName} в ${monthText}`}
        </h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-gray-700">
          {(() => {
            // Описание — один раз на уникальное событие (как в статике): у повторов
            // серии (одно название несколько раз в месяце, в т.ч. разными id) —
            // только дата/время, название, цена и площадка.
            const descSeen = new Set<string>();
            const seriesSeen = new Set<string>();
            const seriesNorm = (x: string) =>
              String(x ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
            const titleCount = new Map<string, number>();
            for (const { ev: e0 } of list) {
              const t0 = en ? e0.title_en || e0.title || '' : e0.title_ru || e0.title || e0.title_en || '';
              const k0 = seriesNorm(t0);
              if (k0) titleCount.set(k0, (titleCount.get(k0) || 0) + 1);
            }
            // Названия, которые в этой ячейке встречаются и в другом месяце
            // горизонта (crossTitles): описание не печатаем — как в статике
            // catMonthCrossTitles (иначе один фрагмент идёт в двух месяцах).
            const crossTitles = new Set<string>();
            {
              const months = new Map<string, Set<string>>();
              const today0 = todayIso();
              for (const mk0 of categoryMonthHorizonKeys()) {
                const win0 = categoryMonthWindow(mk0);
                if (!win0) continue;
                for (const e0 of events || []) {
                  if (cityPath(e0.city) !== path || e0.category_id !== categoryId) continue;
                  if (en && !eventHasEn(e0)) continue;
                  const d0 = nextOccurrenceDate(e0, today0);
                  if (!d0 || d0 < win0.start || d0 > win0.end) continue;
                  const t0 = en ? e0.title_en || e0.title || '' : e0.title_ru || e0.title || e0.title_en || '';
                  const k0 = seriesNorm(t0);
                  if (!k0) continue;
                  const s0 = months.get(k0) || new Set<string>();
                  s0.add(mk0);
                  months.set(k0, s0);
                }
              }
              for (const [k0, s0] of months) if (s0.size >= 2) crossTitles.add(k0);
            }
            return list.map(({ ev, date }) => {
            const href = eventPageHref(ev, lang) || '#';
            const name =
              en
                ? ev.title_en || ev.title || ev.title_ru || ''
                : ev.title_ru || ev.title || ev.title_en || '';
            const price = priceText(ev, en);
            // Реальные данные события в строке списка (как в статике
            // catMonthPageHtml): площадка и фрагмент описания (240 знаков).
            // Порядок тот же: дата — ссылка — цена — площадка — описание.
            const venue = venueOf(ev, lang);
            const rawDesc = en
              ? ev.description_en || ev.description || ''
              : ev.description_ru || ev.description || '';
            const descKey = shortText(rawDesc, CATMONTH_DESC_CHARS);
            const titleKey = seriesNorm(name);
            const crossMonth = crossTitles.has(titleKey);
            const isSeries = (titleCount.get(titleKey) || 0) >= 2 || crossMonth;
            const seriesRepeat = isSeries && seriesSeen.has(titleKey);
            if (isSeries) seriesSeen.add(titleKey);
            const linkName = name;
            // Описание: у серии внутри месяца — один раз, у повторов и у
            // названий, встречающихся в другом месяце, — никогда (как в статике).
            const firstOccurrence =
              !crossMonth && !seriesRepeat && !descSeen.has(String(ev.id)) && (!descKey || !descSeen.has('t:' + descKey));
            if (firstOccurrence) {
              descSeen.add(String(ev.id));
              if (descKey) descSeen.add('t:' + descKey);
            }
            const descText = firstOccurrence ? descKey : '';
            const startTime = typeof ev.start_time === 'string' ? ev.start_time.slice(0, 5) : '';
            return (
              <li key={ev.id}>
                {seriesRepeat ? (
                  <a href={href} className="underline">
                    <time dateTime={date}>
                      {shortDay(date, lang)}
                      {startTime ? `, ${startTime}` : ''}
                    </time>
                  </a>
                ) : (
                  <>
                    <time dateTime={date}>
                      {shortDay(date, lang)}
                      {startTime ? `, ${startTime}` : ''}
                    </time>
                    {' — '}
                    <a href={href} className="underline">
                      {linkName}
                    </a>
                    {price ? ` — ${price}` : ''}
                  </>
                )}
                {venue ? ` — ${venue}` : ''}
                {!seriesRepeat && descText ? ` — ${descText}` : ''}
              </li>
            );
            });
          })()}
        </ul>
        <h2 className="mt-5 text-base font-semibold text-gray-900">{glanceTitle}</h2>
        <p className="seo-catmonth-glance mt-3 text-sm leading-relaxed text-gray-700">{glance}</p>
        {truncated && (
          <p className="seo-catmonth-more mt-3 text-sm text-gray-700">
            {en
              ? `The remaining ${total - list.length} of ${total} events are on the city map: `
              : `Остальные ${total - list.length} из ${total} событий — на карте города: `}
            <a href={hubHref} className="underline">
              {en ? `all events in ${loc}` : `все события ${loc}`}
            </a>
          </p>
        )}
        <p className="seo-catmonth-links mt-5 text-sm">
          <a href={catHref} className="underline">
            {catName} {loc}
          </a>
          {' · '}
          <a href={`${en ? '/en' : ''}/${path}/${monthKey}/`} className="underline">
            {en ? categoryMonthLabel(monthKey, 'en') : categoryMonthLabel(monthKey, 'ru', 'cap')}
          </a>
          {' · '}
          <a href={hubHref} className="underline">
            {en ? `All events in ${loc}` : `Все события ${loc}`}
          </a>
        </p>
        <section className="seo-catmonth-faq mt-6 space-y-2 text-sm text-gray-700">
          {faq.map((q) => (
            <details key={q.q} className="rounded border border-gray-200 p-3">
              <summary className="cursor-pointer font-medium">{q.q}</summary>
              <p className="mt-2">{q.a}</p>
            </details>
          ))}
        </section>
      </main>
    </div>
  );
}
