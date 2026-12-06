// dot-1294: ремонт ДВУХ карточек с грубым пином-мусором (класс 1290/1292).
// 1c7bf184 «Woofer Weekend — издание Dayborn»: адрес «Sacred Garden Cyprus, Лимассол»,
//   а city=Никосия и пин lat=35 lng=33 (поле в 12 км) → city по адресу, пин — центр Лимассола
//   (OSM Nominatim «Limassol» 34.6852901,33.0332657; площадки «Sacred Garden» в OSM нет → фолбэк по городу).
// 5ebff491 «Та Пезунья Тис Парасиейкус»: адрес «Объединение «Элья», Литродонтас»,
//   пин 35/33.5 = 21 км мимо → деревня Λυθρόδοντας (оксид Никосии) 34.9513523,33.2980471 (Nominatim village).
// Гейты: карточка active, адрес называет место, обе координаты на 0.1°-сетке (грубый пин).
// DRY по умолчанию; APPLY=1 пишет; SNAPSHOT=<events-full.json> — план по файлу без базы; CONTROL=1 — порча адреса.
import fs from 'node:fs';
import path from 'node:path';

const APPLY = process.env.APPLY === '1';
const CONTROL = process.env.CONTROL === '1';
const SNAPSHOT = process.env.SNAPSHOT || '';

const TARGETS = [
  {
    prefix: '1c7bf184', label: 'Woofer Weekend — издание Dayborn',
    addrNeed: 'sacred garden', city: 'Лимасол, Кипр',
    lat: 34.6852901, lng: 33.0332657,
    why: 'адрес карточки «Sacred Garden Cyprus, Лимассол»; Nominatim «Limassol» → 34.6852901,33.0332657 (центр города, площадки в OSM нет)',
  },
  {
    prefix: '5ebff491', label: 'Та Пезунья Тис Парасиейкус',
    addrNeed: 'литродонтас', city: 'Никосия, Кипр',
    lat: 34.9513523, lng: 33.2980471,
    why: 'адрес «Объединение «Элья», Литродонтас»; Nominatim village Λυθρόδοντας → 34.9513523,33.2980471 (округ Никосии)',
  },
];

const coarse = (v) => Number.isFinite(Number(v)) && Math.abs(Number(v) * 10 - Math.round(Number(v) * 10)) < 1e-9;

function plan(cards) {
  const out = [];
  for (const t of TARGETS) {
    const c = cards.find((x) => String(x.id || '').startsWith(t.prefix));
    if (!c) { out.push({ t, skip: 'карточка не найдена' }); continue; }
    if (c.status && c.status !== 'active') { out.push({ t, c, skip: `status=${c.status}` }); continue; }
    if (!String(c.address || '').toLowerCase().includes(t.addrNeed)) {
      out.push({ t, c, skip: `адрес не называет место (${c.address || '—'})` }); continue;
    }
    if (!(coarse(c.lat) && coarse(c.lng))) {
      out.push({ t, c, skip: `пин не грубый (${c.lat},${c.lng}) — уже правили` }); continue;
    }
    const body = { lat: t.lat, lng: t.lng };
    if ((c.city || '') !== t.city) body.city = t.city;
    out.push({ t, c, body });
  }
  return out;
}

async function fromSnapshot(file) {
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  return d.cards || d.events || [];
}

async function fromDb() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE;
  if (!url || !key) throw new Error('нет SUPABASE_URL / SUPABASE_SERVICE_ROLE (.env)');
  const { createClient } = await import('@supabase/supabase-js');
  const db = createClient(url, key, { auth: { persistSession: false } });
  const out = [];
  for (let off = 0; ; off += 200) {
    const { data, error } = await db.from('events')
      .select('id,title,title_ru,city,address,lat,lng,status')
      .eq('status', 'active').order('start_date', { ascending: true, nullsFirst: false })
      .range(off, off + 199);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 200) break;
  }
  return out;
}

const main = async () => {
  let cards = SNAPSHOT ? await fromSnapshot(path.resolve(SNAPSHOT)) : await fromDb();
  if (CONTROL) {
    // портим адрес второй цели: гейт обязан отклонить её
    cards = cards.map((c) => (String(c.id || '').startsWith('5ebff491') ? { ...c, address: 'Неизвестное место' } : c));
  }
  const p = plan(cards);
  const ok = p.filter((x) => x.body);
  const label = CONTROL ? 'КОНТРОЛЬ' : SNAPSHOT ? 'СНИМОК' : 'БАЗА';
  console.log(`[${label}] целей ${TARGETS.length}, к правке ${ok.length}`);
  for (const x of p) {
    if (x.skip) { console.log(`  SKIP ${x.t.prefix} — ${x.skip}`); continue; }
    console.log(`  PATCH ${x.c.id.slice(0, 8)} ${x.t.label}`);
    console.log(`    было: city=${x.c.city} ${x.c.lat},${x.c.lng} → стало: city=${x.body.city || x.c.city} ${x.body.lat},${x.body.lng}`);
    console.log(`    арбитр: ${x.t.why}`);
  }
  if (CONTROL) {
    const good = ok.length === TARGETS.length - 1;
    console.log(good ? 'КОНТРОЛЬ: PASS (испорченная цель отклонена)' : `КОНТРОЛЬ: FAIL (правок ${ok.length})`);
    process.exit(good ? 0 : 4);
  }
  if (!APPLY) { console.log('DRY: ничего не пишу (APPLY=1 для записи)'); return; }
  if (SNAPSHOT) throw new Error('APPLY вместе с SNAPSHOT запрещён');
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE;
  let done = 0;
  for (const x of ok) {
    const res = await fetch(`${url}/rest/v1/events?id=eq.${x.c.id}&status=eq.active`, {
      method: 'PATCH',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(x.body),
    });
    const txt = await res.text();
    if (res.ok && txt.includes(x.c.id)) { done += 1; console.log(`  OK ${x.c.id.slice(0, 8)} → ${txt.slice(0, 120)}`); }
    else console.log(`  ОШИБКА ${x.c.id.slice(0, 8)}: ${res.status} ${txt.slice(0, 160)}`);
  }
  console.log(`ИТОГ: правок применено ${done} из ${ok.length}`);
};

main().catch((e) => { console.error('СБОЙ:', e.message); process.exit(1); });
