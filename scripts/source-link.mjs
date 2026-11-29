// Ссылка «Источник / Билеты» для статических SEO-страниц события.
//
// Зачем: у пререндеренных страниц события (/event/<uuid>/<slug>/) не было ни
// одной исходящей ссылки — посетитель и поисковик не видели путь к источнику
// или билетам, хотя у живой карточки в SPA кнопка есть (EventCard берёт
// events.website). Причина — в снимке витрины поля website не было: RPC
// list_active_event_cards отдавал 22 колонки без него (см. миграцию
// 20261129_list_active_event_cards_website.sql).
//
// Модуль намеренно без побочных эффектов и без зависимостей: seo-prerender.mjs
// при импорте сам себя запускает (main() в конце), поэтому тестируемая функция
// живёт здесь.

/** Допустимый адрес источника: только http(s), без пробелов/кавычек/угловых
 *  скобок (иначе esc() не спасёт от инъекции в href). Всё прочее — пусто. */
export function sanitizeWebsite(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(raw)) return '';
  return raw;
}

/** Абзац со ссылкой на источник. Пустая строка, если адреса нет или он
 *  небезопасен: тогда блок в HTML не появляется вовсе (никакого «пустого»
 *  анкера и никаких rel-заглушек). */
export function sourceLinkHtml(ev, lang = 'ru') {
  const href = sanitizeWebsite(ev && ev.website);
  if (!href) return '';
  const label = lang === 'en' ? 'Source / Tickets' : 'Источник / Билеты';
  return (
    `  <p class="event-source"><a href="${escAttr(href)}" rel="noopener nofollow" target="_blank">` +
    `${label}</a></p>`
  );
}

/** Минимальное экранирование для значения атрибута. Собственная копия, чтобы
 *  модуль оставался независимым от кругового импорта с seo-prerender. */
function escAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
