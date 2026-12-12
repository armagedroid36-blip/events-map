// Юнит ключа сортировки ленты (запуск 1484): у идущего многодневного события
// (старт в прошлом, конец в будущем) сортировочный ключ = сегодня, а дата на
// карточке остаётся реальным стартом. Тестируется РЕАЛЬНЫЙ src/lib/recurrence.ts:
// файл компилируется tsc в tmp и импортируется как commonjs.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const OUT = join(tmpdir(), 'dot1484ts-unit');
const compiled = join(OUT, 'recurrence.js');
if (!existsSync(compiled)) {
  mkdirSync(OUT, { recursive: true });
  try {
    // tsc запускаем напрямую через node (spawn .cmd на Windows падает EINVAL)
    execFileSync(
      process.execPath,
      ['node_modules/typescript/bin/tsc', '--ignoreConfig', 'src/lib/recurrence.ts',
        '--outDir', OUT, '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck'],
      { stdio: 'pipe' },
    );
  } catch {
    // tsc может вернуть ненулевой код из-за deprecation-предупреждения, но файлы пишет
  }
}
if (!existsSync(compiled)) {
  console.log('FAIL не удалось скомпилировать src/lib/recurrence.ts');
  process.exit(1);
}
const require = createRequire(import.meta.url);
const { upcomingSortKey, nextOccurrenceDate, isFinishedEvent } = require(compiled);

const TODAY = '2026-12-12';
const cases = [
  ['идёт с 26.10 до 31.01 → ключ сегодня',
    { start_date: '2026-10-26', end_date: '2027-01-31' }, TODAY],
  ['идёт с 27.10 до 30.06 → ключ сегодня',
    { start_date: '2026-10-27', end_date: '2027-06-30' }, TODAY],
  ['разовое в будущем → своя дата',
    { start_date: '2026-12-20' }, '2026-12-20'],
  ['разовое сегодня → сегодня',
    { start_date: '2026-12-12' }, TODAY],
  ['завершённое разовое → своя дата (его отсеивает isFinishedEvent)',
    { start_date: '2026-11-01' }, '2026-11-01'],
  ['регулярка не тронута: daily идёт → сегодня',
    { start_date: '2026-10-01', recurrence: { freq: 'daily' } }, TODAY],
  ['регулярка не тронута: weekly Сб, сегодня Сб → сегодня',
    { start_date: '2026-10-03', recurrence: { freq: 'weekly', days: [6] } }, TODAY],
  ['регулярка не тронута: weekly Ср, сегодня Вс → ближайшая среда',
    { start_date: '2026-10-07', recurrence: { freq: 'weekly', days: [3] } }, '2026-12-16'],
  ['регулярка с прошедшим концом (горизонт +90) → будущая среда, не сегодня',
    { start_date: '2026-10-07', end_date: '2026-10-08', recurrence: { freq: 'weekly', days: [3] } }, '2026-12-16'],
  ['идёт, конец ровно сегодня → ключ сегодня',
    { start_date: '2026-11-20', end_date: TODAY }, TODAY],
];

let ok = 0;
for (const [name, ev, want] of cases) {
  const got = upcomingSortKey(ev, TODAY);
  const pass = got === want;
  if (pass) ok++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}: ${got} (ждали ${want})`);
}

// CONTROL: подпись даты не изменилась — nextOccurrenceDate у разового остаётся стартом
const label = nextOccurrenceDate({ start_date: '2026-10-26', end_date: '2027-01-31' }, TODAY);
const ctl1 = label === '2026-10-26';
console.log(`${ctl1 ? 'ok  ' : 'FAIL'} CONTROL подпись даты = реальный старт: ${label}`);
if (ctl1) ok++;

// CONTROL: завершённое разовое по-прежнему отсеивается из ленты
const ctl2 = isFinishedEvent({ start_date: '2026-11-01' }, TODAY) === true
  && isFinishedEvent({ start_date: '2026-10-26', end_date: '2027-01-31' }, TODAY) === false;
console.log(`${ctl2 ? 'ok  ' : 'FAIL'} CONTROL isFinishedEvent: прошедшее true, идущее false`);
if (ctl2) ok++;

const total = cases.length + 2;
console.log(`${ok}/${total} ok`);
process.exit(ok === total ? 0 : 1);
