/**
 * Юнит-тест каскада заголовков событийных страниц (src/lib/titleCore.mjs).
 *
 * Проверяем политику «название важнее хвоста»: название сохраняется целиком,
 * пока влезает в EVENT_TITLE_MAX; сжимается сначала дата, потом город, и
 * только последним — название. Плюс обратная совместимость: при пустом
 * dateShort результат байт-в-байт прежний.
 *
 * Запуск: npm run test:title
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENT_TITLE_MAX,
  EVENT_TITLE_MIN_NAME,
  EVENT_TITLE_HARD_MAX,
  eventTitleCore,
  eventTitleWithSuffix,
} from '../src/lib/titleCore.mjs';

/** Строка ровно нужной длины: базовое имя + добивка. */
function fit(len, base = 'Название события') {
  const pad = Math.max(0, len - base.length);
  return base + ' ' + 'я'.repeat(Math.max(0, pad - 1));
}

const RU_FULL = '29 ноября 2026';
const RU_SHORT = '29 ноя 2026';
const EN_FULL = 'November 29, 2026';
const EN_SHORT = 'Nov 29, 2026';
const CITY = 'Дананг';
const CITY_LONG = 'Никосия, Кипр';
const CITY_SHORT = 'Никосия';

const hasEllipsis = (s) => s.includes('…');

test('шаг 1: короткое название и полная дата с городом', () => {
  const name = 'Квиз';
  const out = eventTitleCore(name, RU_FULL, CITY, 'ru', CITY, RU_SHORT);
  assert.equal(out, `${name} — ${RU_FULL} · ${CITY}`);
  assert.ok(out.length <= EVENT_TITLE_MAX);
  assert.ok(!hasEllipsis(out));
});

test('шаг 2: полная дата не влезает — сжимается дата, город остаётся', () => {
  // Длина подобрана так, что с полной датой > 65, с короткой — ровно влезает.
  const name = fit(40);
  const full = `${name} — ${RU_FULL} · ${CITY}`;
  const short = `${name} — ${RU_SHORT} · ${CITY}`;
  assert.ok(full.length > EVENT_TITLE_MAX, `полная дата должна не влезать: ${full.length}`);
  assert.ok(short.length <= EVENT_TITLE_MAX, `короткая должна влезать: ${short.length}`);

  const out = eventTitleCore(name, RU_FULL, CITY, 'ru', CITY_SHORT, RU_SHORT);
  assert.equal(out, short);
  assert.ok(!hasEllipsis(out), 'название не должно обрезаться');
  assert.ok(out.includes(CITY), 'город должен сохраниться на шаге 2');
});

test('шаг 3: длинный город заменяется короткой подписью', () => {
  const name = fit(40);
  const withLongCity = `${name} — ${RU_SHORT} · ${CITY_LONG}`;
  const withShortCity = `${name} — ${RU_SHORT} · ${CITY_SHORT}`;
  assert.ok(withLongCity.length > EVENT_TITLE_MAX);
  assert.ok(withShortCity.length <= EVENT_TITLE_MAX);

  const out = eventTitleCore(name, RU_FULL, CITY_LONG, 'ru', CITY_SHORT, RU_SHORT);
  assert.equal(out, withShortCity);
  assert.ok(!hasEllipsis(out));
});

test('шаг 4: город убирается, название целиком', () => {
  // С коротким городом не влезает, а только с датой — влезает.
  const name = fit(45);
  const withCity = `${name} — ${RU_SHORT} · ${CITY_SHORT}`;
  const withoutCity = `${name} — ${RU_SHORT}`;
  assert.ok(withCity.length > EVENT_TITLE_MAX);
  assert.ok(withoutCity.length <= EVENT_TITLE_MAX);

  const out = eventTitleCore(name, RU_FULL, CITY_LONG, 'ru', CITY_SHORT, RU_SHORT);
  assert.equal(out, withoutCity);
  assert.ok(!hasEllipsis(out), 'название должно остаться целым');
  assert.ok(!out.includes(CITY_LONG) && !out.includes(CITY_SHORT));
  assert.ok(out.endsWith(RU_SHORT), 'дата остаётся короткой и без города');
});

