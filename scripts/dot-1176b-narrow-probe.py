#!/usr/bin/env python3
"""Зонд 1176b: узкий экран 320x568 (iPhone SE 1-го пок.) — оверфлоу на той же SPA-странице."""
import asyncio, json, os, sys, urllib.request
import websockets

PORT = int(os.environ.get('CDP_PORT', '9247'))
MEASURE = r"""(() => {
  const W = window.innerWidth;
  const doc = document.documentElement;
  const over = [];
  document.querySelectorAll('body *').forEach(el => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') return;
    if (el.closest('svg')) return;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return;
    if (r.right > W + 1.5 || r.left < -1.5) over.push({tag: el.tagName.toLowerCase(), cls: (el.className||'').toString().slice(0,36), right: Math.round(r.right), w: Math.round(r.width), txt: (el.innerText||'').replace(/\s+/g,' ').trim().slice(0,34)});
  });
  over.sort((a,b)=>b.right-a.right);
  return JSON.stringify({innerWidth: W, docScrollW: doc.scrollWidth, hOverflow: doc.scrollWidth - W, overflowCount: over.length, overflow: over.slice(0,6), markers: document.querySelectorAll('.event-marker').length});
})()"""


async def probe():
    tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json', timeout=10))
    page = [t for t in tabs if t.get('type') == 'page' and 'mypins.site' in t.get('url', '')][0]
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2 ** 26) as ws:
        seq = 0

        async def send(method, params):
            nonlocal seq
            seq += 1
            await ws.send(json.dumps({"id": seq, "method": method, "params": params}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=40))
                if msg.get('id') == seq:
                    return msg

        async def ev(expr):
            r = await send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
            return r.get('result', {}).get('result', {}).get('value')

        await send("Emulation.setDeviceMetricsOverride", {"width": 320, "height": 568, "deviceScaleFactor": 2, "mobile": True})
        await asyncio.sleep(4)
        d = json.loads(await ev(MEASURE))
        print('320x568: innerWidth=%s docScrollW=%s overflow=%spx за краем=%s маркеров=%s'
              % (d['innerWidth'], d['docScrollW'], d['hOverflow'], d['overflowCount'], d['markers']))
        for o in d['overflow']:
            print('   ↳', o['tag'], '.' + (o['cls'] or '-'), 'right=%s w=%s' % (o['right'], o['w']), o['txt'].encode('utf-8', 'ignore').decode('utf-8'))
        return d


d = asyncio.run(probe())
p = os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1176b-narrow.json')
open(p, 'w', encoding='utf-8').write(json.dumps(d, ensure_ascii=False, indent=1))
print('сохранено:', p)
