// Юнит стража «грубый пин источника» в TG-сборщике (запуск 1509).
// Запуск: node scripts/dot-1509-tg-source-pin-check.mjs   (CONTROL=1 — контроль слепоты)
//
// Класс: карт-ссылка в посте может нести городскую точку («12.2,109.2», центр Нячанга),
// которая выглядит валидной и уводит карточку на километры от площадки. Страж
// usableSourcePin отбрасывает такую точку, адрес и дальнейший путь (геокодер → зона →
// центр города) остаются. Проверяем и функцию, и то, что сборщик реально её зовёт.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { usableSourcePin, isCoarsePin } from './coarse-pin.mjs';

const CONTROL = process.env.CONTROL === '1';
let ok = 0;
let fail = 0;
const t = (name, got, want) => {
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (good) ok++; else fail++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name} -> ${JSON.stringify(got)}${good ? '' : ` (ждали ${JSON.stringify(want)})`}`);
};

// 1. Функция
t('точный пин площадки Нячанга принят', usableSourcePin(12.2461874, 109.1783145), true);
t('точный пин Дананга принят', usableSourcePin(16.0513715, 108.247703), true);
t('центр города 12.2/109.2 отброшен', usableSourcePin(12.2, 109.2), false);
t('градус 12/109 отброшен', usableSourcePin(12, 109), false);
t('35/33 (мусор cyprus.bz) отброшен', usableSourcePin(35, 33), false);
t('null-точка (в ссылке только адрес) отброшена', usableSourcePin(null, null), false);
t('строка вместо числа отброшена', usableSourcePin('12.2461874', '109.1783145'), false);
t('NaN отброшен', usableSourcePin(NaN, 109.17), false);
t('контроль смысла: 12.2/109.2 у isCoarsePin грубая', isCoarsePin(12.2, 109.2), true);
t('контроль смысла: точный пин у isCoarsePin не грубый', isCoarsePin(12.2461874, 109.1783145), false);

// 2. Сборщик реально зовёт стража (статика: правка функции без подключения — не результат)
const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, 'collect-tg.mjs'), 'utf8');
const mapBlock = src.slice(src.indexOf('if (mapLinks.length)'), src.indexOf('if (mapLinks.length)') + 900);
t('collect-tg импортирует usableSourcePin', /import\s*\{[^}]*usableSourcePin[^}]*\}\s*from\s*'\.\/coarse-pin\.mjs'/.test(src), true);
t('страж стоит в ветке карт-ссылки', /usableSourcePin\(geo\.lat,\s*geo\.lng\)/.test(mapBlock), true);
t('адрес из ссылки сохраняется вне стража', /address = geo\.address \|\| null;/.test(mapBlock), true);
// Слепой прямой перенос: присваивание пина обязано идти ПОСЛЕ проверки стража.
t('перенос geo.lat идёт после стража', mapBlock.indexOf('usableSourcePin(geo.lat') >= 0 && mapBlock.indexOf('usableSourcePin(geo.lat') < mapBlock.indexOf('lat = geo.lat;'), true);
t('грубая точка логируется', /\[гео-грубый\]/.test(mapBlock), true);

if (CONTROL) {
  // Контроль: подменяем правило на «брать всё» — набор обязан покраснеть.
  const blind = (lat, lng) => lat != null && lng != null;
  const shouldFail = [
    ['центр города 12.2/109.2', blind(12.2, 109.2), false],
    ['градус 12/109', blind(12, 109), false],
    ['мусор 35/33', blind(35, 33), false],
  ];
  for (const [name, got, want] of shouldFail) {
    t(`CONTROL слепота: ${name}`, got, want);
  }
}

console.log(`\nИТОГ: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
process.exit(fail ? 1 : 0);
