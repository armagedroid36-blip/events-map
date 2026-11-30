#!/usr/bin/env python3
"""Зонд 1176: МОБИЛЬНАЯ вёрстка прода (390x844, mobile emulation через CDP).

Фронт: витринные контролы замерены (1171-1175), но все замеры — про ДАННЫЕ
(маркеры/лента/фильтры), а не про ВЁРСТКУ на телефоне (Дмитрий смотрит с телефона).
Проверяем: горизонтальный оверфлоу (scrollWidth > innerWidth), элементы, выехавшие
за правый край, и размеры тап-целей у видимых кнопок/ссылок.

Запуск:
  1) msedge.exe --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader \
       --remote-debugging-port=9247 --window-size=390,844 \
       --user-data-dir=%LOCALAPPDATA%/Temp/edge_dot1176 https://mypins.site/
  2) CDP_PORT=9247 python scripts/dot-1176-mobile-layout-probe.py
"""
import asyncio, json, os, sys, urllib.request
import websockets

PORT = int(os.environ.get('CDP_PORT', '9247'))

MEASURE = r"""(() => {
  const W = window.innerWidth, H = window.innerHeight;
  const doc = document.documentElement;
  const over = [];
  document.querySelectorAll('body *').forEach(el => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') return;
    if (el.closest('svg')) return;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return;
    if (r.right > W + 1.5 || r.left < -1.5) {
      over.push({tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 40),
                 right: Math.round(r.right), left: Math.round(r.left), w: Math.round(r.width),
                 txt: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)});
    }
  });
  over.sort((a, b) => b.right - a.right);
  const taps = [];
  document.querySelectorAll('button,a,[role=button],select,input').forEach(el => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    if (r.bottom < 0 || r.top > H) return;
    if (r.height < 32 || r.width < 32) {
      taps.push({h: Math.round(r.height), w: Math.round(r.width), txt: (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 30)});
    }
  });
  return JSON.stringify({
    innerWidth: W, innerHeight: H,
    docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth,
    hOverflow: doc.scrollWidth - W,
    overflowCount: over.length, overflow: over.slice(0, 8),
    tapSmall: taps.length, taps: taps.slice(0, 8)
  });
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
            res = r.get('result', {})
            if 'exceptionDetails' in res:
                raise RuntimeError(json.dumps(res['exceptionDetails'])[:400])
            return res.get('result', {}).get('value')

        await send("Emulation.setDeviceMetricsOverride", {
            "width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True})
        await asyncio.sleep(1)

        out = {}

        def show(tag, d):
            print('%s: innerWidth=%s docScrollW=%s overflow=%spx элементов за краем=%s тап-целей <32px=%s'
                  % (tag, d['innerWidth'], d['docScrollW'], d['hOverflow'], d['overflowCount'], d['tapSmall']))
            for o in d['overflow']:
                print('   ↳', o['tag'], '.' + (o['cls'] or '-'), 'right=%s w=%s' % (o['right'], o['w']),
                      o['txt'].encode('utf-8', 'ignore').decode('utf-8'))
            for t in d['taps']:
                print('   ◦ tap %sx%s' % (t['w'], t['h']), t['txt'].encode('utf-8', 'ignore').decode('utf-8'))

        for _ in range(20):
            st = await ev("document.readyState + ':' + ((document.querySelector('#root')||{}).children||{length:-1}).length")
            if st.startswith('complete:') and not st.endswith(':-1') and not st.endswith(':0'):
                break
            await asyncio.sleep(2)
        await asyncio.sleep(2)

        out['landing'] = json.loads(await ev(MEASURE))
        show('A) ЛЕНДИНГ 390px', out['landing'])

        await ev("""(() => { const el=[...document.querySelectorAll('button,a')].find(e=>/Открыть карту/i.test(e.textContent||'')); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(12)
        out['spa'] = json.loads(await ev(MEASURE))
        show('B) КАРТА (SPA) 390px', out['spa'])

        await ev("""(() => { const el=[...document.querySelectorAll('button,[role=tab],a')].find(e=>(e.textContent||'').trim()==='Лента'); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(8)
        out['feed'] = json.loads(await ev(MEASURE))
        show('C) ЛЕНТА 390px', out['feed'])

        v = await ev("""(() => {
          const rows=[...document.querySelectorAll('li')].map(x=>x.innerText||'').filter(t=>t.trim().length>20);
          const c=document.querySelector('canvas');
          return JSON.stringify({rows:rows.length, canvas:c?Math.round(c.getBoundingClientRect().width)+'x'+Math.round(c.getBoundingClientRect().height):null});
        })()""")
        d = json.loads(v)
        print('D) ЛЕНТА: карточек=%s canvas=%s' % (d['rows'], d['canvas']))
        out['feedCount'] = d

        await ev("""(() => { const el=[...document.querySelectorAll('button,[role=tab],a')].find(e=>(e.textContent||'').trim()==='Карта'); if(el) el.click(); return 1 })()""")
        await asyncio.sleep(3)
        v = await ev("""(() => {
          const els=[...document.querySelectorAll('select,button,input')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0});
          const sizes=els.map(e=>{const r=e.getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height)});
          const miss=sizes.filter(s=>parseInt(s)<32).length;
          return JSON.stringify({controls:els.length, tooSmall:miss, sizes:sizes.slice(0,10)});
        })()""")
        d = json.loads(v)
        print('E) КОНТРОЛЫ: всего=%s, мельче 32px=%s, %s' % (d['controls'], d['tooSmall'], d['sizes']))
        out['controls'] = d
        return out


def main():
    d = asyncio.run(probe())
    p = os.path.join(os.environ.get('LOCALAPPDATA', '.') + '/Temp', 'dot1176-mobile.json')
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=1, default=str)
    print('сохранено:', p)
    return 0


if __name__ == '__main__':
    sys.exit(main())
