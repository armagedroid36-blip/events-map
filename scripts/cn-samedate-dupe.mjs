// Класс «кросс-источниковый дубль bz↔CN на ОДНОМ дне» (эталон — 1919, 31.12.2026).
//
// Cyprus Now и Cyprus.BZ держат одно событие двумя карточками: у одной адрес —
// заглушка уровня города («Лимасол, Кипр»), у другой название площадки, названия
// чуть разные («SAURA New Year's Afterparty» ↔ «Saura Villa New Year After Party 2027»),
// поэтому штатный дедуп (адреса+3 общих слова) и ключ title|start_date пару не видят,
// а билетной ссылки в таблице events нет вовсе (колонки ticket_url не существует).
//
// Правило (замер 1921/1922 на 600 живых карточках CN+bz): требуем ВСЕ признаки:
//   1) источники разные (bz × CN);
//   2) одна дата начала и один город;
//   3) время начала совпало (или у одной пусто); 00:00 не считаем (дизайн «время неизвестно»);
//   4) хотя бы у одной карточки адрес — заглушка уровня города;
//   5) есть общее СОДЕРЖАТЕЛЬНОЕ слово названия длиной >=5 (не тип события/город).
// Замер 1922: на 600 живых карточках правило даёт 0 пар (ложных нет), эталон 1919 ловит.
import { words, aliases, cityKey, GENERIC } from './live-dupe-key.mjs';

export const CN_SAMEDATE_RULES = { minLen: 5 };

const isBz = (r) => /cyprus\.bz/.test(String((r && r.website) || ''));
const isCn = (r) => /cyprusnow\.app/.test(String((r && r.website) || ''));
const day = (s) => String(s || '').slice(0, 10);

const EXTRA_STOP = new Set([
  'afterparty', 'afterparty', 'holiday', 'праздник', 'вечеринка', 'вечеринки', 'концерт',
  'выставка', 'ярмарка', 'мастер', 'класс', 'урок', 'занятие', 'курс', 'тур', 'экскурсия',
  'встреча', 'показ', 'спектакль', 'представление', 'performance', 'workshop', 'session',
  'dinner', 'brunch', 'lunch', 'breakfast', 'tasting', 'screening', 'exhibition', 'market',
  'concert', 'festival', 'music', 'party', 'gala',
]);

function isCityStub(r) {
  const a = String((r && r.address) || '').trim().toLowerCase();
  if (!a) return true;
  const c = String((r && r.city) || '').split(',')[0].trim().toLowerCase();
  return a === c || a === `${c}, кипр` || a === 'кипр' || a === 'cyprus';
}

function themeWords(r) {
  const cityToks = new Set(String(cityKey(r) || '').split(' ').filter(Boolean));
  const out = new Set();
  for (const a of aliases(r)) {
    for (const w of words(a)) {
      if (w.length < CN_SAMEDATE_RULES.minLen) continue;
      if (EXTRA_STOP.has(w) || cityToks.has(w) || GENERIC.has(w)) continue;
      out.add(w);
    }
  }
  return out;
}

const hhmm = (t) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? `${Number(m[1])}:${m[2]}` : null;
};

// Возвращает { dupe, common } — чистая функция (юнит + dedupe).
export function cnSameDateDupeOf(bz, cn) {
  const res = { dupe: false, common: [] };
  if (!bz || !cn) return res;
  if (!isBz(bz) || !isCn(cn)) return res;
  const d = day(bz.start_date);
  if (!d || d !== day(cn.start_date)) return res;
  if (cityKey(bz) !== cityKey(cn)) return res;
  const bt = hhmm(bz.start_time), ct = hhmm(cn.start_time);
  if (bt === '0:00' || ct === '0:00') return res;
  if (bt && ct && bt !== ct) return res;
  if (!isCityStub(bz) && !isCityStub(cn)) return res;
  const a = themeWords(bz);
  const common = [...themeWords(cn)].filter((w) => a.has(w));
  res.common = common;
  res.dupe = common.length >= 1;
  return res;
}
