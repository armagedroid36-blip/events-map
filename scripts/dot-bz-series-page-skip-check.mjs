// Юнит 1784: page-skip bz не должен навсегда закрывать страницы-серии (subEvent на разные даты).
// Запуск: DRY_RUN=1 node --env-file=.env scripts/dot-bz-series-page-skip-check.mjs
import { bzSeriesPagesFrom, bzPageSkip } from './collect-cyprus.mjs';

let pass = 0; let fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` -> got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
}

const U3777 = 'https://cyprus.bz/event/3777/grinch-christmas-2026';
const U4203 = 'https://cyprus.bz/ru/event/4203/other';

// 1. серия: одна каноническая страница, две разные даты → страница-серия
const rows = [
  { website: U3777, start_date: '2026-12-13' },
  { website: 'https://cyprus.bz/ru/event/3777/grinch-2026', start_date: '2026-12-26' },
  { website: U4203, start_date: '2027-02-11' },
];
const series = bzSeriesPagesFrom(rows);
check('серия найдена (3777)', series.has('cyprus.bz/event/3777'), true);
check('одиночная страница не серия (4203)', series.has('cyprus.bz/event/4203'), false);

// 2. те же даты дважды — не серия
check('две карточки на ОДНУ дату — не серия',
  bzSeriesPagesFrom([{ website: U3777, start_date: '2026-12-13' }, { website: U3777, start_date: '2026-12-13' }]).size, 0);

// 3. не-bz ссылки игнорируются
check('не-bz website не попадает', bzSeriesPagesFrom([{ website: 'https://cyprusnow.app/event/x', start_date: '2026-12-13' }]).size, 0);
check('пустой список', bzSeriesPagesFrom([]).size, 0);

// 4. skip-логика
const websites = new Set([U3777, U4203]);
const bzPages = new Set(['cyprus.bz/event/3777', 'cyprus.bz/event/4203']);
check('обычная собранная страница — skip', bzPageSkip(U4203, websites, bzPages, new Set()), true);
check('страница-серия в свежей секции — НЕ skip', bzPageSkip(U3777, websites, bzPages, series), false);
check('страница-серия вне свежей секции — skip', bzPageSkip(U3777, websites, bzPages, new Set()), true);
check('новая страница — не skip', bzPageSkip('https://cyprus.bz/event/9999/x', websites, bzPages, series), false);
check('ru-слаг серии тоже НЕ skip', bzPageSkip('https://cyprus.bz/ru/event/3777/grinch', websites, bzPages, series), false);

console.log(`ИТОГ: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
