// Юнит 1551: многодневность Cyprus Now подтверждается только полем multiDay.
// Правило в collect-cyprus.mjs: end_date из end_at ставится, только если это тот же
// день ИЛИ у записи есть multiDay; иначе end_at следующего дня — заглушка конца суток
// (Historic Limassol Walk ×4: 16.12 23:00→17.12 без end_time).
import fs from 'node:fs';
const src = fs.readFileSync('scripts/collect-cyprus.mjs', 'utf8');
const rule = (ev) => {
  const start = String(ev.start_at || '').slice(0, 10);
  const raw = ev.end_at ? String(ev.end_at).slice(0, 10) : null;
  return raw && raw > start && !ev.multiDay ? null : raw;
};
let ok = 0, fail = 0;
const check = (name, cond) => { if (cond) { ok++; } else { fail++; console.log('FAIL', name); } };

check('гард стоит в коде', /cyEndRaw > start && !ev\.multiDay \? null : cyEndRaw/.test(src));
check('end_time под условием cyEndDate', /end_time: cyEndDate \? cleanEndTime\(/.test(src));
check('заглушка без multiDay снимается', rule({ start_at: '2026-12-16T21:00:00Z', end_at: '2026-12-17T20:59:00Z' }) === null);
check('событие одного дня сохраняется', rule({ start_at: '2026-12-16T18:00:00Z', end_at: '2026-12-16T20:00:00Z' }) === '2026-12-16');
check('нет end_at → null', rule({ start_at: '2026-12-16T22:00:00Z', end_at: null }) === null);
check('настоящее многодневное с multiDay сохраняется', rule({ start_at: '2026-11-16T07:30:00Z', end_at: '2026-12-31T12:00:00Z', multiDay: { days: 46 } }) === '2026-12-31');
check('многодневное с конца того же дня не ломается', rule({ start_at: '2026-12-16T10:00:00Z', end_at: '2026-12-16T18:00:00Z', multiDay: { days: 1 } }) === '2026-12-16');

// Живые данные (если кэш срезов CN на месте): у ВСЕХ записей с end_at на следующие
// сутки есть multiDay — значит правило не режет настоящие многодневные.
let dataChecked = 0;
for (const f of ['cn-famagusta.json', 'cn-larnaca.json', 'cn-paphos.json']) {
  const p = `C:/Users/armag/AppData/Local/hermes/cache/scratch/${f}`;
  if (!fs.existsSync(p)) continue;
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const e of d.events || []) {
    if (!e.end_at) continue;
    const s = String(e.start_at).slice(0, 10), en = String(e.end_at).slice(0, 10);
    if (en <= s) continue;
    dataChecked++;
    if (!e.multiDay) { fail++; console.log('FAIL без multiDay:', e.slug, s, en); }
  }
}
console.log(`data: ${dataChecked} записей с end_at на след. сутки, без multiDay — ${fail}`);
console.log(`ИТОГ: ${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