test('шаг 5: название режется последним, бюджет не ниже MIN_NAME', () => {
  const name = fit(90);
  const out = eventTitleCore(name, RU_FULL, CITY_LONG, 'ru', CITY_SHORT, RU_SHORT);
  assert.ok(out.length <= EVENT_TITLE_MAX, `длина ${out.length}`);
  assert.ok(hasEllipsis(out), 'длинное название обязано получить многоточие');
  assert.ok(out.endsWith(` — ${RU_SHORT}`), 'хвост — короткая дата без города');

  const namePart = out.slice(0, out.lastIndexOf(' — '));
  assert.ok(
    namePart.length >= EVENT_TITLE_MIN_NAME,
    `остаток названия ${namePart.length} < ${EVENT_TITLE_MIN_NAME}`,
  );
});

test('EN: короткая дата формата «Sep 5, 2026»', () => {
  const name = fit(40, 'Premiere screening of a new travel film');
  const out = eventTitleCore(name, EN_FULL, 'Nha Trang', 'en', 'Nha Trang', EN_SHORT);
  assert.ok(out.endsWith(` — ${EN_SHORT} · Nha Trang`) || out.endsWith(` — ${EN_SHORT}`), out);
  assert.ok(!hasEllipsis(out));
  assert.ok(out.length <= EVENT_TITLE_MAX);
});

test('dateShort пуст: результат байт-в-байт прежний', () => {
  // Прежняя формула (до каскада) — копия для сверки.
  const snippet = (text, max) => {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, Math.max(1, max));
    const space = cut.lastIndexOf(' ');
    const head = (space > max * 0.6 ? cut.slice(0, space) : cut)
      .replace(/[\s,.;:—–-]+$/, '')
      .trim();
    return `${head}…`;
  };
  const legacy = (name, date, city, lang = 'ru', cityShort = '') => {
    const cleanName = String(name ?? '').replace(/\s+/g, ' ').trim() || (lang === 'en' ? 'Event' : 'Событие');
    const tail0 = [date, city].filter(Boolean).join(' · ');
    let cityUsed = city;
    if (tail0) {
      const b = Math.max(EVENT_TITLE_MIN_NAME, EVENT_TITLE_MAX - tail0.length - 4);
      if (b < 40 && cityShort) cityUsed = cityShort;
    }
    const tail = [date, cityUsed].filter(Boolean).join(' · ');
    if (!tail) return snippet(cleanName, EVENT_TITLE_MAX);
    const budget = Math.max(EVENT_TITLE_MIN_NAME, EVENT_TITLE_MAX - tail.length - 4);
    return `${snippet(cleanName, budget)} — ${tail}`;
  };

  const samples = [
    ['Квиз', RU_FULL, CITY, 'ru', CITY_SHORT],
    [fit(120), RU_FULL, CITY_LONG, 'ru', CITY_SHORT],
    ['Premiere', EN_FULL, 'Nha Trang', 'en', 'Nha Trang'],
    [fit(80, 'Очень длинное название события'), '5 сентября 2026', 'Печату (Улувату), Bali', 'ru', 'Бали'],
    ['Событие без города', RU_FULL, '', 'ru', ''],
  ];
  for (const [n, d, c, l, cs] of samples) {
    assert.equal(
      eventTitleCore(n, d, c, l, cs),
      legacy(n, d, c, l, cs),
      `расхождение с прежней формулой для «${String(n).slice(0, 24)}…»`,
    );
    assert.equal(eventTitleCore(n, d, c, l, cs, ''), legacy(n, d, c, l, cs));
  }
});

test('суффикс-различитель: каскад + потолок 70', () => {
  const name = fit(40);
  const out = eventTitleWithSuffix(name, RU_FULL, CITY, ' · 16:30', 'ru', CITY_SHORT, RU_SHORT);
  assert.ok(out.length <= EVENT_TITLE_HARD_MAX, `длина ${out.length}`);
  assert.ok(out.endsWith(' · 16:30'), out);
  assert.ok(out.includes(' — '));

  // Очень длинное название + суффикс: остаток названия не ниже минимума.
  const long = eventTitleWithSuffix(fit(120), RU_FULL, CITY_LONG, ' · Attikon', 'ru', CITY_SHORT, RU_SHORT);
  assert.ok(long.length <= EVENT_TITLE_HARD_MAX, `длина ${long.length}`);
  const namePart = long.slice(0, long.lastIndexOf(' — '));
  assert.ok(namePart.length >= EVENT_TITLE_MIN_NAME, `остаток ${namePart.length}`);
});
