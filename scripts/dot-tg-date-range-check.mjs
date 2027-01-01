// Юнит: диапазон дат «5-8 января» / «5-8.01» даёт НАЧАЛО, и ветка «число+месяц» не перебивает «#дата:».
// Плюс end_date: явный диапазон дат даёт конец интервала (карточка 3ddbe91c 05–08.01).
import { parseDate } from './collect-tg.mjs';

const cases = [
  ['кейс 1932: ярлык 05.01 + строка «5-8 января»', '#дата: 05.01\n🗓 5-8 января\nКаникулы не по сценарию'],
  ['диапазон словом без ярлыка', '🗓 5-8 января\nЛагерь в Хойане'],
  ['диапазон с тире', 'Даты: 5 – 8 января'],
  ['диапазон точечный', 'Даты: 5-8.01\nЛагерь'],
  ['одиночная дата словом', '21 января концерт'],
  ['диапазон через месяц-конец: 30 января - 2 февраля', '🗓 30 января - 2 февраля\nФестиваль'],
  ['обычная дата без диапазона — end_date пуст', '20 января 19:00 концерт'],
];

const now = new Date();
const y = now.getFullYear();
for (const [name, text] of cases) {
  const r = parseDate(text);
  console.log(name, '->', r ? r.date : null, '| end', r ? r.end_date : null);
}

// ожидания для января 2027 (запуск 01.01.2027): [start, end]
const exp = [
  [`${y}-01-05`, `${y}-01-08`],
  [`${y}-01-05`, `${y}-01-08`],
  [`${y}-01-05`, `${y}-01-08`],
  [`${y}-01-05`, `${y}-01-08`],
  [`${y}-01-21`, null],
  [`${y}-01-30`, `${y}-02-02`],
  [`${y}-01-20`, null],
];
let pass = 0;
cases.forEach(([name, text], i) => {
  const r = parseDate(text);
  const got = r ? r.date : null;
  const gotEnd = r ? (r.end_date ?? null) : null;
  if (got === exp[i][0] && gotEnd === exp[i][1]) { pass++; console.log('OK  ', name); }
  else console.log('FAIL', name, 'got', got, gotEnd, 'want', exp[i][0], exp[i][1]);
});
console.log(`ИТОГ ${pass}/${cases.length}`);
