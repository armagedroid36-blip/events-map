// Юнит: диапазон дат «5-8 января» / «5-8.01» даёт НАЧАЛО, и ветка «число+месяц» не перебивает «#дата:».
import { parseDate } from './collect-tg.mjs';

const cases = [
  ['кейс 1932: ярлык 05.01 + строка «5-8 января»', '#дата: 05.01\n🗓 5-8 января\nКаникулы не по сценарию'],
  ['диапазон словом без ярлыка', '🗓 5-8 января\nЛагерь в Хойане'],
  ['диапазон с тире', 'Даты: 5 – 8 января'],
  ['диапазон точечный', 'Даты: 5-8.01\nЛагерь'],
  ['одиночная дата словом', '21 января концерт'],
];

const now = new Date();
const y = now.getFullYear();
for (const [name, text] of cases) {
  const r = parseDate(text);
  console.log(name, '->', r ? r.date : null);
}

// ожидания для января 2027 (запуск 01.01.2027)
const exp = [
  [`${y}-01-05`], [`${y}-01-05`], [`${y}-01-05`], [`${y}-01-05`], [`${y}-01-21`],
];
let pass = 0;
cases.forEach(([name, text], i) => {
  const r = parseDate(text);
  const got = r ? r.date : null;
  if (got === exp[i][0]) { pass++; console.log('OK  ', name); }
  else console.log('FAIL', name, 'got', got, 'want', exp[i][0]);
});
console.log(`ИТОГ ${pass}/${cases.length}`);
