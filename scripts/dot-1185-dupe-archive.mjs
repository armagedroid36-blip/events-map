// dot-1185: архивация копий, найденных переписью дублей по прод-снимку.
// Пары (канон ← копия) с полными полями: scripts/data/dot-1185-snapshot-dupe-queue.json
// DRY по умолчанию, APPLY=1 — запись status='archived' + readback. Требует живую базу (нет 402).
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const env = process.env;
const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE;
if (!url || !key) { console.error('Нужны SUPABASE_URL и SUPABASE_SERVICE_ROLE (.env)'); process.exit(1); }

const q = JSON.parse(readFileSync('scripts/data/dot-1185-snapshot-dupe-queue.json', 'utf8'));
const CANON = new Map([['04063895', '18c60b9c'], ['06cb35d8', '976a7352']]); // копия -> канон
const ids = q.cards.map((c) => c.id);
const db = createClient(url, key, { auth: { persistSession: false } });

const { data: rows, error } = await db.from('events').select('id,title,status,city,address,start_date,start_time,end_time').in('id', ids);
if (error) { console.error('чтение:', error.message); process.exit(1); }
console.log(`прочитано ${rows.length} из ${ids.length}`);

const apply = env.APPLY === '1';
let done = 0;
for (const [copy, canon] of CANON) {
  const c = rows.find((r) => r.id.startsWith(copy));
  const k = rows.find((r) => r.id.startsWith(canon));
  if (!c || !k) { console.log(`SKIP ${copy}: карточки нет в базе`); continue; }
  if (c.status !== 'active') { console.log(`SKIP ${copy}: статус ${c.status}`); continue; }
  if (k.status !== 'active') { console.log(`SKIP ${copy}: канон ${canon} не активен`); continue; }
  if (c.start_date !== k.start_date || String(c.start_time) !== String(k.start_time)) { console.log(`SKIP ${copy}: дата/время разошлись с каноном`); continue; }
  console.log(`${apply ? 'ARCHIVE' : 'DRY'} ${c.id.slice(0, 8)} «${c.title}» (${c.address}) — канон ${k.id.slice(0, 8)}`);
  if (!apply) continue;
  const { data: upd, error: e2 } = await db.from('events').update({ status: 'archived' }).eq('id', c.id).eq('status', 'active').select('id,status');
  if (e2) { console.log(`  ошибка: ${e2.message}`); continue; }
  const ok = upd?.length === 1 && upd[0].status === 'archived';
  console.log(`  readback: ${ok ? 'archived' : 'НЕ применено'}`);
  if (ok) done++;
}
console.log(`итого ${apply ? `архивировано ${done}` : 'DRY'}`);
