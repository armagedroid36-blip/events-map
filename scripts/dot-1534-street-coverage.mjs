// dot1534d: сколько карточек на фолбэке получат улично-городскую форму (офлайн, без сети)
import fs from 'node:fs';
process.env.COLLECT_TG_NO_RUN = '1';
const { streetQuery } = await import('./collect-tg.mjs');
const snap = JSON.parse(fs.readFileSync('public/data/events-full.json', 'utf8'));
const cards = snap.cards || snap.events || [];
const FB = { 'Нячанг': [12.2388, 109.1967], 'Дананг': [16.058954, 108.219484] };
const out = { 'Нячанг': [0, 0], 'Дананг': [0, 0] };
const forms = [];
for (const c of cards) {
  const city = (c.city || '').split(',')[0].trim();
  const fb = FB[city];
  if (!fb) continue;
  const lat = Number(c.lat), lng = Number(c.lng);
  if (!lat || !lng) continue;
  if (Math.abs(lat - fb[0]) > 0.0012 || Math.abs(lng - fb[1]) > 0.0012) continue;
  out[city][0]++;
  const q = streetQuery(c.address || '', city);
  if (q) { out[city][1]++; forms.push(`${city} | ${q.slice(0, 55)}`); }
}
console.log('на фолбэке / с уличной формой:', JSON.stringify(out));
console.log(forms.slice(0, 20).join('\n'));
