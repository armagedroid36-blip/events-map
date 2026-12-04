// Текст-заглушка «из одних фактов»: «Venue: X. Address: Y. Start: 15:00» /
// «Место проведения: X. Адрес: Y. Начало: 15:00» (плюс Organizer/Дата/Время).
// Такой текст приходит из кэша/дампа вместо описания события; если его печатать,
// meta description страницы состоит только из адреса и времени (замер 1262:
// 121 карточка из 1411). Одна реализация на пререндер и снимок — чтобы правило
// не разъехалось (юнит scripts/dot-1263-stub-text-check.mjs).
const STUB_HEAD = /^(venue|место проведения)\s*:/i;
const STUB_REST =
  /(^|\.\s+)(address|organizer|start|date|time|адрес|организатор|начало|дата|время)\s*:/i;

export function isFactsPlaceholder(text) {
  const s = String(text ?? '').trim();
  if (!s || !STUB_HEAD.test(s)) return false;
  return STUB_REST.test(s);
}

/** Обнуляет description* у карточек, где лежит заглушка. Возвращает те же карточки. */
export function stripStubDescriptions(cards) {
  let stripped = 0;
  for (const c of Array.isArray(cards) ? cards : []) {
    for (const k of ['description', 'description_ru', 'description_en']) {
      if (isFactsPlaceholder(c?.[k])) {
        c[k] = '';
        if (k === 'description') stripped += 1;
      }
    }
  }
  return { cards, stripped };
}
