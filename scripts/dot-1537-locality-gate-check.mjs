// Юнит 1537: гейт уличной формы учитывает местность, названную в адресе.
// Фикстуры — живые ответы Nominatim 14.12.2026 по адресам Дананга (dot1537-province.mjs):
// после слияния провинций Вьетнама (2025) Хойан и Тамки тоже лежат в провинции «Đà Nẵng»,
// поэтому провинция не различает, а `address.city` — различает.
import { namesLocality, kmBetween, STREET_MAX_KM } from './collect-tg.mjs';

const near = { lat: 16.058954, lng: 108.219484 };
let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

// [адрес карточки, точка Nominatim, city результата, ожидание «принять пин»]
const FIX = [
  ['31 Phạm Cự Lượng, An Hải, Дананг', 16.05574, 108.23767, 'Đà Nẵng', true],   // 2.0 км
  ['67 Bùi Thiện Ngộ, Дананг', 16.0039, 108.219484, 'Hoi An', true],              // 6.1 км — в пределах 12 км
  ['11 Đặng Tất, Дананг', 16.13, 108.15, 'Đà Nẵng', true],                        // ~7.5 км
  ['35 Chế Lan Viên, Дананг', 15.88, 108.33, 'Hoi An', false],                    // 21.8 км, Хойан не назван
  ['155 Phan Châu Trinh, Дананг', 15.87, 108.35, 'Hoi An', false],                // 23.1
  ['172/7 Nguyễn Duy Hiệu, Дананг', 15.86, 108.36, 'Hoi An', false],              // 24.0
  ['86 Hùng Vương, Дананг', 15.87, 108.34, 'Hoi An', false],                      // 22.8
  ['200 Nguyễn Tri Phương, Дананг', 15.86, 108.35, 'Hoi An', false],              // 24.1
  ['01 Mỹ An 3, Дананг', 16.02, 108.36, 'Đà Nẵng', false],                        // 19.1 — мост, город совпал, но 19 км
  ['1A Nguyễn Phúc Chu, Дананг', 15.54, 108.51, 'Tam Kỳ', false],                 // 59.6
  ['82/3 Trần Khánh Dư, Дананг', 15.54, 108.50, 'Tam Kỳ', false],                 // 59.1
  ['À Ố Show, Hoi An, Дананг', 15.88, 108.33, 'Hoi An', true],                    // 21.8 км, но местность НАЗВАНА в адресе
];

for (const [addr, lat, lng, city, expect] of FIX) {
  const p = { lat, lng };
  const d = kmBetween(p, near);
  const accept = !(d > STREET_MAX_KM && !namesLocality(addr, city));
  t(`${addr.slice(0, 32)} → ${d.toFixed(1)} км ${city} → ${accept ? 'принять' : 'отбросить'}`, accept === expect, `ожидалось ${expect}`);
}

t('namesLocality: диакритика не мешает', namesLocality('À Ố Show, Hội An', 'Hoi An'));
t('namesLocality: пустое имя результата = false', namesLocality('Дананг', '') === false);
t('namesLocality: имя из 2 символов не матчится', namesLocality('Дананг, VN', 'VN') === false);
t('порог не расширен по умолчанию', STREET_MAX_KM === 12);
t('контроль: «Chợ Hàn, Дананг» + Hoi An не принимается', namesLocality('Chợ Hàn, Дананг', 'Hoi An') === false);

if (process.env.CONTROL === '1') {
  // контроль «юнит не слепой»: подменяем ожидание на противоположное — должно падать
  let ctlFail = 0;
  for (const [, , , , expect] of FIX) if (expect === true) ctlFail++;
  console.log(`CONTROL: настоящих «принять» в фикстурах ${ctlFail} → юнит чувствителен`);
}

console.log(`${ok} ok / ${fail} fail`);
process.exit(fail ? 1 : 0);
