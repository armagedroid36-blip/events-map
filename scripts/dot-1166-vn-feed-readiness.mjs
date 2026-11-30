// 1166: готовность источника Вьетнама к добору после снятия квоты.
// 0 запросов к базе: читает t.me/s/<канал> через прокси 10809, парсит посты
// штатным parseDate/staleExplicitDate из collect-tg.mjs и сверяет с прод-снимком.
// Запуск: node scripts/dot-1166-vn-feed-readiness.mjs [--local <html-файл>]
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
process.env.COLLECT_TG_NO_RUN = '1';
const { parseDate, staleExplicitDate, extractTitle } = await import('./collect-tg.mjs');

const CH = [
  { username: 'nyachang_ru', city: 'Нячанг' },
  { username: 'danang_afisha', city: 'Дананг' },
];
const PROXY = 'http://127.0.0.1:10809';
const SNAP = 'https://mypins.site/data/events.json';

function splitPosts(html) {
  return html.split('<div class="tgme_widget_message_wrap').slice(1);
}
function parse(block) {
  block = block.replace(/<div class="tgme_widget_message_user">.*?<\/div>/gis, '');
  const dt = block.match(/datetime="([^"]+)"/)?.[1] || null;
  const raw = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>(.*?)<\/div>/s)?.[1] || '';
  const text = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
  const id = block.match(/data-post="([^"]+)"/)?.[1] || null;
  return { dt, text, id };
}
async function fetchHtml(username) {
  const out = `${process.env.LOCALAPPDATA}\\Temp\\tg_${username}.html`;
  try {
    execFileSync('curl', ['-s', '-x', PROXY, '--max-time', '30', '-A', 'Mozilla/5.0',
      '-o', out, `https://t.me/s/${username}`], { stdio: 'ignore' });
  } catch { /* старый файл остаётся */ }
  return readFileSync(out, 'utf8');
}

const today = new Date();
const todayStr = today.toISOString().slice(0, 10);
const horizon = new Date(today.getTime() + 90 * 864e5).toISOString().slice(0, 10);

// прод-снимок для дедупа по названию
let snapTitles = new Set();
try {
  const res = await fetch(`${SNAP}?v=${Date.now()}`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j = await res.json();
  for (const c of j.cards || []) {
    if (!/Нячанг|Дананг/.test(c.city || '')) continue;
    for (const t of [c.title, c.title_ru, c.title_en]) if (t) snapTitles.add(String(t).toLowerCase().replace(/\s+/g, ' ').trim());
  }
} catch (e) { console.log('снимок недоступен:', e.message); }

let total = 0, fresh7 = 0;
for (const ch of CH) {
  const html = await fetchHtml(ch.username);
  const posts = splitPosts(html).map(parse).filter((p) => p.text.trim());
  total += posts.length;
  const dates = posts.map((p) => p.dt).filter(Boolean).sort();
  let future = 0, dup = 0, stale = 0, noDate = 0, starts = [];
  for (const p of posts) {
    if (p.dt && (Date.now() - new Date(p.dt).getTime()) < 7 * 864e5) fresh7++;
    if (staleExplicitDate(p.text)) { stale++; continue; }
    const w = parseDate(p.text);
    if (!w) { noDate++; continue; }
    if (w.date < todayStr || w.date > horizon) { continue; }
    future++;
    const t = extractTitle(p.text).toLowerCase().replace(/\s+/g, ' ').trim();
    if (snapTitles.has(t)) dup++; else starts.push(w.date);
  }
  console.log(`${ch.username} (${ch.city}): постов ${posts.length}, диапазон ${dates[0]?.slice(0, 10)}..${dates.at(-1)?.slice(0, 10)}; дата будущего в горизонте 90д ${future}, из них уже в снимке ${dup}, новых ${future - dup}; без даты ${noDate}, ярлык в прошлом ${stale}`);
  if (starts.length) {
    const by = {};
    for (const d of starts.sort()) by[d.slice(0, 7)] = (by[d.slice(0, 7)] || 0) + 1;
    console.log('  новые по месяцам:', JSON.stringify(by));
  }
}
console.log(`ИТОГО постов ${total}, свежих за 7 дней ${fresh7}; в снимке вьетнамских названий ${snapTitles.size}`);
