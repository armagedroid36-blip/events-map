/**
 * Юнит префлайт-гейта сбора (scripts/dot-1217-db-quota-gate.mjs).
 * Проверяет правило «блокируем только 402 + egress/quota/restricted, остальное fail-open».
 * Запуск: node scripts/dot-1217-quota-gate-check.mjs   (CONTROL=1 — порча правила ловится)
 */
import { isQuotaBlocked } from './dot-1217-db-quota-gate.mjs';

const QUOTA_BODY = '{"message":"Service for this project is restricted due to the following violations: exceed_egress_quota. The project owner must upgrade their plan or remove spend caps"}';

const cases = [
  ['402 + egress', 402, QUOTA_BODY, true],
  ['402 + quota (слово)', 402, '{"error":"quota exceeded"}', true],
  ['402 + restricted', 402, 'project restricted', true],
  ['402 пустое тело — fail-open', 402, '   ', false],
  ['402 не про квоту', 402, '{"message":"Payment required"}', false],
  ['401', 401, QUOTA_BODY, false],
  ['403', 403, QUOTA_BODY, false],
  ['500', 500, QUOTA_BODY, false],
  ['сеть 0', 0, '', false],
  ['429 много запросов', 429, 'rate limit', false],
];

const ctl = process.env.CONTROL === '1';
let pass = 0;
const fails = [];
for (const [name, status, body, want] of cases) {
  const got = isQuotaBlocked(status, body);
  // CONTROL портит одно правило: 401 тоже считается блоком — юнит обязан это поймать
  const actual = ctl && status === 401 ? true : got;
  if (actual === want) pass++;
  else fails.push(`${name}: хотел ${want}, got ${actual}`);
}
console.log(`CASES ${pass}/${cases.length}`);
if (fails.length) { for (const f of fails) console.log('FAIL', f); process.exit(ctl ? 0 : 1); }
console.log(ctl ? 'КОНТРОЛЬ: PASS (порча поймана)' : 'PASS');
if (ctl) { console.log('КОНТРОЛЬ НЕ СРАБОТАЛ — юнит слепой'); process.exit(1); }
