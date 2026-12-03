#!/usr/bin/env python3
"""dot-1252: живость и вес КАРТИНОК на живых страницах событий прода.
0 запросов к базе. sitemap -> выборка RU /event/ -> <img src> -> статус картинки
БЕЗ редирект-плута: OK / DEAD(404,410) / BLOCK(403,429,503) / NOT_IMAGE / NET(000,таймаут).
CONTROL=1 подставляет заведомо мёртвую картинку и живой logo.png в начало выборки.
SAMPLE=N (по умолчанию 25), SEED=...
"""
import os, re, sys, random, hashlib, urllib.request, urllib.error, collections
from concurrent.futures import ThreadPoolExecutor

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
SAMPLE = int(os.environ.get("SAMPLE", "25"))
SEED = int(os.environ.get("SEED", "1252"))
CTL = "CONTROL=1" in os.environ or "--ctl" in sys.argv


def fetch(u, timeout=40):
    req = urllib.request.Request(u, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def curl_probe(u):
    """Фолбэк через curl: urllib на части CDN не дочитывает тело (WS/Cloudflare)."""
    import subprocess, tempfile, os as _os
    fd, path = tempfile.mkstemp(suffix=".img")
    _os.close(fd)
    try:
        out = subprocess.run(["curl", "-sS", "-m", "30", "-A", UA, "-o", path,
                              "-w", "%{http_code} %{content_type} %{size_download}", u],
                             capture_output=True, text=True, timeout=40)
        parts = (out.stdout or "").split()
        if len(parts) < 3:
            return ("NET", "curl:" + (out.stderr or "")[:40], 0, u)
        code, ct, size = parts[0], parts[1].split(";")[0].lower(), int(parts[2] or 0)
        if code in ("404", "410"):
            return ("DEAD", f"http{code}", 0, u)
        if code.startswith("2") and ct.startswith("image/"):
            return ("OK", ct, size, u)
        if code.startswith("2"):
            return ("NOT_IMAGE", ct or "?", size, u)
        if code in ("403", "429", "451", "503"):
            return ("BLOCK", f"http{code}", 0, u)
        return ("NET", f"http{code}", 0, u)
    except Exception as e:
        return ("NET", "curl:" + type(e).__name__, 0, u)
    finally:
        try:
            _os.remove(path)
        except OSError:
            pass


def probe_img(u, _tries=2):
    """-> (class, content_type, bytes, final_url)"""
    last = None
    for _ in range(_tries):
        try:
            req = urllib.request.Request(u, headers={"User-Agent": UA, "Accept": "image/*,*/*"})
            with urllib.request.urlopen(req, timeout=30) as r:
                ct = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                data = r.read(3_000_000)
                n = len(data)
                if n == 0:
                    ln = r.headers.get("Content-Length")
                    n = int(ln) if ln and ln.isdigit() else 0
                if not ct.startswith("image/"):
                    return "NOT_IMAGE", ct, n, r.geturl()
                return "OK", ct, n, r.geturl()
        except urllib.error.HTTPError as e:
            code = e.code
            if code in (404, 410):
                return "DEAD", f"http{code}", 0, u
            if code in (403, 429, 451, 503):
                return "BLOCK", f"http{code}", 0, u
            last = ("NET", f"http{code}", 0, u)
        except Exception as e:
            last = ("NET", type(e).__name__, 0, u)
    return curl_probe(u)


def main():
    _, xml = fetch("https://mypins.site/sitemap.xml")
    locs = re.findall(r"<loc>\s*(.*?)\s*</loc>", xml.decode("utf-8", "replace"), re.S)
    ev = [l for l in locs if "/event/" in l and not l.rstrip("/").endswith("/en")]
    ev = [l for l in ev if "/en/event/" not in l]
    if len(ev) < 5:
        print(f"СБОЙ ЗАМЕРА: событийных URL {len(ev)}"); sys.exit(3)
    random.seed(SEED)
    sample = random.sample(ev, min(SAMPLE, len(ev)))

    imgs, pages_with_img, page_ids = [], 0, set()
    for u in sample:
        try:
            _, html = fetch(u)
        except Exception:
            continue
        h = html.decode("utf-8", "replace")
        srcs = re.findall(r'<img\b[^>]*?\bsrc="([^"]+)"', h, re.I)
        srcs = [s for s in srcs if not s.startswith("data:")]
        if srcs:
            pages_with_img += 1
            page_ids.add(u)
            for s in srcs:
                imgs.append(s)

    if CTL:
        imgs = ["https://mypins.site/ctl-no-such-image.jpg", "https://mypins.site/logo.png"] + imgs
        page_ids.add("CTL")

    uniq = sorted(set(imgs))
    res = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        for u, r in zip(uniq, ex.map(probe_img, uniq)):
            res[u] = r

    cls = collections.Counter(r[0] for r in res.values())
    total = sum(r[2] for r in res.values() if r[0] == "OK")
    hosts = collections.Counter(re.sub(r"^https?://([^/]+).*$", r"\1", u) for u in uniq)
    heavy = sorted(((r[2], u) for u, r in res.items() if r[0] == "OK"), reverse=True)[:5]

    print(f"страниц проверено: {len(sample)}  с картинками: {pages_with_img}")
    print(f"<img> тегов: {len(imgs)}  уникальных URL: {len(uniq)}")
    print("классы:", dict(cls))
    print(f"суммарный вес читаемых картинок: {total} б ({total/1024:.0f} КБ)")
    print("хосты:", dict(hosts.most_common(8)))
    for n, u in heavy:
        print(f"  {n:>8} б  {u[:110]}")
    bad = [(u, res[u][1]) for u in uniq if res[u][0] in ("DEAD", "NOT_IMAGE")]
    for u, why in bad[:10]:
        print("BAD:", why, u[:120])
    for u in uniq:
        if res[u][0] == "NET":
            print("NET:", res[u][1], u[:120])
    if CTL:
        ok = res.get("https://mypins.site/ctl-no-such-image.jpg", ("",))[0] == "DEAD" and \
             res.get("https://mypins.site/logo.png", ("",))[0] == "OK"
        print("КОНТРОЛЬ:", "PASS" if ok else "ПРОВАЛ")
        sys.exit(0 if ok else 4)
    dead_share = (cls["DEAD"] + cls["NOT_IMAGE"]) / max(1, len(uniq))
    print("ВЕРДИКТ:", "OK" if dead_share == 0 else f"ДЕФЕКТ {dead_share:.0%}")
    sys.exit(0 if dead_share == 0 else 4)


if __name__ == "__main__":
    main()
