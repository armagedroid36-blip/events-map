/**
 * Декодирование HTML-сущностей в ТЕКСТЕ ДАННЫХ (названия, адреса, описания).
 *
 * Зачем: источники и агрегаторы отдают названия уже с сущностями внутри
 * («Rock &amp; Roll», «Jim&#8217;s Bar»), а витрина потом экранирует их ещё раз.
 * На проде это печаталось буквально: 04.12.2026 на /en/event/001191c4… видно
 * «&amp;», на /event/89d6e890… — «&#8217;» (см. сенсор dot-1255).
 *
 * Правило: текст из базы считается СЫРЫМ текстом; сущности в нём — мусор
 * импорта, поэтому их снимаем до экранирования, а не после.
 * Двойное кодирование («&amp;amp;») снимается циклом (до 3 проходов).
 */

const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  laquo: '\u00ab',
  raquo: '\u00bb',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bdquo: '\u201e',
  sbquo: '\u201a',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  deg: '\u00b0',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  eacute: '\u00e9',
  egrave: '\u00e8',
  agrave: '\u00e0',
  aacute: '\u00e1',
  iacute: '\u00ed',
  oacute: '\u00f3',
  uacute: '\u00fa',
  auml: '\u00e4',
  ouml: '\u00f6',
  uuml: '\u00fc',
  szlig: '\u00df',
  ntilde: '\u00f1',
  ccedil: '\u00e7',
};

const ENTITY_RE = /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;

function decodeOnce(text) {
  return text.replace(ENTITY_RE, (m, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
      // Суррогаты не собираем вручную — fromCodePoint сам их разворачивает.
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    const named = NAMED[body.toLowerCase()];
    return named === undefined ? m : named;
  });
}

/** Снять HTML-сущности из строки данных; не-строки возвращаются как есть. */
export function decodeEntities(value) {
  if (typeof value !== 'string' || value.indexOf('&') === -1) return value;
  let out = value;
  for (let i = 0; i < 3; i += 1) {
    const next = decodeOnce(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Текстовые поля события, которые чистятся от сущностей. */
export const ENTITY_TEXT_FIELDS = [
  'title',
  'title_ru',
  'title_en',
  'address',
  'description',
  'description_ru',
  'description_en',
];

/** Вернуть копию строки события с декодированными текстовыми полями. */
export function decodeEventEntities(row) {
  if (!row || typeof row !== 'object') return row;
  let copy = null;
  for (const key of ENTITY_TEXT_FIELDS) {
    const value = row[key];
    if (typeof value !== 'string' || value.indexOf('&') === -1) continue;
    if (!copy) copy = { ...row };
    copy[key] = decodeEntities(value);
  }
  return copy || row;
}

/** То же для массива строк. */
export function decodeEventEntitiesAll(rows) {
  return Array.isArray(rows) ? rows.map(decodeEventEntities) : rows;
}
