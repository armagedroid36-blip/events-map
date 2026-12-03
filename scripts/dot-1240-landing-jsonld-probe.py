#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сенсор 1240: структурированная разметка ПОСАДОЧНЫХ страниц (город, город+категория).

0 запросов к базе: sitemap прода -> посадочные URL (глубина <= 2, без /event/, /en/, /blog/)
-> HTML -> все блоки ld+json -> разбор узлов.

Проверяется:
  BAD_JSON      — блок не парсится (Google такую разметку выкидывает);
  NO_JSONLD     — ни одного блока (посадочная без разметки);
  FIELD:BC      — BreadcrumbList есть, но пустой/без name|item у элемента;
  FIELD:BC_LAST — последний хлебный элемент не совпадает с canonical страницы;
  FIELD:IL      — ItemList есть, но numberOfItems не совпадает с числом itemListElement;
  FIELD:IL_MISS — страница реально печатает ссылки на события, а ItemList пуст/отсутствует.

Информационно (не дефект): какие @type есть, сколько ссылок /event/ на странице.

CONTROL=1 — проверяет analyse() на сфабрикованном HTML (валидная / битый JSON /
битый breadcrumb / пустой ItemList при живых ссылках) и падает, если датчик слепой.
"""
import os
import re
import sys
import json
import random
import urllib.request
import urllib.error

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124 Safari/537.36")
SAMPLE = int(os.environ.get("SAMPLE", "20"))
SEED = int(os.environ.get("SEED", "1240"))
CONTROL = os.environ.get("CONTROL") == "1"

LD_RE = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.S | re.I)
CANON_RE = re.compile(r'<link[^>]+rel=["\']canonical["\'][^>]+href=["\']([^"\']+)', re.I)
EVLINK_RE = re.compile(r'href=["\'](?:https://mypins\.site)?(/event/|/en/event/)[^"\']*["\']', re.I)


def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "ru,en;q=0.8",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:
        return 0, ""


def walk(node, out):
    """Собирает все объекты разметки рекурсивно (itemListElement/@graph/...)."""
    if isinstance(node, dict):
        out.append(node)
        for v in node.values():
            walk(v, out)
    elif isinstance(node, list):
        for v in node:
            walk(v, out)


def analyse(html):
    """Возвращает dict: classes[], types[], evlinks, canonical."""
    res = {"classes": [], "types": [], "evlinks": 0, "canonical": ""}
    m = CANON_RE.search(html)
    if m:
        res["canonical"] = m.group(1).strip()
    res["evlinks"] = len(EVLINK_RE.findall(html))
    blocks = LD_RE.findall(html)
    if not blocks:
        res["classes"].append("NO_JSONLD")
        return res
    nodes = []
    for raw in blocks:
        try:
            data = json.loads(raw.strip())
        except Exception:
            res["classes"].append("BAD_JSON")
            continue
        walk(data, nodes)
    types = set()
    for n in nodes:
        t = n.get("@type")
        if isinstance(t, list):
            types.update(str(x) for x in t)
        elif t:
            types.add(str(t))
    res["types"] = sorted(types)
    bc = [n for n in nodes if n.get("@type") == "BreadcrumbList"]
    il = [n for n in nodes if n.get("@type") == "ItemList"]
    if bc:
        items = []
        for b in bc:
            items.extend(b.get("itemListElement") or [])
        if not items:
            res["classes"].append("FIELD:BC")
        else:
            bad = [i for i in items if not isinstance(i, dict) or not i.get("name")
                   or not (i.get("item") or isinstance(i.get("item"), dict))]
            if bad:
                res["classes"].append("FIELD:BC")
            last = items[-1] if isinstance(items[-1], dict) else {}
            last_url = last.get("item") if isinstance(last.get("item"), str) else (
                (last.get("item") or {}).get("@id") if isinstance(last.get("item"), dict) else "")
            can = res["canonical"]
            if can and last_url:
                a = can.rstrip("/")
                b = str(last_url).rstrip("/")
                if a != b and not b.endswith(a):
                    res["classes"].append("FIELD:BC_LAST")
    if il:
        for x in il:
            elems = x.get("itemListElement") or []
            num = x.get("numberOfItems")
            if isinstance(num, int) and num != len(elems):
                res["classes"].append("FIELD:IL")
            if res["evlinks"] > 0 and len(elems) == 0:
                res["classes"].append("FIELD:IL_MISS")
    elif res["evlinks"] > 0:
        res["classes"].append("FIELD:IL_MISS")
    return res


def control():
    html_ok = (
        '<link rel="canonical" href="https://mypins.site/bali/">'
        '<a href="/event/aaa/">x</a>'
        '<script type="application/ld+json">'
        '{"@type":"BreadcrumbList","itemListElement":['
        '{"@type":"ListItem","position":1,"name":"Главная","item":"https://mypins.site/"},'
        '{"@type":"ListItem","position":2,"name":"Бали","item":"https://mypins.site/bali/"}]}'
        '</script>'
        '<script type="application/ld+json">'
        '{"@type":"ItemList","numberOfItems":1,"itemListElement":[{"@type":"ListItem","position":1,'
        '"name":"x","url":"https://mypins.site/event/aaa/"}]}</script>')
    html_badjson = ('<link rel="canonical" href="https://mypins.site/bali/">'
                    '<script type="application/ld+json">{oops}</script>')
    html_bc = ('<link rel="canonical" href="https://mypins.site/bali/">'
               '<script type="application/ld+json">'
               '{"@type":"BreadcrumbList","itemListElement":[{"name":""}]}</script>')
    html_il = ('<link rel="canonical" href="https://mypins.site/bali/">'
               '<a href="/event/aaa/">x</a>'
               '<script type="application/ld+json">'
               '{"@type":"ItemList","numberOfItems":0,"itemListElement":[]}</script>')
    cases = [("ok", html_ok, []),
             ("badjson", html_badjson, ["BAD_JSON"]),
             ("bc", html_bc, ["FIELD:BC"]),
             ("il", html_il, ["FIELD:IL_MISS"])]
    fails = 0
    for name, html, want in cases:
        got = analyse(html)["classes"]
        ok = all(w in got for w in want) and (want or not got)
        print("CTRL %-8s want=%s got=%s %s" % (name, want, got, "PASS" if ok else "FAIL"))
        if not ok:
            fails += 1
    print("CONTROL: %d/%d PASS" % (len(cases) - fails, len(cases)))
    sys.exit(0 if fails == 0 else 1)


def sitemap_urls():
    st, body = fetch(BASE + "/sitemap.xml")
    if st != 200:
        print("SITEMAP FAIL", st)
        sys.exit(2)
    return re.findall(r"<loc>\s*([^<]+?)\s*</loc>", body)


def is_landing(u):
    p = u.split(BASE, 1)[-1].strip("/")
    if not p:
        return False
    seg = p.split("/")
    if len(seg) > 2:
        return False
    if any(s in ("event", "en", "blog", "org", "about") for s in seg):
        return False
    return True


def main():
    if CONTROL:
        control()
    urls = [u for u in sitemap_urls() if u.startswith(BASE)]
    land = sorted(set(u for u in urls if is_landing(u)))
    print("sitemap: %d URL, посадочных: %d" % (len(urls), len(land)))
    random.seed(SEED)
    sample = random.sample(land, min(SAMPLE, len(land)))
    stat = {"ok": 0}
    alltypes = {}
    rows = []
    for u in sample:
        st, html = fetch(u)
        if st != 200:
            rows.append((u, st, ["NET:%d" % st], [], 0))
            continue
        r = analyse(html)
        cls = sorted(set(r["classes"]))
        for t in r["types"]:
            alltypes[t] = alltypes.get(t, 0) + 1
        rows.append((u, st, cls, r["types"], r["evlinks"]))
    bad = 0
    for u, st, cls, types, ev in rows:
        flag = "OK " if not cls else "BAD"
        if cls:
            bad += 1
        else:
            stat["ok"] += 1
        print("%s %s st=%s evlinks=%d types=%s %s"
              % (flag, u.replace(BASE, ""), st, ev, ",".join(types) or "-",
                 ",".join(cls)))
    print("TYPE-COUNT:", json.dumps(alltypes, ensure_ascii=False, sort_keys=True))
    print("ИТОГ: страниц %d, OK %d, проблемных %d" % (len(rows), stat["ok"], bad))
    sys.exit(0 if bad == 0 else 4)


if __name__ == "__main__":
    main()
