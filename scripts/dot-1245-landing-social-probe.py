#!/usr/bin/env python3
"""dot-1245: соц-мета (title/description/og:*/twitter:card) ПОСАДОЧНЫХ страниц прода.

0 запросов к базе: sitemap прода -> посадочные (город, город/категория, город/месяц)
-> HTML -> проверка title, meta description, og:title, og:description, og:image, twitter:card.

Класс: у посадочных нет соц-карточки (пустой сниппет при шаринге в мессенджерах).
Контроль: CONTROL=1 прогоняет analyse() на сфабрикованном HTML без og:image/description
(обязан дать ровно эти провалы) и на полном (обязан не дать ни одного).
"""
import os, re, random, sys, urllib.request

UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                    '(KHTML, like Gecko) Chrome/125 Safari/537.36'}
BASE = 'https://mypins.site'
SAMPLE = int(os.environ.get('SAMPLE', '16'))
SEED = int(os.environ.get('SEED', '1245'))


def get(url, timeout=20):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read().decode('utf-8', 'replace')


def field(html, pat):
    m = re.search(pat, html, re.I | re.S)
    return m.group(1).strip() if m else ''


def analyse(html):
    """Возвращает список провалов по соц-мете страницы."""
    fails = []
    title = field(html, r'<title[^>]*>(.*?)</title>')
    desc = field(html, r'<meta[^>]+name="description"[^>]+content="([^"]*)"')
    ogt = field(html, r'<meta[^>]+property="og:title"[^>]+content="([^"]*)"')
    ogd = field(html, r'<meta[^>]+property="og:description"[^>]+content="([^"]*)"')
    ogi = field(html, r'<meta[^>]+property="og:image"[^>]+content="([^"]*)"')
    tw = field(html, r'<meta[^>]+name="twitter:card"[^>]+content="([^"]*)"')
    if not title: fails.append('NO_TITLE')
    if len(desc) < 50: fails.append('SHORT_DESC')
    if not ogt: fails.append('NO_OG_TITLE')
    if len(ogd) < 50: fails.append('SHORT_OG_DESC')
    if not ogi: fails.append('NO_OG_IMAGE')
    if tw not in ('summary', 'summary_large_image'): fails.append('NO_TW_CARD')
    return fails


def is_landing(u):
    path = u.replace(BASE, '')
    if any(x in path for x in ('/event/', '/blog/', '/org/', '/en/', '/assets/', '/data/')):
        return False
    segs = [s for s in path.split('/') if s]
    return len(segs) <= 2


def control():
    full = ('<title>Концерты на Бали — События на карте</title>'
            '<meta name="description" content="' + 'ж' * 120 + '">'
            '<meta property="og:title" content="Концерты на Бали">'
            '<meta property="og:description" content="' + 'ж' * 120 + '">'
            '<meta property="og:image" content="https://mypins.site/logo.png">'
            '<meta name="twitter:card" content="summary_large_image">')
    broken = ('<title>Концерты на Бали</title>'
              '<meta name="description" content="коротко">'
              '<meta property="og:title" content="Концерты на Бали">'
              '<meta property="og:description" content="мало">')
    a, b = analyse(full), analyse(broken)
    ok = (a == [] and b == ['SHORT_DESC', 'SHORT_OG_DESC', 'NO_OG_IMAGE', 'NO_TW_CARD'])
    print('CONTROL: полная ->', a, '| битая ->', b)
    print('CONTROL:', 'PASS' if ok else 'FAIL')
    return 0 if ok else 4


def main():
    if os.environ.get('CONTROL') == '1':
        return control()
    st, body = get(BASE + '/sitemap.xml')
    urls = re.findall(r'<loc>([^<]+)</loc>', body)
    land = [u for u in urls if is_landing(u)]
    print('sitemap URL', len(urls), '| посадочных', len(land))
    random.seed(SEED)
    sample = random.sample(land, min(SAMPLE, len(land)))
    for u in (BASE + '/bali/', BASE + '/cyprus/', BASE + '/nha-trang/', BASE + '/da-nang/'):
        if u in land and u not in sample:
            sample.append(u)
    problems = 0
    for u in sample:
        try:
            st, html = get(u)
        except Exception as e:
            print('NET', u, e)
            continue
        fails = analyse(html)
        if fails:
            problems += 1
        print(st, u.replace(BASE, ''), 'FAIL=' + ','.join(fails) if fails else 'OK')
    print('проверено', len(sample), '| проблемных', problems)
    return 0 if problems == 0 else 3


if __name__ == '__main__':
    sys.exit(main())
