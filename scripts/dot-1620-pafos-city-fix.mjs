import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
const env = Object.fromEntries(readFileSync('C:/Users/armag/projects/events-map/.env', 'utf8').split(/\r?\n/).filter(l => l.includes('=') && !l.startsWith('#')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }));
const db = createClient(env.SUPABASE_URL || env.VITE_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE);
const ID = '483adfa5-6081-449e-81f7-e09fc4994cc4';
const APPLY = process.env.APPLY === '1';
(async () => {
  const { data: cur } = await db.from('events').select('id,status,city,address,lat,lng,website').eq('id', ID).limit(1);
  const r = cur?.[0];
  if (!r) return console.log('NOT FOUND');
  console.log('до:', r.status, r.city, r.address, r.lat, r.lng);
  const ok = r.status === 'active' && r.city === 'Лимасол, Кипр' && r.address === 'Пафос' && /40a4/.test(r.website || '');
  if (!ok) return console.log('ГЕЙТ ОТКАЗАЛ');
  if (!APPLY) return console.log('DRY: план city=Пафос, Кипр; lat 34.7754; lng 32.4245');
  const { data: upd, error } = await db.from('events').update({ city: 'Пафос, Кипр', lat: 34.7754, lng: 32.4245 }).eq('id', ID).eq('status', 'active').select('id,city,address,lat,lng,status');
  console.log('ошибка:', error?.message || 'нет', JSON.stringify(upd));
  const { data: chk } = await db.from('events').select('city,address,lat,lng,status').eq('id', ID);
  console.log('после:', JSON.stringify(chk?.[0]));
})();
