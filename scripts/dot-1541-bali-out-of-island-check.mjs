// Юнит-проверка стража «событие вне Бали» (запуск 1541).
// Запуск: node scripts/dot-1541-bali-out-of-island-check.mjs [CONTROL=1]
// CONTROL=1 портит порог (700 км) — юнит обязан упасть на кейсе The Backroom.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { kmFromBali, isOutOfIslandPin, usableBaliPin, OUT_OF_ISLAND_KM, BALI_CENTER } from './coarse-pin.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const CONTROL = process.env.CONTROL === '1';
const LIMIT = CONTROL ? 700 : OUT_OF_ISLAND_KM;
let ok = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

// --- 1. Геометрия ---
check('центр Бали = 0 км', kmFromBali(...BALI_CENTER) < 0.001, String(kmFromBali(...BALI_CENTER)));
check('The Backroom (Пурвокерто) ≈ 613 км', Math.abs(kmFromBali(-7.6875003, 109.6651442) - 613) < 15, String(Math.round(kmFromBali(-7.6875003, 109.6651442))));
check('Savaya в пределах 60 км', kmFromBali(-8.8464743, 115.1407208) < 60, String(Math.round(kmFromBali(-8.8464743, 115.1407208))));

// --- 2. Предикат стража ---
check('The Backroom → вне острова', isOutOfIslandPin(-7.6875003, 109.6651442, LIMIT) === true);
check('Savaya → на острове', isOutOfIslandPin(-8.8464743, 115.1407208, LIMIT) === false);
check('Нуса-Пенида → на острове', isOutOfIslandPin(-8.7275, 115.5444, LIMIT) === false);
check('Ломбок (116.3) → вне острова', isOutOfIslandPin(-8.5833, 116.3000, LIMIT) === true);
check('Джакарта → вне острова (метку даёт OUT_OF_BALI)', isOutOfIslandPin(-6.2, 106.8, LIMIT) === true);
check('null/строка → false', isOutOfIslandPin(null, 115) === false && isOutOfIslandPin('a', 'b') === false);

// --- 3. Прежние стражи не сломаны ---
check('грубый пин 35/33 по-прежнему отклонён', usableBaliPin(35, 33) === false);
check('пин Savaya по-прежнему принят', usableBaliPin(-8.8464743, 115.1407208) === true);

// --- 4. Статика сборщика: страж стоит там, где надо ---
const src = readFileSync(join(__dir, 'collect-bali.mjs'), 'utf8');
const iGuard = src.indexOf('[вне-бали]');
const iPin = src.indexOf('const srcPinOk');
const iLat = src.indexOf('const lat = srcPinOk ?');
check('строка лога [вне-бали] есть', iGuard > 0);
check('страж ПОСЛЕ расчёта srcPinOk', iGuard > iPin && iPin > 0);
check('страж ДО присвоения lat/lng', iGuard > 0 && iLat > iGuard);
const guardBlock = iGuard > 0 ? src.slice(iGuard - 600, iGuard + 200) : '';
check('в условии isOutOfIslandPin + !OUT_OF_BALI.has(district)', /isOutOfIslandPin\(/.test(guardBlock) && /!OUT_OF_BALI\.has\(district\)/.test(guardBlock));
check('внутри стража continue', /continue;/.test(guardBlock));

console.log(`\nИТОГ: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
process.exit(fail ? 1 : 0);
