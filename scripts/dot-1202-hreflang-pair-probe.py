# -*- coding: utf-8 -*-
"""
Зонд 1202: взаимность hreflang между RU- и EN-версиями страниц событий.

Что проверяет на каждой странице из выборки RU-событий (sitemap прода):
  - есть self-ссылка hreflang="ru" = canonical страницы;
  - есть hreflang="x-default";
  - hreflang="en" ведёт на живую страницу, у которой hreflang="ru" возвращает
    canonical проверяемой (взаимность пары).

Замер 1202 (20 страниц, seed 1202): проблем 0 => класс закрыт, повторно не
мерить без правок пререндера (hreflang собирается в eventMeta, офлайн).

0 запросов к базе Supabase: только sitemap + HTML прода. hosts третьих сторон
(megatix и т.п.) здесь не дёргаются.
"""
import re, random, sys, urllib.request, gzip
BASE = "https://mypins.site"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"

def get(u):
    r = urllib.request.Request(u, headers={"User-Agent": UA, "Accept": "text/html", "Accept-Language": "ru,en"})
    with urllib.request.urlopen(r, timeout=25) as resp:
        data = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            data = gzip.decompress(data)
        return resp.status, data.decode("utf-8", "ignore")

st, body = get(BASE + "/sitemap.xml")
urls = re.findall(r"<loc>([^<]+)</loc>", body)
ru = [u for u in urls if re.search(r"/event/[0-9a-f-]{8}", u) and "/en/" not in u]
en = [u for u in urls if "/en/event/" in u]
print("sitemap", st, "urls", len(urls), "ru", len(ru), "en", len(en))
random.seed(1202)
sample = random.sample(ru, min(20, len(ru)))
bad = []
checked = 0
for u in sample:
    try:
        st, html = get(u)
    except Exception as e:
        print("NET", u, e)
        continue
    hl = dict()
    for m in re.finditer(r'<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"', html):
        hl[m.group(1)] = m.group(2)
    can = re.search(r'<link rel="canonical" href="([^"]+)"', html)
    canon = can.group(1) if can else ""
    checked += 1
    probs = []
    if "ru" not in hl: probs.append("no-ru")
    if "x-default" not in hl: probs.append("no-xdef")
    if "ru" in hl and hl["ru"].rstrip("/") != (canon or u).rstrip("/"):
        probs.append("ru!=canon")
    if "en" in hl:
        try:
            st2, h2 = get(hl["en"])
            hl2 = dict((m.group(1), m.group(2)) for m in re.finditer(r'<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"', h2))
            if hl2.get("ru", "").rstrip("/") != (canon).rstrip("/"):
                probs.append("en->ru-mismatch")
        except Exception as e:
            probs.append("en-net")
    else:
        probs.append("no-en(no-pair?)")
    if probs:
        bad.append((u, probs, hl))
print("checked", checked, "with-problems", len(bad))
for u, p, hl in bad[:8]:
    print("BAD", u, p)
