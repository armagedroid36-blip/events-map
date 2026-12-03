#!/usr/bin/env python3
"""dot-1253 — гигиена robots.txt и HTTP-уровня прода (0 запросов к базе).

Классы:
  ROBOTS_STATUS   — robots.txt не 200
  ROBOTS_NO_SITEMAP — нет директивы Sitemap
  ROBOTS_BAD_SITEMAP — Sitemap указывает не на наш sitemap.xml
  ROBOTS_BLOCK:<path> — Disallow, закрывающий /event/, /assets/, /data/, /sitemap
  HTTP_UPGRADE — http:// отдаёт не 301/308 на https
  WWW_REDIRECT — www не редиректит на apex (или отдаёт не 200/301/308)
  SITEMAP_STATUS — sitemap.xml не 200 / не xml
CONTROL=1 — подмешивает «злой» robots.txt (Disallow: /event/), сенсор обязан его поймать.
"""
import os
import subprocess
import sys

HOST = "mypins.site"
BASE = f"https://{HOST}"
BLOCK_PATHS = ["/event/", "/assets/", "/data/", "/sitemap.xml"]


def fetch(url, head=False):
    cmd = ["curl", "-s", "--max-time", "20", "-A", "Mozilla/5.0 (hermes-dot/1253)"]
    if head:
        cmd += ["-I"]
    else:
        cmd += ["-w", "\n__CODE__%{http_code}"]
    cmd.append(url)
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=30).stdout
    except Exception as e:  # noqa
        return 0, "", {}
    if head:
        code = 0
        for line in out.splitlines():
            if line.startswith("HTTP/"):
                code = int(line.split()[1])
            if line.lower().startswith("location:"):
                return code, "", {"location": line.split(":", 1)[1].strip()}
        return code, "", {}
    if "__CODE__" in out:
        body, _, code_s = out.rpartition("__CODE__")
        try:
            code = int(code_s.strip())
        except ValueError:
            code = 0
        return code, body, {}
    return 0, out, {}


def robots_defects(text):
    d = []
    sitemap_lines = [l for l in text.splitlines() if l.strip().lower().startswith("sitemap:")]
    if not sitemap_lines:
        d.append("ROBOTS_NO_SITEMAP")
    else:
        ok = any(f"{HOST}/sitemap.xml" in l for l in sitemap_lines)
        if not ok:
            d.append("ROBOTS_BAD_SITEMAP:" + sitemap_lines[0].strip())
    for line in text.splitlines():
        s = line.strip()
        if not s.lower().startswith("disallow:"):
            continue
        val = s.split(":", 1)[1].strip()
        if val in ("", "/"):
            if val == "/":
                d.append("ROBOTS_BLOCK:/")
            continue
        for p in BLOCK_PATHS:
            if val.startswith(p) or p.startswith(val.rstrip("*")):
                d.append(f"ROBOTS_BLOCK:{val}")
                break
    return d


def main():
    ctl = os.environ.get("CONTROL") == "1"
    defects = []
    code, body, _ = fetch(f"{BASE}/robots.txt")
    print(f"robots.txt: {code}, {len(body)} б")
    if ctl:
        body = "User-agent: *\nDisallow: /event/\n"
        code = 200
        print("КОНТРОЛЬ: подменён robots.txt с Disallow: /event/")
    if code != 200:
        defects.append(f"ROBOTS_STATUS:{code}")
    else:
        defects += robots_defects(body)
        print("Sitemap-строки:", [l for l in body.splitlines() if l.lower().startswith("sitemap:")])

    # http -> https
    scheme_host = HOST
    code, _, hdr = fetch(f"http://{scheme_host}/", head=True)
    loc = hdr.get("location", "")
    print(f"http://{scheme_host}/ -> {code} {loc}")
    if code not in (301, 308) or not loc.startswith("https://"):
        defects.append(f"HTTP_UPGRADE:{code}:{loc}")

    # www -> apex
    code, _, hdr = fetch(f"https://www.{HOST}/", head=True)
    loc = hdr.get("location", "")
    print(f"https://www.{HOST}/ -> {code} {loc}")
    if code in (301, 308):
        if HOST not in loc or f"www.{HOST}" in loc:
            defects.append(f"WWW_REDIRECT:{code}:{loc}")
    elif code != 200:
        defects.append(f"WWW_REDIRECT:{code}:{loc}")

    # sitemap
    code, body, _ = fetch(f"{BASE}/sitemap.xml")
    print(f"sitemap.xml: {code}, {len(body)} б, <url>: {body.count('<url>')}")
    if code != 200 or "<urlset" not in body:
        defects.append(f"SITEMAP_STATUS:{code}")

    print("ДЕФЕКТЫ:", len(defects))
    for d in defects:
        print(" -", d)
    if ctl:
        caught = any(d.startswith("ROBOTS_BLOCK:/event/") for d in defects)
        print("КОНТРОЛЬ:", "PASS" if caught else "FAIL (сенсор слепой)")
        sys.exit(0 if caught else 2)
    sys.exit(4 if defects else 0)


if __name__ == "__main__":
    main()
