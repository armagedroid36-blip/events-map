// Юнит стража «грубого пина» (запуск 1508). Запуск: node scripts/dot-1508-coarse-pin-check.mjs
// CONTROL=1 ломает ожидания — юнит обязан показать эти же расхождения.
import { isCoarsePin, decimals, inBbox, usableBaliPin, BALI_BBOX } from './coarse-pin.mjs';

const CONTROL = process.env.CONTROL === '1';
let ok = 0, fail = 0;
function t(name, got, want) {
  const w = CONTROL && typeof want === 'boolean' ? !want : want;
  if (got === w) { ok++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}: got ${got}, want ${w}`); }
}

t('decimals(35) = 0', decimals(35), 0);
t('decimals(115.1) = 1', decimals(115.1), 1);
t('decimals(115.137119) = 6', decimals(115.137119), 6);
t('decimals(-8.8115) = 4', decimals(-8.8115), 4);

// Настоящие дефекты из данных: заглушка bz (35,33) и центр района Печату (115.1)
t('35/33 грубый', isCoarsePin(35, 33), true);
t('тек. пин Печату -8.8115/115.1 грубый', isCoarsePin(-8.8115, 115.1), true);
t('-8.801/115.23 НЕ грубый (2 знака ≈ 1 км, допускается)', isCoarsePin(-8.801, 115.23), false);
t('-8.8/115.2 грубый', isCoarsePin(-8.8, 115.2), true);
t('строгий режим maxDecimals=2 отбрасывает -8.801/115.23', isCoarsePin(-8.801, 115.23, 2), true);
// Живые пины площадок — не грубые
t('пин Dayborn CN не грубый', isCoarsePin(34.70920317, 33.18750274), false);
t('пин Samadi Canggu не грубый', isCoarsePin(-8.64404, 115.137119), false);
t('пин Nuanu не грубый', isCoarsePin(-8.62722, 115.099095), false);
t('null — грубый', isCoarsePin(null, null), true);

t('Нуса-Дуа в bbox Бали', inBbox(-8.801, 115.23, BALI_BBOX), true);
t('Сингапур не Бали', inBbox(1.35, 103.8, BALI_BBOX), false);

t('usableBaliPin: площадка ок', usableBaliPin(-8.64404, 115.137119), true);
t('usableBaliPin: центр района отброшен', usableBaliPin(-8.8115, 115.1), false);
t('usableBaliPin: событие в Джакарте сохраняет свой пин', usableBaliPin(-6.2209328, 106.7990384), true);
t('usableBaliPin: строка вместо числа отброшена', usableBaliPin('-8.64404', '115.137119'), false);

console.log(`\nИТОГ: ${ok} ok / ${fail} fail${CONTROL ? ' (CONTROL)' : ''}`);
process.exit(fail ? 1 : 0);
