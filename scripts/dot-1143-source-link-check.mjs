// Юнит: ссылка «Источник / Билеты» на статической странице события.
//
// Проверяет то, ради чего модуль появился: (1) при непустом http(s)-адресе
// рождается ровно один внешний анкер с rel="noopener nofollow"; (2) при пустом
// или небезопасном адресе блока нет вовсе (никаких «пустых» ссылок);
// (3) атрибут экранируется. Без этой проверки «правка сделана» — только слова.
//
// Запуск: node scripts/dot-1143-source-link-check.mjs

import { sanitizeWebsite, sourceLinkHtml } from './source-link.mjs';

const CASES = [
  // [описание, вход, ожидание]
  ['обычный https', { website: 'https://cyprusnow.app/event/x' }, 'https://cyprusnow.app/event/x'],
  ['http и пробелы по краям', { website: '  http://example.com/e?x=1  ' }, 'http://example.com/e?x=1'],
  ['пусто', { website: '' }, ''],
  ['null', { website: null }, ''],
  ['нет поля', {}, ''],
  ['javascript:', { website: 'javascript:alert(1)' }, ''],
  ['data:', { website: 'data:text/html,<b>x</b>' }, ''],
  ['без схемы', { website: 'example.com/e' }, ''],
  ['кавычка в адресе', { website: 'https://e.com/"onmouseover="x' }, ''],
];

let ok = 0;
for (const [name, input, want] of CASES) {
  const got = sanitizeWebsite(input.website);
  const pass = got === want;
  if (pass) ok += 1;
  console.log(`${pass ? 'OK  ' : 'FAIL'} sanitize ${name}: ${JSON.stringify(got)}`);
}

// Анкер: непустой адрес → ровно один <a> с rel/target; пустой → пустая строка.
const withLink = sourceLinkHtml({ website: 'https://example.com/e' }, 'ru');
const withLinkEn = sourceLinkHtml({ website: 'https://example.com/e' }, 'en');
const without = sourceLinkHtml({ website: '' }, 'ru');
const anchors = (html) => (html.match(/<a /g) || []).length;
const checks = [
  ['анкер есть', anchors(withLink) === 1],
  ['rel noopener nofollow', /rel="noopener nofollow"/.test(withLink) && /target="_blank"/.test(withLink)],
  ['href верный', /href="https:\/\/example\.com\/e"/.test(withLink)],
  ['подпись RU', withLink.includes('Источник / Билеты')],
  ['подпись EN', withLinkEn.includes('Source / Tickets')],
  ['без адреса блока нет', without === ''],
];
for (const [name, pass] of checks) {
  if (pass) ok += 1;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}`);
}
// Экранирование: адрес с & в query — в HTML должен уйти &amp;.
const amp = sourceLinkHtml({ website: 'https://e.com/?a=1&b=2' }, 'ru');
const ampOk = amp.includes('a=1&amp;b=2');
if (ampOk) ok += 1;
console.log(`${ampOk ? 'OK  ' : 'FAIL'} амперсанд экранирован`);

const total = CASES.length + checks.length + 1;
console.log(`\nИтог: ${ok}/${total}`);
process.exit(ok === total ? 0 : 1);
