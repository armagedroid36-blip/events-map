// dot-1224: единая очередь «после снятия 402» одной командой.
// Зачем: APPLY-шаги размазаны по 15 файлам и прозе STATE; при снятии квоты их надо
// выполнить В ПОРЯДКЕ и с остановкой на первой ошибке, иначе половина правок теряется.
// Режимы: (по умолчанию) LINT — офлайн-проверка шагов без сети и базы;
//          RUN=1 — последовательное выполнение с остановкой на первой ненулевой ошибке.
// CONTROL=1 — самопроверка LINT: подставляет заведомо отсутствующий файл и обязан упасть.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const STEPS = [
  { name: 'гейт базы (402 → стоп)', file: 'scripts/dot-db-gate.mjs', args: [], env: {} },
  { name: 'пины Бали (8)', file: 'scripts/dot-1178-bali-venue-pin-fix.mjs', args: [], env: { APPLY: '1' } },
  { name: 'пины Чангу/Легиан (5)', file: 'scripts/dot-1179-canggu-legian-pin-fix.mjs', args: [], env: { APPLY: '1' } },
  { name: 'пины Вьетнам по улице (6)', file: 'scripts/dot-1180-vn-venue-pin-fix.mjs', args: [], env: { APPLY: '1' } },
  { name: 'пины Вьетнам по имени (2)', file: 'scripts/dot-1181-vn-venue-name-pin-fix.mjs', args: [], env: { APPLY: '1' } },
  { name: 'валюта vnd (10)', file: 'scripts/dot-1224-currency-vnd-fix.mjs', args: [], env: { APPLY: '1' } },
  { name: 'дубли 1185 (2 копии)', file: 'scripts/dot-1185-dupe-archive.mjs', args: [], env: { APPLY: '1' }, data: 'scripts/data/dot-1185-snapshot-dupe-queue.json' },
  { name: 'очередь dot-1107 (rebuild)', file: 'scripts/dot-1107-apply-queue.mjs', args: [], env: { APPLY: '1' } },
];

const MANUAL = [
  'миграции 20261201a + 20261201b — SQL-редактор Supabase (PAT/Management API в .env нет)',
  'сбор: dispatch collect-events.yml (гейт сам вернёт run=true) — Вьетнам первым, затем Кипр',
  'пересборка снимка: dispatch rebuild-pages.yml — его расписание 05:10Z/17:50Z не совпадает с ручным сбором (до 11 ч старый снимок)',
  'после пересборки: node scripts/dot-1225-snapshot-check.mjs (ожидание: degraded=false, with_description > 0, exit 0)',
  'приёмка beta 1.58 — data/events-full.json degraded=false, with_description > 0',
];

const lint = process.env.CONTROL === '1'
  ? [{ name: 'контрольный отсутствующий шаг', file: 'scripts/dot-0000-control-missing.mjs' }, ...STEPS]
  : STEPS;

let bad = 0;
for (const s of lint) {
  const exists = existsSync(s.file);
  if (!exists) { console.log(`FAIL ${s.name}: нет файла ${s.file}`); bad++; continue; }
  if (s.file.endsWith('.mjs')) {
    const chk = spawnSync(process.execPath, ['--check', s.file], { encoding: 'utf8' });
    if (chk.status !== 0) { console.log(`FAIL ${s.name}: синтаксис — ${(chk.stderr || '').split('\n')[0]}`); bad++; continue; }
  }
  if (s.data && !existsSync(s.data)) { console.log(`FAIL ${s.name}: нет данных ${s.data}`); bad++; continue; }
  if (s.data) JSON.parse(readFileSync(s.data, 'utf8'));
  console.log(`OK   ${s.name} — ${s.file}`);
}
console.log(`\nшагов ${lint.length}, провалов ${bad}`);

if (process.env.CONTROL === '1') {
  console.log(bad === 1 ? 'КОНТРОЛЬ: PASS (отсутствующий файл пойман ровно один)' : `КОНТРОЛЬ: FAIL (провалов ${bad})`);
  process.exit(bad === 1 ? 0 : 2);
}
if (bad > 0) process.exit(1);
if (process.env.RUN !== '1') { console.log('LINT пройден. Выполнение: RUN=1 node --env-file=.env scripts/dot-1224-post-quota-runbook.mjs'); process.exit(0); }

for (const s of STEPS) {
  console.log(`\n=== ${s.name} ===`);
  const r = spawnSync(process.execPath, [s.file, ...s.args], {
    stdio: 'inherit',
    env: { ...process.env, ...s.env },
  });
  if (r.status !== 0) {
    console.log(`\nСТОП на шаге «${s.name}»: код ${r.status}. Разобрать вывод выше, остальные шаги не запускались.`);
    process.exit(1);
  }
}
console.log('\nВсе автошаги выполнены. Ручные шаги:');
for (const m of MANUAL) console.log(` - ${m}`);
