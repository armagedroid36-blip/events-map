#!/usr/bin/env node
/**
 * Префлайт-гейт сбора: пропускать прогон, если база ограничена по трафику (402 egress/quota).
 *
 * Зачем: локальный сторож (collect-watchdog.py) уже не диспатчит под 402, но расписание
 * GitHub извне не загейтить — каждый слот падает на первом чтении базы и даёт красный запуск
 * (в последних 100 запусков: 19 failure у Collect events). Гейт первым шагом воркфлоу
 * превращает такой слот в «пропущено» вместо красного.
 *
 * Правила:
 *  - блокируем ТОЛЬКО 402 со словом egress/quota/restricted в теле;
 *  - пустое тело 402, 401, 403, 5xx, сеть/таймаут — fail-open (сбор идёт, как раньше),
 *    иначе сетевой сбой выключил бы сбор навсегда;
 *  - exit code всегда 0: результат передаётся через GITHUB_OUTPUT (run=true|false),
 *    чтобы упавший гейт не давал красный запуск.
 *
 * Ручной запуск: node --env-file=.env scripts/dot-1217-db-quota-gate.mjs
 */

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE || process.env.VITE_SUPABASE_SERVICE_ROLE;
const TIMEOUT_MS = 10_000;

export function isQuotaBlocked(status, body) {
  if (Number(status) !== 402) return false;
  const text = String(body || '');
  if (!text.trim()) return false;
  return /egress|quota|restricted/i.test(text);
}

async function probe() {
  if (!url || !key) return { status: 0, body: '', note: 'нет SUPABASE_URL/SERVICE_ROLE' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/events?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Accept-Encoding': 'identity' },
      signal: ctrl.signal,
    });
    const body = await res.text();
    return { status: res.status, body, note: '' };
  } catch (e) {
    return { status: 0, body: '', note: e?.name || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

const isMain = (process.argv[1] || '').replace(/\\/g, '/').endsWith('dot-1217-db-quota-gate.mjs');
if (isMain) {
const { status, body, note } = await probe();
const blocked = isQuotaBlocked(status, body);
const run = !blocked;

if (blocked) {
  console.log(`ГЕЙТ БАЗЫ: 402 egress/quota — сбор пропущен (прогон не будет красным).`);
} else {
  console.log(`ГЕЙТ БАЗЫ: можно собирать (status=${status}${note ? `, ${note}` : ''}).`);
}
console.log(`run=${run}`);

if (process.env.GITHUB_OUTPUT) {
  const fs = await import('node:fs');
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}
process.exit(0);
}
