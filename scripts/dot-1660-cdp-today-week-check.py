#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CDP-проверка датовых посадочных (задача 1660): статика == SPA по датам.

Открывает headless Edge (вьюпорт 412x915 mobile), грузит URL, снимает
состояние ДО действия (статический блок, h1, кнопка «Открыть афишу»),
нажимает кнопку, ждёт гидратацию SPA и снимает состояние ПОСЛЕ.
Печатает JSON по каждому URL. Запуск:
  python scripts/dot-1660-cdp-today-week-check.py [--base http://127.0.0.1:4173]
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


def evaluate(wsock, mid, expr):
    r = cdp_call(wsock, mid, "Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
    return r.get("result", {}).get("value")


def snapshot_js():
    return r"""
(() => {
  const btn = [...document.querySelectorAll('button')].find(b => /Открыть афишу|Open the lineup/i.test(b.textContent || ''));
  const r = btn ? btn.getBoundingClientRect() : null;
  const main = document.querySelector('h1');
  return JSON.stringify({
    title: document.title,
    h1: document.querySelectorAll('h1').length,
    h1text: main ? main.textContent.trim() : null,
    staticBlock: !!document.querySelector('#seo-today-block,#seo-week-block'),
    rootKids: document.querySelector('#root') ? document.querySelector('#root').children.length : -1,
    btn: btn ? {text: btn.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2)} : null,
    links: document.querySelectorAll('#seo-today-block a, #seo-week-block a').length,
    bodyHead: (document.body.innerText || '').slice(0, 160).replace(/\s+/g, ' '),
  });
})()
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:4173")
    ap.add_argument("--width", type=int, default=412)
    ap.add_argument("--height", type=int, default=915)
    ap.add_argument("--mobile", default="1")
    ap.add_argument("--paths", default="/bali/today/,/bali/this-week/,/da-nang/today/,/nicosia/today/,/en/bali/today/")
    a = ap.parse_args()
    urls = [a.base.rstrip("/") + p for p in a.paths.split(",")]
    mobile = a.mobile == "1"

    profile = tempfile.mkdtemp(prefix="edge1660_")
    proc = subprocess.Popen([
        EDGE, "--headless=new", "--disable-gpu", "--remote-debugging-port=0",
        f"--user-data-dir={profile}", "--window-size=1280,900", "--no-first-run",
        "--disable-extensions", "about:blank",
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
        print("не поднялся CDP-порт"); proc.kill(); sys.exit(1)
    time.sleep(1.0)
    targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10).read())
    page = next(t for t in targets if t.get("type") == "page")
    wsurl = page["webSocketDebuggerUrl"]

    mid = 0
    out = []
    try:
        with ws.connect(wsurl, max_size=50 * 1024 * 1024, open_timeout=30) as wsock:
            mid += 1; cdp_call(wsock, mid, "Page.enable")
            mid += 1; cdp_call(wsock, mid, "Runtime.enable")
            mid += 1; cdp_call(wsock, mid, "Emulation.setDeviceMetricsOverride", {
                "width": a.width, "height": a.height, "deviceScaleFactor": 2 if mobile else 1, "mobile": mobile,
            })
            for url in urls:
                errs = []
                mid += 1; cdp_call(wsock, mid, "Page.navigate", {"url": url})
                t0 = time.time()
                while time.time() - t0 < 25:
                    mid += 1
                    st = evaluate(wsock, mid, "document.readyState")
                    if st == "complete":
                        break
                    time.sleep(0.5)
                time.sleep(2.5)
                # подтянуть накопленные исключения консоли
                mid += 1
                before = json.loads(evaluate(wsock, mid, snapshot_js()))
                after = None
                if before.get("btn"):
                    mid += 1
                    cdp_call(wsock, mid, "Input.dispatchMouseEvent", {"type": "mousePressed", "x": before["btn"]["x"], "y": before["btn"]["y"], "button": "left", "clickCount": 1})
                    mid += 1
                    cdp_call(wsock, mid, "Input.dispatchMouseEvent", {"type": "mouseReleased", "x": before["btn"]["x"], "y": before["btn"]["y"], "button": "left", "clickCount": 1})
                    time.sleep(4.0)
                else:
                    time.sleep(1.0)
                mid += 1
                after = json.loads(evaluate(wsock, mid, snapshot_js()))
                out.append({"url": url, "vw": f'{a.width}x{a.height}', "before": before, "after": after})
                print(json.dumps({"url": url, "before": before, "after": after}, ensure_ascii=False))
    finally:
        try:
            proc.terminate()
        except Exception:
            pass


if __name__ == "__main__":
    main()
