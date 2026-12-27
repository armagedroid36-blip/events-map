// Юнит кэша «страниц вне окна» Cyprus.BZ (app_settings.bz_stale_pages).
// Запуск: DRY_RUN=1 node scripts/dot-bz-stale-cache-check.mjs
// Смысл: протухшая bz-страница не должна перечитываться каждый прогон, пока её lastmod
// не изменился; но изменился lastmod или запись просрочена (TTL) — страница читается снова.
import { bzStaleEntry, bzStaleHit } from './collect-cyprus.mjs';

const NOW = Date.parse('2026-12-27T06:00:00Z');
const DAY = 86400000;
let ok = 0, bad = 0;
function t(name, cond) { if (cond) ok++; else { bad++; console.log('FAIL', name); } }

const e = bzStaleEntry('2026-12-20', NOW);
t('entry формат lastmod|дата', e === '2026-12-20|2026-12-27');
t('тот же lastmod, свежая запись → hit', bzStaleHit(e, '2026-12-20', NOW + DAY) === true);
t('lastmod страницы новее → miss', bzStaleHit(e, '2026-12-26', NOW) === false);
t('lastmod страницы старее → miss', bzStaleHit(e, '2026-12-19', NOW) === false);
t('lastmod пустой → miss', bzStaleHit(e, '', NOW) === false);
t('нет записи → miss', bzStaleHit(undefined, '2026-12-20', NOW) === false && bzStaleHit('', '2026-12-20', NOW) === false);
t('мусор в записи → miss', bzStaleHit('abc', 'abc', NOW) === false);
t('TTL 14 дней: 15 суток → miss', bzStaleHit(e, '2026-12-20', NOW + 15 * DAY) === false);
t('TTL: 10 суток → hit', bzStaleHit(e, '2026-12-20', NOW + 10 * DAY) === true);
t('пустой lastmod не пишется (entry с пустым lastmod не матчит)', bzStaleHit(bzStaleEntry('', NOW), '', NOW) === false);

console.log(`bz-stale-cache: ${ok}/${ok + bad}`);
process.exit(bad ? 1 : 0);
