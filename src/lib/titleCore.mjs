/**
 * Общие правила заголовков событийных страниц и ключа дубля.
 *
 * Один модуль на две стороны: scripts/seo-prerender.mjs (статика) и
 * src/lib/seo.ts (SPA при гидратации). Раньше формулы были продублированы, и
 * любая правка в одном месте расходила head статики с DOM после гидратации.
 *
 * Чистка текста (HTML-теги, сущности) остаётся у вызывающего: здесь только
 * арифметика бюджета и нормализация ключа.
 */

/** Потолок обычного title (дата · город + название). */
export const EVENT_TITLE_MAX = 65;
/** Минимум, который оставляем от названия даже при длинном хвосте. */
export const EVENT_TITLE_MIN_NAME = 20;
/** Потолок title, пересобранного из-за коллизии (с суффиксом-различителем). */
export const EVENT_TITLE_HARD_MAX = 70;

/** Обрезка по границе слова: как snippet() в пре-рендере и SPA. */
export function snippetCore(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= max) return clean;
  let end = Math.max(1, max);
  // не разрываем суррогатную пару (эмодзи/редкие иероглифы)
  if (end > 0) {
    const code = clean.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  const cut = clean.slice(0, end);
  const space = cut.lastIndexOf(' ');
  const head = (space > max * 0.6 ? cut.slice(0, space) : cut)
    .replace(/[\s,.;:—–-]+$/, '')
    .trim();
  return `${head}…`;
}

/**
 * Ключ названия для дедупа копий (НЕ для отображения).
 *
 * Отличия от normTitleKey: пунктуация и регистр не создают «разных» событий.
 *  - lowercase и ё→е;
 *  - «&» → «and» (Road Race & Fun Run == Road Race and Fun Run);
 *  - тире/дефисы → пробел (Exhibit - A == Exhibit A);
 *  - всё, кроме букв/цифр/пробелов, выброшено;
 *  - известные сокращения развёрнуты (GenX == Generation X), иначе пара
 *    «…for Generation X and Baby Boomers» / «…for GenX & Baby Boomers»
 *    остаётся двумя копиями одного события.
 */
const TITLE_ABBREV = [[/\bgenx\b/g, 'generation x']];

