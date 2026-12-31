import { cnSameDateDupeOf } from './cn-samedate-dupe.mjs';

const BZ = 'https://cyprus.bz/ru/event/4258/saura-villa-new-year-after-party-2027';
const CN = 'https://cyprusnow.app/event/saura-new-year-s-afterparty-2026-12-31';
const bz = { website: BZ, title: 'Saura Villa New Year After Party 2027', city: 'Лимасол, Кипр', address: 'Saura Villa, Лимассол', start_date: '2027-01-01', start_time: '01:00:00' };
const cn = { website: CN, title: "SAURA New Year's Afterparty", city: 'Лимасол, Кипр', address: 'Лимасол, Кипр', start_date: '2027-01-01', start_time: '01:00:00' };

let ok = 0, n = 0;
const t = (name, cond) => { n++; if (cond) ok++; else console.log('FAIL', name); };

t('эталон 1919 — дубль', cnSameDateDupeOf(bz, cn).dupe === true && cnSameDateDupeOf(bz, cn).common.includes('saura'));
t('время разное → нет', cnSameDateDupeOf(bz, { ...cn, start_time: '23:00:00' }).dupe === false);
t('оба адреса — площадки → нет', cnSameDateDupeOf({ ...bz, address: 'Saura Villa, 12 Amathus Ave' }, { ...cn, address: 'Limassol Marina 5' }).dupe === false);
t('нет общих слов → нет', cnSameDateDupeOf(bz, { ...cn, title: 'Indigo Tribe Lab Bar' }).dupe === false);
t('00:00 — время неизвестно → нет', cnSameDateDupeOf({ ...bz, start_time: '00:00:00' }, cn).dupe === false);
t('один источник (CN↔CN) → нет', cnSameDateDupeOf({ ...bz, website: CN }, cn).dupe === false);
t('разные города → нет', cnSameDateDupeOf(bz, { ...cn, city: 'Никосия, Кипр' }).dupe === false);
t('разные даты → нет', cnSameDateDupeOf(bz, { ...cn, start_date: '2027-01-02' }).dupe === false);
t('время пустое у одной → дубль', cnSameDateDupeOf({ ...bz, start_time: null }, cn).dupe === true);
t('типовое слово не считается', cnSameDateDupeOf({ ...bz, title: 'Christmas Concert' }, { ...cn, title: 'Christmas Concert', address: 'Лимасол, Кипр' }).dupe === false);

console.log(`${ok}/${n}`);
process.exit(ok === n ? 0 : 1);
