#!/usr/bin/env python3
"""Сенсор 1184: время начала на статической странице события == start_time карточки.

0 запросов к базе: локальный снимок public/data/events.json + sitemap + HTML прода.
Класс, который ловит: офф-бай-час при форматировании (12/24 ч), потеря времени,
подмена времени временем окончания/временем из адреса.

Запуск:
  python scripts/dot-1184-page-time-vs-card.py            # RU+EN, 60+60
  python scripts/dot-1184-page-time-vs-card.py --n=100    # больше на язык
  python scripts/dot-1184-page-time-vs-card.py --ctl      # самоконтроль парсера (без сети)

Питфолы (пойманы на себе):
  * EN-страницы печатают 12-часовой формат («10:00 PM») — без AM/PM-конверсии
    каждая третья страница выглядит как расхождение (8:00 вместо 20:00);
  * end_time на странице НЕ печатается вовсе — сверять только start_time;
  * в sitemap ~50% event-URL — архивные карточки, которых в снимке нет: без
    фильтра по id снимка выборка даёт ложные NOCARD.
"""
import json
import random
import re
import sys
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}
SNAP = r'C:/Users/armag/projects/events-map/public/data/events.json'
SITEMAP = 'https://mypins.site/sitemap.xml'
EV = re.compile(r'/event/([0-9a-f-]{36})/')
TIME = re.compile(r'\b([0-2]?\d):([0-5]\d)\s*(AM|PM|am|pm)?\b')


def get(u, timeout=25):
    return urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=timeout).read().decode('utf-8', 'ignore')


def to24(h, m, ap):
    h, m = int(h), int(m)
    if ap:
        ap = ap.lower()
        if ap == 'pm' and h < 12:
            h += 12
        if ap == 'am' and h == 12:
            h = 0
    return '%02d:%02d' % (h, m)


def visible_text(html):
    t = re.sub(r'<script.*?</script>|<style.*?</style>', '', html, flags=re.S)
    t = re.sub(r'<[^>]+>', ' ', t)
    return re.sub(r'\s+', ' ', t)


def first_time(html):
    toks = [to24(a, b, c) for a, b, c in TIME.findall(visible_text(html))]
    return toks[0] if toks else ''


def verdict(start_time, html):
    st = (start_time or '')[:5]
    if not st:
        return 'SKIP_NOTIME'
    got = first_time(html)
    if not got:
        return 'NO_TIME_ON_PAGE'
    return 'OK' if got == st else 'MISMATCH'


def control():
    cases = [
        ('24h совпадает', '19:30', '<div>December 11, 2026, 19:30</div>', 'OK'),
        ('12h PM', '22:00', '<div>December 11, 2026, 10:00 PM</div>', 'OK'),
        ('12h AM', '09:30', '<div>9:30 AM — начало</div>', 'OK'),
        ('12h полдень', '12:00', '<div>12:00 PM</div>', 'OK'),
        ('12h полночь', '00:00', '<div>12:00 AM</div>', 'OK'),
        ('офф-бай час', '20:00', '<div>19:00</div>', 'MISMATCH'),
        ('нет времени', '19:00', '<div>скоро</div>', 'NO_TIME_ON_PAGE'),
        ('пустое время карточки', '', '<div>19:00</div>', 'SKIP_NOTIME'),
        ('скрипт не считается', '19:30', '<script>var t="8:00"</script><div>19:30</div>', 'OK'),
    ]
    ok = 0
    for name, st, html, exp in cases:
        got = verdict(st, html)
        mark = 'PASS' if got == exp else 'FAIL'
        if got == exp:
            ok += 1
        print(f'  {mark} {name}: exp {exp} got {got}')
    print(f'КОНТРОЛЬ: {ok}/{len(cases)}')
    return 0 if ok == len(cases) else 2


def main():
    if '--ctl' in sys.argv:
        return control()
    n = 60
    for a in sys.argv:
        if a.startswith('--n='):
            n = int(a.split('=', 1)[1])
    cards = json.load(open(SNAP, encoding='utf-8'))['cards']
    by_id = {str(c['id']).lower(): c for c in cards}
    locs = re.findall(r'<loc>([^<]+)</loc>', get(SITEMAP))

    def pool(en):
        return [u for u in locs if EV.search(u) and EV.search(u).group(1) in by_id and ('/en/' in u) == en]

    ru, en = pool(False), pool(True)
    print(f'снимок {len(cards)}, sitemap {len(locs)}, RU {len(ru)}, EN {len(en)}')
    random.seed(1184)
    samples = random.sample(ru, min(n, len(ru))) + random.sample(en, min(n, len(en)))

    def check(u):
        c = by_id[EV.search(u).group(1)]
        st = (c.get('start_time') or '')[:5]
        if not st:
            return ('SKIP_NOTIME', u, '', '')
        try:
            html = get(u)
        except Exception as e:
            return ('NET', u, st, str(e)[:40])
        got = first_time(html)
        v = 'OK' if got == st else ('NO_TIME_ON_PAGE' if not got else 'MISMATCH')
        return (v, u, st, got)

    res = []
    with ThreadPoolExecutor(max_workers=10) as ex:
        for r in ex.map(check, samples):
            if r:
                res.append(r)
    print('ВЕРДИКТЫ', dict(Counter(r[0] for r in res)))
    for r in res:
        if r[0] != 'OK':
            print(r[0], '|', r[1], '| exp', r[2], '| got', r[3])
    return 0


if __name__ == '__main__':
    sys.exit(main())
