"""dot-1159: вес и кэшируемость ассетов витрины (мобильная скорость).

0 запросов к базе: читает HTML прода и сами ассеты, печатает:
 A) HTML главной/события: размер, число скриптов/стилей, блокирующие скрипты;
 B) каждый ассет: transfer-байты, размер после распаковки, Content-Encoding,
    Cache-Control, content-type;
 C) итог: сколько килобайт тянет первый экран (HTML + CSS + entry JS + шрифты),
    сколько отдаётся сжатым, сколько ассетов кэшируется долго;
 D) картинки страницы события: есть ли width/height (CLS) и loading=lazy.

Контроль сенсора: контрольные URL (свой css-ассет / 404-путь) должны
классифицироваться правильно.
"""
import re, sys, time, os, json, gzip, zlib
import urllib.request, urllib.error

HOST = "https://mypins.site"
UA = {"User-Agent": "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Mobile Safari/537.36",
      "Accept": "*/*"}


def fetch(url, head_only=False, cap=400_000, gz=False):
    headers = dict(UA)
    if gz:
        headers["Accept-Encoding"] = "gzip, deflate, br"
    req = urllib.request.Request(url, method="HEAD" if head_only else "GET", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            body = b"" if head_only else r.read(cap)
            return {"url": url, "status": r.status, "headers": dict(r.headers), "body": body,
                    "err": None}
    except urllib.error.HTTPError as e:
        return {"url": url, "status": e.code, "headers": dict(e.headers or {}), "body": b"", "err": None}
    except Exception as e:
        return {"url": url, "status": 0, "headers": {}, "body": b"", "err": str(e)[:60]}


def dec_size(body, enc):
    enc = (enc or "").lower()
    try:
        if "br" in enc:
            try:
                import brotli  # noqa
                return len(brotli.decompress(body))
            except Exception:
                return len(body) * 4  # оценка
        if "gzip" in enc:
            return len(gzip.decompress(body))
        if "deflate" in enc:
            return len(zlib.decompress(body))
    except Exception:
        pass
    return len(body)


def assets_of(html, base=HOST):
    out = []
    for m in re.finditer(r'<script[^>]*src=["\']([^"\']+)["\']', html):
        tag = m.group(0)
        out.append(("js", m.group(1), tag))
    for m in re.finditer(r'<link[^>]+rel=["\'](stylesheet|modulepreload|preload)["\'][^>]*>', html):
        tag = m.group(0)
        href = re.search(r'href=["\']([^"\']+)["\']', tag)
        if href:
            out.append((m.group(1), href.group(1), tag))
    res, seen = [], set()
    for kind, href, tag in out:
        url = href if href.startswith("http") else base + href
        if url in seen:
            continue
        seen.add(url)
        res.append((kind, url, tag))
    return res


def measure(url):
    r = fetch(url, gz=True, cap=1_500_000)
    h = {k.lower(): v for k, v in r["headers"].items()}
    cl = int(h.get("content-length") or 0)
    enc = h.get("content-encoding", "")
    if not cl and r["body"]:
        cl = len(r["body"])
    return {"url": url, "status": r["status"], "transfer": cl,
            "decoded": dec_size(r["body"], enc) if r["body"] else cl,
            "encoding": enc or "-", "cache": h.get("cache-control", "-"),
            "ctype": h.get("content-type", "-")[:30], "err": r["err"]}


def kb(n):
    return round(n / 1024, 1)


def main():
    print("== A. HTML страниц ==")
    pages = ["/", "/bali/", "/cyprus/"]
    htmls = {}
    for p in pages:
        r = fetch(HOST + p)
        h = {k.lower(): v for k, v in r["headers"].items()}
        htmls[p] = (r["body"].decode("utf-8", "ignore"), h.get("content-length"), h.get("content-encoding"))
        body = htmls[p][0]
        css_n = body.count("rel=\"stylesheet\"") + body.count("rel='stylesheet'")
        print(f"{p:12} status={r['status']} bytes={h.get('content-length') or len(r['body'])} "
              f"enc={h.get('content-encoding','-')} html={kb(len(body))}КБ "
              f"script={len(re.findall(r'<script', body))} css={css_n} "
              f"img={len(re.findall(r'<img', body))}")

    print("\n== B. Ассеты главной ==")
    a = assets_of(htmls["/"][0])
    tot_t = tot_d = 0
    rows = []
    for kind, url, tag in a:
        m = measure(url)
        rows.append((kind, m, tag))
        tot_t += m["transfer"]
        tot_d += m["decoded"]
        print(f"{kind:13} {m['status']} transfer={kb(m['transfer']):>7}КБ decoded={kb(m['decoded']):>7}КБ "
              f"enc={m['encoding']:<6} cache={m['cache'][:28]:<28} {url.split('/')[-1][:40]}")

    print(f"\nитого ассетов: {len(rows)}  transfer={kb(tot_t)}КБ  decoded={kb(tot_d)}КБ")
    blocking = [t for k, m, t in rows if k == "js" and not re.search(r'\b(defer|async|type=["\']module["\'])', t)]
    print("блокирующих скриптов (без defer/async/module):", len(blocking))
    for t in blocking[:5]:
        print("   ", t[:120])
    compressed = sum(1 for k, m, t in rows if m["encoding"] not in ("-", ""))
    print(f"сжатых ассетов: {compressed}/{len(rows)}")
    long_cache = sum(1 for k, m, t in rows if re.search(r'max-age=(\d+)', m["cache"] or "") and
                     int(re.search(r'max-age=(\d+)', m["cache"]).group(1)) >= 86400)
    print(f"ассетов с кэшем >=1 суток: {long_cache}/{len(rows)}")

    print("\n== C. Шрифты/иконки в HTML ==")
    fonts = set(re.findall(r'https?://[^"\')]+\.(?:woff2?|ttf|otf)', htmls["/"][0]))
    print("внешних шрифтов в HTML:", len(fonts))
    for u in list(fonts)[:6]:
        m = measure(u)
        print(f"  {m['status']} transfer={kb(m['transfer'])}КБ {u.split('/')[-1][:40]}")
    inline_css = sum(len(x) for x in re.findall(r'<style[^>]*>(.*?)</style>', htmls["/"][0], re.S))
    print("inline <style> байт:", inline_css)

    print("\n== D. Картинки страницы события (CLS) ==")
    # берём первую event-ссылку с главной
    ev = re.search(r'href=["\'](/event/[^"\']+)["\']', htmls["/"][0])
    if ev:
        r = fetch(HOST + ev.group(1))
        body = r["body"].decode("utf-8", "ignore")
        print("страница:", ev.group(1)[:70], "status:", r["status"], "html:", kb(len(body)), "КБ")
        imgs = re.findall(r'<img[^>]*>', body)
        print("тегов img:", len(imgs))
        no_dim = [t for t in imgs if not (re.search(r'\bwidth=', t) and re.search(r'\bheight=', t))]
        lazy = [t for t in imgs if 'loading="lazy"' in t]
        print("без width+height (сдвиг вёрстки):", len(no_dim), "| с loading=lazy:", len(lazy))
        for t in imgs[:5]:
            print("   ", t[:140])
    else:
        print("event-ссылка на главной не найдена (SPA-рендер?)")

    print("\n== КОНТРОЛЬ СЕНСОРА ==")
    ctl = measure(HOST + "/assets/does-not-exist-1159.js")
    print("контроль 404:", ctl["status"], "(ожидание 404)" if ctl["status"] == 404 else "(ОШИБКА СЕНСОРА)")
    if rows:
        print("контроль живого ассета:", rows[0][1]["status"], "(ожидание 200)")


if __name__ == "__main__":
    main()
