#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CDP-проверка недельных посадочных (задача 1764): статика == SPA по текстам.

412px mobile: до клика виден статический блок #seo-week-block, после клика
«Открыть афишу» — SPA. Сравниваем intro (первый <p> после h1), абзац
«Остальные K из N» (p.seo-week-more), тексты FAQ (<details>) и title.

Запуск:
  python scripts/dot-1764-cdp-week-text-check.py --base http://127.0.0.1:4173
"""
import argparse, json, os, subprocess, sys, tempfile, time, urllib.request
import websockets.sync.client as ws

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


def cdp_call(wsock, mid, method, params=None):
    wsock.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
    deadline = time.time() + 30
    while time.time() < deadline:
        msg = json.loads(wsock.recv(timeout=20))
        if msg.get("id") == mid:
            if "error" in msg:
                raise RuntimeError(f"{method}: {msg['error']}")
            return msg.get("result", {})
    raise RuntimeError(f"{method}: timeout")


def evaluate(wsock, mid, expr):
    r = cdp_call(wsock, mid, "Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
    return r.get("result", {}).get("value")


GRAB = r"""
(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const scope = document.querySelector('#seo-week-block') || document.querySelector('main') || document.body;
  const h1 = scope.querySelector('h1');
  const introP = h1 ? h1.nextElementSibling : null;
  const more = scope.querySelector('p.seo-week-more');
  const faq = [...scope.querySelectorAll('details')].map(d => norm(d.textContent));
  const btn = [...scope.querySelectorAll('button')].find(b => /Открыть афишу|Open the lineup/i.test(b.textContent || ''));
  const r = btn ? btn.getBoundingClientRect() : null;
  return JSON.stringify({
    title: document.title,
    h1: document.querySelectorAll('h1').length,
    staticBlock: !!document.querySelector('#seo-week-block'),
    rootKids: document.querySelector('#root') ? document.querySelector('#root').children.length : -1,
    intro: norm(introP ? introP.textContent : ''),
    more: more ? norm(more.textContent) : null,
    moreHref: more && more.querySelector('a') ? more.querySelector('a').getAttribute('href') : null,
    faq,
    btn: btn ? {text: norm(btn.textContent), w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2)} : null,
    li: scope.querySelectorAll('ul li').length,
  });
})()
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:4173")
    ap.add_argument("--paths", default="/bali/this-week/,/cyprus/this-week/,/da-nang/this-week/,/en/bali/this-week/")
    ap.add_argument("--proxy", default="", help="напр. http://127.0.0.1:10809 — если сайт недоступен по системному DNS")
    a = ap.parse_args()
    urls = [a.base.rstrip("/") + p for p in a.paths.split(",")]

    profile = tempfile.mkdtemp(prefix="edge1764_")
    proc = subprocess.Popen([
        EDGE, "--headless=new", "--disable-gpu", "--remote-debugging-port=0",
        f"--user-data-dir={profile}", "--window-size=412,915", "--no-first-run", "--disable-extensions",
        *([f"--proxy-server={a.proxy}"] if a.proxy else []),
        "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    port = None
    for _ in range(60):
        p = os.path.join(profile, "DevToolsActivePort")
        if os.path.exists(p):
            try:
                port = int(open(p).read().split()[0]); break
            except Exception:
                pass
        time.sleep(0.5)
    if not port:
        print("CDP порт не поднялся"); proc.kill(); sys.exit(1)
    time.sleep(1.0)
    targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10).read())
    page = next(t for t in targets if t.get("type") == "page")
    wsurl = page["webSocketDebuggerUrl"]

    mid = 0
    fails = 0
    try:
        with ws.connect(wsurl, max_size=50 * 1024 * 1024, open_timeout=30) as wsock:
            mid += 1; cdp_call(wsock, mid, "Page.enable")
            mid += 1; cdp_call(wsock, mid, "Runtime.enable")
            mid += 1; cdp_call(wsock, mid, "Emulation.setDeviceMetricsOverride", {"width": 412, "height": 915, "deviceScaleFactor": 2, "mobile": True})
            for url in urls:
                mid += 1; cdp_call(wsock, mid, "Page.navigate", {"url": url})
                t0 = time.time()
                while time.time() - t0 < 25:
                    mid += 1
                    if evaluate(wsock, mid, "document.readyState") == "complete":
                        break
                    time.sleep(0.5)
                time.sleep(2.5)
                mid += 1
                before = json.loads(evaluate(wsock, mid, GRAB))
                if before.get("btn"):
                    for t in ("mousePressed", "mouseReleased"):
                        mid += 1
                        cdp_call(wsock, mid, "Input.dispatchMouseEvent", {"type": t, "x": before["btn"]["x"], "y": before["btn"]["y"], "button": "left", "clickCount": 1})
                    time.sleep(4.5)
                mid += 1
                after = json.loads(evaluate(wsock, mid, GRAB))
                checks = {
                    "до клика статический блок": before["staticBlock"] is True,
                    "до клика кнопка 168x48 (RU) / видна": bool(before.get("btn")) and before["btn"]["h"] == 48,
                    "h1 == 1 (до)": before["h1"] == 1,
                    "после клика SPA смонтирован": after["rootKids"] >= 1 and after["staticBlock"] is False,
                    "h1 == 1 (после)": after["h1"] == 1,
                    "title совпадает": before["title"] == after["title"],
                    "intro совпадает": before["intro"] == after["intro"],
                    "«Остальные» совпадает": before["more"] == after["more"],
                    "FAQ совпадает": before["faq"] == after["faq"],
                    "li одинаково": before["li"] == after["li"],
                }
                bad = [k for k, v in checks.items() if not v]
                fails += len(bad)
                print(json.dumps({
                    "url": url, "ok": not bad, "bad": bad,
                    "title": before["title"], "li": before["li"],
                    "intro": before["intro"][:180],
                    "more": before["more"],
                    "moreHref": before["moreHref"],
                    "faq_ru": before["faq"][:1],
                }, ensure_ascii=False))
                if bad:
                    print("   BEFORE:", json.dumps({k: before[k] for k in ("intro", "more", "faq")}, ensure_ascii=False)[:600])
                    print("   AFTER: ", json.dumps({k: after[k] for k in ("intro", "more", "faq")}, ensure_ascii=False)[:600])
    finally:
        try:
            proc.terminate()
        except Exception:
            pass
    print(f"\nИТОГ: провалов {fails}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
