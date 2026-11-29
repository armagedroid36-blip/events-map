/**
 * Приёмка правила 1154: исторический URL события, которого НЕТ в сборке,
 * получает страницу-алиас 200 с canonical на городской хаб (иначе 404 —
 * класс «GSC-адреса архивных вечеров Savaya Bali»).
 *
 * Проверки не требуют базы: функция вынимается из src seo-prerender.mjs
 * (импорт модуля зовёт main() и требует ключей), поэтому — текстовый разбор
 * двух кусков: константа приоритетов и сама функция. Контроль CASES обязателен:
 * без него «0 дефектов» — не результат.
 *
 * Запуск: node scripts/dot-1154-orphan-hub-check.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'scripts/seo-prerender.mjs'), 'utf8');

const keysSrc = src.match(/const ORPHAN_HUB_KEYS = \[[\s\S]*?\n\];/)?.[0];
const fnSrc = src.match(/function orphanHubFromSlug\(slug\) \{[\s\S]*?\n\}/)?.[0];
if (!keysSrc || !fnSrc) {
  console.error('НЕ НАЙДЕНЫ куски кода (ORPHAN_HUB_KEYS / orphanHubFromSlug) — правило не подключено');
  process.exit(1);
}
const orphanHubFromSlug = new Function(`${keysSrc}\n${fnSrc}\nreturn orphanHubFromSlug;`)();

const CASES = [
  // 9 живых 404 из замера 1153 (все — Savaya Bali) → bali
  ['savaya-friday-at-savaya-bali', 'bali'],
  ['savaya-tuesday-at-savaya-bali', 'bali'],
  ['savaya-wednesday-at-savaya-bali', 'bali'],
  ['savaya-thursday-at-savaya-bali', 'bali'],
  ['vintage-culture-at-savaya-bali', 'bali'],
  ['elvis-guetta-at-savaya-bali', 'bali'],
  ['carl-cox-nic-fanciulli-prospa-at-savaya-bali', 'bali'],
  ['lee-burridge-at-savaya-bali', 'bali'],
  // прочие направления
  ['techno-night-da-nang-2026', 'da-nang'],
  ['beach-party-nha-trang', 'nha-trang'],
  ['party-at-protaras', 'cyprus'],
  ['concert-in-limassol', 'limassol'],
  ['exhibition-nicosia-2026', 'nicosia'],
  ['festival-paphos', 'paphos'],
  ['workshop-in-ubud', 'bali'],
  // обязаны молчать: в слаге нет направления
  ['patrick-mason', ''],
  ['giol-assia', ''],
  ['special-guest', ''],
  ['galaxy-of-talents-2026-2027-02-06', ''],
  ['savaya-wednesday-september-16', ''],
  // «дали» без разделителя не считается Bali («dalian»)
  ['dalian-jazz-night', ''],
];

let bad = 0;
for (const [slug, want] of CASES) {
  const got = orphanHubFromSlug(slug);
  if (got !== want) {
    bad += 1;
    console.log(`FAIL ${slug}: ждали «${want}», получили «${got}»`);
  }
}
console.log(`CASES: ${CASES.length - bad}/${CASES.length}`);

// Сколько адресов из выгрузки GSC получит страницу вместо 404
let total = 0;
let covered = 0;
const hubs = new Map();
const uncovered = [];
for (const line of readFileSync(join(ROOT, 'scripts/data/gsc-404-urls.txt'), 'utf8').split('\n')) {
  const m = /\/event\/[0-9a-fA-F-]{36}\/([^/]+)\/?\s*$/.exec(line.trim());
  if (!m) continue;
  total += 1;
  const hub = orphanHubFromSlug(m[1]);
  if (hub) {
    covered += 1;
    hubs.set(hub, (hubs.get(hub) ?? 0) + 1);
  } else if (uncovered.length < 10) uncovered.push(m[1]);
}
console.log(`GSC-URL событий: ${total}, направление распознано у ${covered}, без направления ${total - covered}`);
console.log(`по хабам: ${[...hubs.entries()].map(([h, n]) => `${h} ${n}`).join(', ')}`);
console.log(`без хаба (примеры): ${uncovered.join(', ')}`);
process.exit(bad ? 1 : 0);