export function dedupeTitleKey(value) {
  let s = String(value ?? '').toLowerCase().replace(/ё/g, 'е');
  s = s.replace(/&/g, ' and ');
  for (const [re, to] of TITLE_ABBREV) s = s.replace(re, to);
  s = s.replace(/[–—−-]/g, ' ');
  s = s.replace(/[^\p{L}\p{N}\s]/gu, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Город в хвосте title для ПРЕЖНЕЙ формулы (когда dateShort пуст): если на
 * название остаётся меньше 40 знаков, берём короткую подпись города («Бали»
 * вместо «Печату (Улувату), Bali»). Нужна только ветке обратной совместимости:
 * при переданной короткой дате работает каскад eventTitleCore, где город
 * сокращается отдельным шагом. Название при этом режется последним.
 */
export function resolveTitleCity(date, city, cityShort) {
  const tail = [date, city].filter(Boolean).join(' · ');
  if (!tail) return city;
  const budget = Math.max(EVENT_TITLE_MIN_NAME, EVENT_TITLE_MAX - tail.length - 4);
  if (budget < 40 && cityShort) return cityShort;
  return city;
}

/** Хвосты title по каскаду: полная дата · город → короткая дата · город →
 *  короткая дата · короткий город → короткая дата без города. */
function tailCandidates(date, city, cityShort, dateShort) {
  const out = [];
  const push = (d, c) => {
    const tail = [d, c].filter(Boolean).join(' · ');
    if (tail && !out.includes(tail)) out.push(tail);
  };
  push(date, city);
  push(dateShort, city);
  push(dateShort, cityShort);
  push(dateShort, '');
  return out;
}

/**
 * Заголовок «название — хвост».
 *
 * При переданной короткой дате (dateShort) работает каскад: название
 * сохраняется ЦЕЛИКОМ, пока влезает в EVENT_TITLE_MAX, а сжимается хвост —
 * сначала дата, потом город, и только на последнем шаге название. Порядок:
 *   1) полная дата · город;
 *   2) короткая дата · город;
 *   3) короткая дата · короткий город (cityShort);
 *   4) короткая дата без города (город остаётся в description/крошке/JSON-LD);
 *   5) название режется до бюджета max(MIN_NAME, 65 − хвост − 4) при короткой
 *      дате без города.
 * Без dateShort результат прежний, байт-в-байт (обратная совместимость).
 */
export function eventTitleCore(name, date, city, lang = 'ru', cityShort = '', dateShort = '') {
  const cleanName =
    String(name ?? '').replace(/\s+/g, ' ').trim() || (lang === 'en' ? 'Event' : 'Событие');
  if (!dateShort) {
    const cityUsed = resolveTitleCity(date, city, cityShort);
    const tail = [date, cityUsed].filter(Boolean).join(' · ');
    if (!tail) return snippetCore(cleanName, EVENT_TITLE_MAX);
    const budget = Math.max(EVENT_TITLE_MIN_NAME, EVENT_TITLE_MAX - tail.length - 4);
    return `${snippetCore(cleanName, budget)} — ${tail}`;
  }
  for (const tail of tailCandidates(date, city, cityShort, dateShort)) {
    if (cleanName.length + 3 + tail.length <= EVENT_TITLE_MAX) return `${cleanName} — ${tail}`;
  }
  const tail = dateShort;
  const budget = Math.max(EVENT_TITLE_MIN_NAME, EVENT_TITLE_MAX - tail.length - 4);
  return `${snippetCore(cleanName, budget)} — ${tail}`;
}

/**
 * Title для страницы, попавшей в коллизию: та же логика (при dateShort —
 * тем же каскадом), плюс суффикс (« · 16:30», « · Attikon»), а название
 * подрезается так, чтобы итог не выше EVENT_TITLE_HARD_MAX (70).
 */
export function eventTitleWithSuffix(
  name,
  date,
  city,
  suffix,
  lang = 'ru',
  cityShort = '',
  dateShort = '',
) {
  const cleanName =
    String(name ?? '').replace(/\s+/g, ' ').trim() || (lang === 'en' ? 'Event' : 'Событие');
  const rawSuf = String(suffix ?? '');
  if (!dateShort) {
    const tail = [date, city].filter(Boolean).join(' · ');
    if (!tail) return snippetCore(`${cleanName}${rawSuf}`, EVENT_TITLE_HARD_MAX);
    // Суффикс тоже подчиняется потолку: название не может уйти ниже минимума.
    const maxSuffix = Math.max(0, EVENT_TITLE_HARD_MAX - tail.length - 3 - EVENT_TITLE_MIN_NAME - 1);
    const suf = rawSuf.length > maxSuffix ? rawSuf.slice(0, maxSuffix) : rawSuf;
    const budget = Math.max(
      EVENT_TITLE_MIN_NAME,
      EVENT_TITLE_HARD_MAX - tail.length - suf.length - 4,
    );
    return `${snippetCore(cleanName, budget)} — ${tail}${suf}`;
  }
  const tails = tailCandidates(date, city, cityShort, dateShort);
  const maxSuffix = Math.max(
    0,
    EVENT_TITLE_HARD_MAX - dateShort.length - 3 - EVENT_TITLE_MIN_NAME - 1,
  );
  const suf = rawSuf.length > maxSuffix ? rawSuf.slice(0, maxSuffix) : rawSuf;
  for (const tail of tails) {
    if (cleanName.length + 3 + tail.length + suf.length <= EVENT_TITLE_HARD_MAX) {
      return `${cleanName} — ${tail}${suf}`;
    }
  }
  const tail = dateShort;
  const budget = Math.max(
    EVENT_TITLE_MIN_NAME,
    EVENT_TITLE_HARD_MAX - tail.length - suf.length - 4,
  );
  return `${snippetCore(cleanName, budget)} — ${tail}${suf}`;
}

/** Первые 2–3 слова адреса площадки, не длиннее 18 знаков (для суффикса). */
export function venueShort(address) {
  const first = String(address ?? '').split(',')[0].trim();
  if (!first) return '';
  const words = first.split(/\s+/).filter(Boolean);
  let out = '';
  for (const w of words.slice(0, 3)) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > 18) break;
    out = next;
  }
  return out || first.slice(0, 18).trim();
}

