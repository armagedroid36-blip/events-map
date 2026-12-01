// Юнит проверки imageUsable/usableImages на ЖИВЫХ URL источника Бали (класс 1201).
// Ожидание: битый объект Storage Балифорума (403 AccessDenied) отбрасывается,
// живая картинка остаётся, порядок сохраняется, limit соблюдается, кэш работает.
import { imageUsable, usableImages } from './lib/image-usable.mjs';

const DEAD =
  'https://static.baliforum.ru/uploads/713286/conversions/%D0%A7%D0%B5%D1%80%D0%BD%D0%B0%D1%8F---%D0%90%D1%84%D0%B8%D1%88%D0%B0-%D0%B2-%D0%BF%D1%80%D0%B5%D0%B7%D0%B5%D0%BD%D1%82%D0%B0%D1%86%D0%B8%D1%8E-%D0%BA%D0%BE%D0%BF%D0%B8%D1%8F-preview.jpg';
const LIVE = 'https://static.baliforum.ru/uploads/712679/conversions/images-(3)-preview.jpg';
const JUNK = 'https://mypins.site/definitely-not-an-image-xyz.png';

let pass = 0;
const total = 6;
const check = (name, cond) => {
  if (cond) pass++;
  else console.log('  FAIL:', name);
};

const cache = new Map();
check('dead -> false', (await imageUsable(DEAD, cache)) === false);
check('live -> true', (await imageUsable(LIVE, cache)) === true);
check('junk -> false', (await imageUsable(JUNK, cache)) === false);
check('cache заполнен', cache.size === 3);

const kept = await usableImages([DEAD, JUNK, LIVE], { limit: 3, cache: new Map() });
check('осталась только живая', kept.length === 1 && kept[0] === LIVE);

const limited = await usableImages([LIVE, LIVE + '?x=1'], { limit: 1, cache: new Map() });
check('limit соблюдён', limited.length === 1);

console.log(`CASES ${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
