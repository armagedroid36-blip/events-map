"""dot-1164: сколько CSS реально используется разметкой (оценка стоимости critical-CSS сплита).
0 запросов к базе. Меряет: объём инлайн-CSS и долю правил, чьи классы/ид НЕ встречаются в HTML страницы.
Контроль сенсора: синтетические CSS+HTML кейсы."""
import re, sys, urllib.request, gzip, io

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"

def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            data = gzip.decompress(data)
        return r.status, data.decode("utf-8", "replace")

# --- сенсор: правила и «мертвые» селекторы ---
def class_tokens(selector):
    return set(re.findall(r"\.(-?[_a-zA-Z][\w-]*)", selector))

def id_tokens(selector):
    return set(re.findall(r"#([\w-]+)", selector))

def split_rules(css):
    """Верхнеуровневые блоки (включая @media как один блок) -> [(prelude, body_text, raw)]"""
    out, i, n, depth, start = [], 0, len(css), 0, 0
    buf = ""
    while i < n:
        ch = css[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        i += 1
    # простой разбор: срезаем комментарии и идём по скобкам
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    rules, depth, start = [], 0, 0
    for i, ch in enumerate(css):
        if ch == "{":
            if depth == 0:
                prelude = css[start:i].strip()
                body_start = i + 1
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                body = css[body_start:i]
                prelude = css[start:body_start-1].strip()
                rules.append((prelude, body, css[start:i+1]))
                start = i + 1
    tail = css[start:].strip()
    return rules, tail

def dead_share(css, html):
    used_classes = set()
    for m in re.findall(r'class="([^"]*)"', html):
        used_classes.update(m.split())
    used_ids = set(re.findall(r'id="([^"]*)"', html))
    rules, tail = split_rules(css)
    total = dead = elem_only = at = 0
    dead_rules = []
    for prelude, body, raw in rules:
        size = len(raw.encode())
        total += size
        if prelude.startswith("@"):
            at += size
            continue
        # медиа-блок вкладывает правила — пройти рекурсивно по простым селекторам
        if "{" in body:
            inner_dead = inner_total = 0
            for p2, b2, raw2 in split_rules(body)[0]:
                s2 = len(raw2.encode())
                inner_total += s2
                cl, idt = class_tokens(p2), id_tokens(p2)
                if cl or idt:
                    if not (cl <= used_classes) and not (cl & used_classes or idt & used_ids):
                        inner_dead += s2
            if inner_total and inner_dead == inner_total:
                dead += size
                dead_rules.append(prelude[:60])
            continue
        cl, idt = class_tokens(prelude), id_tokens(prelude)
        if not cl and not idt:
            elem_only += size
            continue
        hit = (cl & used_classes) or (idt & used_ids)
        if not hit:
            dead += size
            dead_rules.append(prelude[:60])
    return dict(total=total, dead=dead, elem_only=elem_only, at=at,
                pct=round(100.0*dead/max(total,1), 1), dead_rules=dead_rules)

# --- контроль сенсора ---
def control():
    css = ".a{color:red} .b{color:blue} .a.c{font-size:1px} @media(max-width:600px){.b{color:green}} p{margin:0}"
    html = '<p class="a">x</p>'
    d = dead_share(css, html)
    # .b нет в html -> мертв (в т.ч. внутри @media); .a.c: класс c нет, но .a есть => правило цепляется только за .a? нет — нужно ВСЕ
    ok = (".b" in " ".join(d["dead_rules"])) and d["dead"] > 0 and d["elem_only"] > 0
    return ok, d

if __name__ == "__main__":
    print("CONTROL", control())
    targets = ["https://mypins.site/", "https://mypins.site/bali/", "https://mypins.site/cyprus/"]
    for url in targets:
        try:
            st, html = fetch(url)
        except Exception as e:
            print(url, "ERR", e); continue
        m = re.search(r"<style[^>]*>(.*?)</style>", html, re.S)
        css = m.group(1) if m else ""
        gz = len(gzip.compress(css.encode())) if css else 0
        d = dead_share(css, html)
        print(f"{url} {st} html={len(html)} css={len(css)} gzip={gz} dead={d['dead']} ({d['pct']}%) elem_only={d['elem_only']} at={d['at']}")
        print("  dead sample:", d["dead_rules"][:8], "count", len(d["dead_rules"]))