/** Нормализованные слова названия (для суффикса-различителя). */
function titleWords(name) {
  return dedupeTitleKey(name).split(' ').filter(Boolean);
}

/** Первое слово, которым название отличается от общего префикса группы. */
function distinctWord(names) {
  const lists = names.map(titleWords);
  if (lists.length < 2) return '';
  let prefix = lists[0].length;
  for (const list of lists.slice(1)) {
    let i = 0;
    while (i < prefix && i < list.length && list[i] === lists[0][i]) i += 1;
    prefix = i;
  }
  return lists.map((l) => l[prefix] ?? '').find((w) => w) ?? '';
}

/**
 * Пост-проход уникальности title.
 *
 * records: [{ id, lang, name, date, dateShort, city, cityShort?, time, venue,
 *            title, indexable, meta }]
 * dateShort — короткая дата («5 сен 2026» / «Sep 5, 2026»): при ней и обычный
 * title, и суффикс-страницы строятся каскадом eventTitleCore. Пустая — прежнее
 * поведение.
 * Меняет record.title у страниц, попавших в коллизию, и возвращает их список.
 * Первая страница группы (меньший id) остаётся с обычным title — суффикс
 * получают только остальные, чтобы 3 000+ заголовков не менялись.
 *
 * Порядок суффиксов детерминированный: время ближайшего вхождения → площадка
 * (первые 2–3 слова адреса) → различающееся слово названия → начало id.
 * Каждый шаг повторно группирует результат, пока коллизий не останется.
 */
export function assignUniqueTitles(records) {
  const indexable = records.filter((r) => r && r.indexable);
  const changed = [];
  const seen = new Set();

  const applySuffix = (rec, suffix) => {
    rec.title = eventTitleWithSuffix(
      rec.name,
      rec.date,
      rec.city,
      suffix,
      rec.lang,
      rec.cityShort || '',
      rec.dateShort || '',
    );
    rec.titleSuffix = suffix;
    if (!seen.has(rec)) {
      seen.add(rec);
      changed.push(rec);
    }
  };

  for (let pass = 0; pass < 4; pass += 1) {
    const groups = new Map();
    for (const r of indexable) {
      const k = `${r.lang}|${r.title}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const collisions = [...groups.values()].filter((g) => g.length > 1);
    if (!collisions.length) break;

    for (const group of collisions) {
      const sorted = [...group].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      // Первый в группе сохраняет исходный title (детерминированно — меньший id).
      const rest = sorted.slice(1);
      const names = sorted.map((r) => r.name);
      const timeSuffix = (r) => (r.time ? ` · ${String(r.time).slice(0, 5)}` : '');
      const venueSuffix = (r) => (r.venue ? ` · ${venueShort(r.venue)}` : '');
      const wordSuffix = (r) => {
        const w = distinctWord(names);
        return w ? ` · ${w.slice(0, 18)}` : '';
      };
      const tiers = [timeSuffix, venueSuffix, wordSuffix, (r) => ` · ${String(r.id).slice(0, 6)}`];
      for (const r of rest) {
        let suffix = '';
        for (const tier of tiers) {
          const s = tier(r);
          if (!s) continue;
          const candidate = eventTitleWithSuffix(
            r.name,
            r.date,
            r.city,
            s,
            r.lang,
            r.cityShort || '',
            r.dateShort || '',
          );
          if (candidate !== r.title && candidate.length <= EVENT_TITLE_HARD_MAX) {
            suffix = s;
            break;
          }
        }
        applySuffix(r, suffix || ` · ${String(r.id).slice(0, 6)}`);
      }
    }
  }
  return changed;
}
