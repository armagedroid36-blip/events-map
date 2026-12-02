// dot-1224: проставить валюту vnd 10 вьетнамским карточкам с ценой без валюты.
// Источник списка — замер 1186 по прод-снимку 26.11 (цена>0, currency пустая, города Нячанг/Дананг).
// Без этого шага очередь «после снятия 402» оставалась неполной: сумму печатали без кода,
// а PATCH-скрипта в репозитории не было (только проза в STATE).
// DRY по умолчанию, APPLY=1 — PATCH currency='vnd' + readback. Требует живую базу (нет 402).
import { createClient } from '@supabase/supabase-js';

const env = process.env;
const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE;
if (!url || !key) { console.error('Нужны SUPABASE_URL и SUPABASE_SERVICE_ROLE (.env)'); process.exit(1); }

// префиксы id из замера 1186 (полные uuid подставляются из ответа базы)
const PREFIXES = [
  '45f99c46', '7575ef5b', 'a59f6b56', 'c8c1a088', 'd6e1c896',
  '88d8c695', '5544bfeb', '70eaa341', '6936b7e1', '7c44bb91',
];
const VN_CITIES = ['нячанг', 'дананг', 'nha trang', 'da nang', 'đà nẵng'];
const db = createClient(url, key, { auth: { persistSession: false } });

// id — uuid: фильтр по префиксу в PostgREST падает (42883), читаем плоско и ищем в JS
const { data: rows, error } = await db
  .from('events')
  .select('id,title,status,city,currency,price')
  .gte('price', 1000)
  .range(0, 1999);
if (error) { console.error('чтение:', error.message); process.exit(1); }
console.log(`прочитано строк с ценой >=1000: ${rows.length}`);

const apply = env.APPLY === '1';
let done = 0, seen = 0;
for (const p of PREFIXES) {
  const r = rows.find((x) => x.id.startsWith(p));
  if (!r) { console.log(`SKIP ${p}: не найдена в выборке`); continue; }
  seen++;
  if (r.status !== 'active') { console.log(`SKIP ${p}: статус ${r.status}`); continue; }
  if (r.currency) { console.log(`SKIP ${p}: валюта уже «${r.currency}»`); continue; }
  if (!(Number(r.price) >= 1000)) { console.log(`SKIP ${p}: цена ${r.price} не выглядит вьетнамской`); continue; }
  if (!VN_CITIES.some((c) => (r.city || '').toLowerCase().includes(c))) { console.log(`SKIP ${p}: город «${r.city}» не Вьетнам`); continue; }
  console.log(`${apply ? 'PATCH' : 'DRY'} ${r.id.slice(0, 8)} «${r.title}» ${r.price} → vnd`);
  if (!apply) continue;
  const { data: upd, error: e2 } = await db
    .from('events')
    .update({ currency: 'vnd' })
    .eq('id', r.id)
    .eq('status', 'active')
    .is('currency', null)
    .select('id,currency');
  if (e2) { console.log(`  ошибка: ${e2.message}`); continue; }
  const ok = upd?.length === 1 && String(upd[0].currency).toLowerCase() === 'vnd';
  console.log(`  readback: ${ok ? 'vnd' : 'НЕ применено'}`);
  if (ok) done++;
}
console.log(`итого найдено ${seen} из ${PREFIXES.length}; ${apply ? `проставлено ${done}` : 'DRY'}`);
