// Plus code (Open Location Code) — разбор кода из адреса/текста поста TG.
//
// Зачем: в адресах TG-карточек Нячанга площадка бывает названа плюс-кодом
// («Lotus Arena Vietnam, 752W+6C6, 100/12A Tran Phu»). Геокодер по такому
// адресу молчит, и пин падал на центровую константу города — 7 карточек
// класса «Lotus Arena» (запуски 1925–1927) правились руками.
// Плюс-код — это ТОЧНАЯ точка (≤14 м), её надо просто декодировать.
//
// Точность: 5 пар символов = 0.000125° (~14 м), плюс refinement-символы.
// Короткий код («752W+6C6», <8 символов до «+») восстанавливается от
// опорной точки (центр города): prefix берётся из полного кода опоры.

const ALPHA = '23456789CFGHJMPQRVWX';
const PAIR_RES = [20, 1, 0.05, 0.0025, 0.000125];

// 2–8 символов до «+», «+», 2–3 символа после; в коде должна быть хоть одна цифра.
const CODE_RE = /(?:^|[^0-9A-Z])([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{2,3})(?![0-9A-Z])/;

/** Найти плюс-код в тексте (адрес, пост). Возвращает строку кода или null. */
export function findPlusCode(text) {
  if (!text) return null;
  const up = String(text).toUpperCase();
  const m = up.match(CODE_RE);
  if (!m) return null;
  if (!/\d/.test(m[1])) return null; // без цифр это скорее случайный текст
  return m[1];
}

/** Полный код (11 символов) для точки — нужен только для префикса коротких кодов. */
function encodeFull(lat, lng) {
  let latVal = lat + 90;
  let lngVal = lng + 180;
  let out = '';
  for (let i = 0; i < 5; i++) {
    const res = PAIR_RES[i];
    const a = Math.floor(latVal / res);
    const b = Math.floor(lngVal / res);
    out += ALPHA[Math.min(19, Math.max(0, a))] + ALPHA[Math.min(19, Math.max(0, b))];
    latVal -= a * res;
    lngVal -= b * res;
  }
  return out.slice(0, 8) + '+' + out.slice(8);
}

/**
 * Декодировать плюс-код в точку.
 * @param {string} code  полный («7P4F752W+6C6») или короткий («752W+6C6») код
 * @param {number} refLat опорная широта (центр города) — нужна для короткого кода
 * @param {number} refLng опорная долгота
 * @returns {{lat:number,lng:number}|null}
 */
export function decodePlusCode(code, refLat = null, refLng = null) {
  if (!code) return null;
  let c = String(code).toUpperCase().trim();
  const sep = c.indexOf('+');
  if (sep < 0 || sep !== c.lastIndexOf('+')) return null;
  if (c.length - sep - 1 < 2) return null; // после «+» минимум два символа, иначе код невалиден
  let digits = c.replace('+', '');
  if (!/^[23456789CFGHJMPQRVWX]+$/.test(digits)) return null;

  if (sep < 8) {
    // короткий код — нужен префикс из опорной точки
    if (refLat == null || refLng == null) return null;
    const prefixLen = 8 - sep;
    const refDigits = encodeFull(refLat, refLng).replace('+', '');
    digits = refDigits.slice(0, prefixLen) + digits;
  }
  // обрезаем до максимума (5 пар + 5 refinement-символов)
  digits = digits.slice(0, 15);

  const pairs = Math.min(5, Math.floor(digits.length / 2));
  if (pairs < 4) return null; // грубее ~275 м — как пин не годится

  let latVal = 0;
  let lngVal = 0;
  let res = PAIR_RES[0];
  for (let i = 0; i < pairs; i++) {
    const a = ALPHA.indexOf(digits[2 * i]);
    const b = ALPHA.indexOf(digits[2 * i + 1]);
    if (a < 0 || b < 0) return null;
    res = PAIR_RES[i];
    latVal += a * res;
    lngVal += b * res;
  }

  // refinement-символы: сетка 5 строк × 4 столбца в ячейке предыдущего уровня
  let latStep = res / 5;
  let lngStep = res / 4;
  const grid = digits.slice(pairs * 2);
  for (let i = 0; i < grid.length; i++) {
    const idx = ALPHA.indexOf(grid[i]);
    if (idx < 0) break;
    const row = Math.floor(idx / 4);
    const col = idx % 4;
    latVal += row * latStep;
    lngVal += col * lngStep;
    latStep /= 5;
    lngStep /= 4;
  }

  const lat = latVal - 90 + latStep / 2;
  const lng = lngVal - 180 + lngStep / 2;
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return null;
  return { lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7 };
}

/**
 * Плюс-код из текста → точка у опорного города.
 * Брак по расстоянию (> maxKm от опоры) отбрасывается — код мог быть чужой.
 */
export function plusCodeFromText(text, refLat, refLng, maxKm = 60) {
  const code = findPlusCode(text);
  if (!code) return null;
  const p = decodePlusCode(code, refLat, refLng);
  if (!p) return null;
  if (refLat != null && refLng != null) {
    const R = 6371;
    const dLat = ((p.lat - refLat) * Math.PI) / 180;
    const dLng = ((p.lng - refLng) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((refLat * Math.PI) / 180) * Math.cos((p.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    const km = 2 * R * Math.asin(Math.sqrt(a));
    if (km > maxKm) return null;
  }
  return { ...p, code };
}
