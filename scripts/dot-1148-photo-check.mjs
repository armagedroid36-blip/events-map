/**
 * Юнит-контроль блока фото события на статической странице (запуск 1148).
 *
 * Проверяет scripts/event-photo.mjs:
 *  - живое фото → ровно один <img> с непустым alt = названием события,
 *    loading="lazy" и decoding="async";
 *  - логотип-фолбэк НЕ рендерится (это не фото события);
 *  - пустое фото / нет названия / опасный URL (js:, data:, кавычки, пробелы,
 *    относительный) → блока нет;
 *  - кавычки и амперсанд в названии экранируются (alt не рвёт разметку).
 *
 * Запуск: node scripts/dot-1148-photo-check.mjs
 */
import { eventPhotoHtml, safePhotoUrl, escAttr } from './event-photo.mjs';

const LOGO = 'https://mypins.site/logo.png';
const PHOTO = 'https://wsrv.nl/?url=https%3A%2F%2Fx.supabase.co%2Fa.jpg&w=800&output=webp';

// [имя кейса, ожидаемое свойство: 'photo' | 'none', функция → html]
const CASES = [
  ['живое фото → img', 'photo', () => eventPhotoHtml('Концерт на Бали', PHOTO, LOGO)],
  ['http-фото тоже живёт', 'photo', () => eventPhotoHtml('Show', 'http://example.com/a.png', LOGO)],
  ['логотип-фолбэк → нет блока', 'none', () => eventPhotoHtml('Концерт', LOGO, LOGO)],
  ['пустое фото → нет блока', 'none', () => eventPhotoHtml('Концерт', '', LOGO)],
  ['null фото → нет блока', 'none', () => eventPhotoHtml('Концерт', null, LOGO)],
  ['нет названия → нет блока', 'none', () => eventPhotoHtml('', PHOTO, LOGO)],
  ['js: URL → нет блока', 'none', () => eventPhotoHtml('X', 'javascript:alert(1)', LOGO)],
  ['data: URL → нет блока', 'none', () => eventPhotoHtml('X', 'data:image/png;base64,AAA', LOGO)],
  ['кавычка в URL → нет блока', 'none', () => eventPhotoHtml('X', 'https://ex.com/a"onerror=1', LOGO)],
  ['относительный URL → нет блока', 'none', () => eventPhotoHtml('X', '/assets/a.png', LOGO)],
  ['кавычки/амперсанд в названии экранируются', 'photo', () =>
    eventPhotoHtml('Rock & "Roll" <live>', PHOTO, LOGO)],
];

function check(name, expect, html) {
  if (expect === 'none') {
    return { name, ok: html === '', detail: html === '' ? 'пусто' : `лишний HTML: ${html.slice(0, 80)}` };
  }
  const imgs = (html.match(/<img /g) || []).length;
  const alt = (html.match(/alt="([^"]*)"/) || [])[1] || '';
  const ok =
    imgs === 1 &&
    alt.trim().length > 0 &&
    /loading="lazy"/.test(html) &&
    /decoding="async"/.test(html) &&
    /class="event-photo"/.test(html);
  return { name, ok, detail: `img=${imgs} alt="${alt.slice(0, 60)}"` };
}

let pass = 0;
const rows = [];
for (const [name, expect, fn] of CASES) {
  let html = '';
  let err = '';
  try {
    html = fn();
  } catch (e) {
    err = String(e && e.message ? e.message : e);
  }
  const r = err ? { name, ok: false, detail: `исключение: ${err}` } : check(name, expect, html);
  rows.push(r);
  if (r.ok) pass += 1;
}

// Дополнительные прямые инварианты хелперов (контроль, что не «зелено по ошибке»)
const extra = [
  ['safePhotoUrl отбрасывает пробел в URL', safePhotoUrl('https://ex.com/a b.png') === ''],
  ['safePhotoUrl возвращает абсолютный href', safePhotoUrl('https://ex.com/a.png') === 'https://ex.com/a.png'],
  ['escAttr экранирует все пять знаков', escAttr(`&<>"'`) === '&amp;&lt;&gt;&quot;&#39;'],
  [
    'alt с кавычками/угловыми полностью экранирован',
    eventPhotoHtml('Rock & "Roll" <live>', PHOTO, LOGO).includes(
      'alt="Rock &amp; &quot;Roll&quot; &lt;live&gt;"',
    ),
  ],
];

for (const [name, ok] of extra) {
  rows.push({ name, ok, detail: ok ? 'ok' : 'провал' });
  if (ok) pass += 1;
}

for (const r of rows) console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name} — ${r.detail}`);
const total = rows.length;
console.log(`\nИтог: ${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
