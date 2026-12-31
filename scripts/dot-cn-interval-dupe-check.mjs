// Юнит правила «CN-окно внутри живой bz-карточки-интервала» (scripts/cn-interval-dupe.mjs).
// Фикстуры — реальные пары из замера 1917 (31.12.2026): 3 подтверждённых дубля
// и 3 отрицательных контроля (чужая выставка рядом, далеко, дата вне окна).
import { cnWindowDupeOf } from './cn-interval-dupe.mjs';

const BZ = (o) => ({
  website: 'https://cyprus.bz/ru/event/8abc/demo', start_date: '2026-11-21', end_date: '2026-12-31',
  lat: 35.0, lng: 33.0, city: 'Никосия, Кипр', ...o,
});
const CN = (o) => ({
  website: 'https://cyprusnow.app/event/demo', start_date: '2026-12-27', end_date: '2026-12-31',
  lat: 35.0, lng: 33.0, city: 'Никосия, Кипр', ...o,
});

const cases = [];
const t = (name, got, want) => cases.push({ name, ok: got === want });

// 1. Mall of Cyprus Christmas Market: bz «Рождественский маркет в 2026 в Mall of Cyprus» ↔ CN «Mall of Cyprus Christmas Market 2026»
t('mall-ok',
  cnWindowDupeOf(
    BZ({ title: 'Рождественский маркет в 2026 в Mall of Cyprus', title_en: 'Christmas Market at Mall of Cyprus' }),
    CN({ title: 'Mall of Cyprus Christmas Market 2026' })).dupe, true);

// 2. Christmas Village Ayia Napa Marina: bz ↔ CN (окно 27→31.12)
t('ayia-napa-window-1',
  cnWindowDupeOf(
    BZ({ title: 'Рождественская деревня в Ayia Napa Marina 2026', title_en: 'Christmas Village at Ayia Napa Marina 2026' }),
    CN({ title: 'Christmas Village at Ayia Napa Marina 2026' })).dupe, true);

// 3. то же, второе окно 02.01→06.01 следующего года
t('ayia-napa-window-2',
  cnWindowDupeOf(
    BZ({ title: 'Рождественская деревня в Ayia Napa Marina 2026' }),
    CN({ title: 'Christmas Village Ayia Napa Marina', start_date: '2026-12-30', end_date: '2026-12-31' })).dupe, true);

// 4. КОНТРОЛЬ: та же точка в 30 м, но ДРУГОЕ событие (выставка музея ↔ вечеринка) → не дубль
t('other-theme-near',
  cnWindowDupeOf(
    BZ({ title: 'Πίστη και Ταυτότητα', title_ru: 'Вера и идентичность' }),
    CN({ title: 'Nicosia Techno Party 2027' })).dupe, false);

// 5. КОНТРОЛЬ: тема общая, но пин в 195 м (>100 м) → не дубль
t('far-pin',
  cnWindowDupeOf(
    BZ({ title: 'Рождественская деревня Ayia Napa Marina' }),
    CN({ title: 'Christmas Village Ayia Napa Marina', lat: 35.0018 })).dupe, false);

// 6. КОНТРОЛЬ: дата CN вне интервала → не дубль
t('outside-window',
  cnWindowDupeOf(
    BZ({ title: 'Mall of Cyprus Christmas Market' }),
    CN({ title: 'Mall of Cyprus Christmas Market', start_date: '2027-01-10', end_date: '2027-01-12' })).dupe, false);

// 7. КОНТРОЛЬ: bz-карточка однодневная (не интервал) → правило не работает
t('single-day-bz',
  cnWindowDupeOf(
    BZ({ title: 'Mall of Cyprus Christmas Market', start_date: '2026-12-27', end_date: '2026-12-27' }),
    CN({ title: 'Mall of Cyprus Christmas Market' })).dupe, false);

// 8. КОНТРОЛЬ: оба CN → не дубль (правило только bz-интервал vs CN)
t('cn-vs-cn',
  cnWindowDupeOf(
    BZ({ website: 'https://cyprusnow.app/event/x', title: 'Christmas Village Ayia Napa Marina' }),
    CN({ title: 'Christmas Village Ayia Napa Marina' })).dupe, false);

for (const c of cases) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
const bad = cases.filter((c) => !c.ok).length;
console.log(`${cases.length - bad}/${cases.length}`);
process.exit(bad ? 1 : 0);
