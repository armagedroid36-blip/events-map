#!/usr/bin/env python3
"""dot-1162: EN <title>/meta/H1 против title_en из снимка витрины.

0 запросов к базе: снимок https://mypins.site/data/events.json + sitemap + страницы прода.
Вопрос: EN-страница события берёт название из title_en или показывает русский/машинный перевод.
"""
import json, re, sys, time, urllib.request, urllib.error, html, difflib, random

BASE = "https://mypins.site"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

def get(url, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, ""
        except Exception as e:
            last = e
            time.sleep(1.5)
    return 0, ""

def norm(s):
    s = html.unescape(s or "")
    s = re.sub(r"\s+", " ", s).strip()
    return s

def strip_suffix(t):
    # убираем бренд-суффикс «| ...» если он есть
    parts = re.split(r"\s*[|—–]\s*", t)
    if len(parts) > 1 and len(parts[-1]) < 40:
        return " | ".join(parts[:-1]).strip(), parts[-1].strip()
    return t.strip(), ""

def sim(a, b):
    a, b = a.lower(), b.lower()
    if not a or not b:
        return 0.0
    return difflib.SequenceMatcher(None, a, b).ratio()

def cyr_ratio(t):
    letters = [c for c in t if c.isalpha()]
    if not letters:
        return 0.0
    return sum(1 for c in letters if "\u0400" <= c <= "\u04ff") / len(letters)

# ---------- контроль сенсора ----------
CASES = [
    ("match", "Jazz Night at Ubud Palace", "Jazz Night at Ubud Palace", False),
    ("translated", "Ночь джаза в Убуде", "Jazz Night in Ubud", True),
    ("truncated-word", "International Conference on Sustainable Tourism and Hos", "International Conference on Sustainable Tourism and Hospitality", True),
    ("empty", "", "Something", True),
    ("latin-ok", "Bali Arts Festival 2026", "Bali Arts Festival 2026", False),
    ("ellipsis-cut", "The Mr and Mrs Bubble Show…", "The Mr and Mrs Bubble Show: Interactive Soap Bubble Show", False),
]

def is_truncated(base, ten):
    """Обрыв посреди слова: последний токен title — строгий префикс слова из title_en."""
    nb = base.strip().rstrip(".,:;!…").split()
    nt = ten.split()
    if not nb or not nt:
        return False
    last = nb[-1]
    if len(last) < 3:
        return False
    low = {w.lower().strip(".,:;!?\"'()") for w in nt}
    if last.lower() in low:
        return False
    return any(w.lower().startswith(last.lower()) and len(w) > len(last) for w in nt)

def looks_wrong(title, title_en):
    """True = подозрительно, если title с латиницей совсем не похож на title_en."""
    if not title.strip():
        return True
    if cyr_ratio(title) > 0.3:
        return True
    base, suf = strip_suffix(title)
    if base.rstrip().endswith(("…", "...")):
        cut = base.rstrip().rstrip(".").rstrip("…").strip().lower()
        if cut and (title_en.lower().startswith(cut) or sim(cut, title_en[:len(cut) + 5]) > 0.9):
            return False  # обрезка по длине метатега — штатное поведение, а не дефект
    if is_truncated(base, title_en):
        return True
    s = sim(base, title_en)
    return s < 0.55

def run_cases():
    ok = 0
    for name, t, en, expected in CASES:
        got = looks_wrong(t, en)
        if got == expected:
            ok += 1
        else:
            print("  КОНТРОЛЬ ПРОВАЛ:", name, "got", got, "expected", expected)
    print(f"КОНТРОЛЬ: {ok}/{len(CASES)}")
    return ok == len(CASES)

def main():
    seed = 1162
    random.seed(seed)
    if not run_cases():
        sys.exit(1)

    st, snap = get(f"{BASE}/data/events.json?v={int(time.time())}")
    if st != 200:
        print("снимок недоступен:", st); sys.exit(1)
    data = json.loads(snap)
    cards = data.get("cards") or data.get("events") or []
    byid = {}
    for c in cards:
        cid = c.get("id") or ""
        byid[cid] = c
    print(f"снимок: generated_at={data.get('generated_at')} карточек={len(cards)}")

    st, sm = get(f"{BASE}/sitemap.xml")
    if st != 200:
        print("sitemap недоступен:", st); sys.exit(1)
    urls = re.findall(r"<loc>([^<]+)</loc>", sm)
    en_ev = [u for u in urls if "/en/event/" in u]
    print(f"sitemap: {len(urls)} URL, EN-событий {len(en_ev)}")

    # архивный снимок как второй источник карточек (страницы вне активного окна)
    arch = {}
    st, aj = get(f"{BASE}/data/archive.json")
    if st == 200 and aj:
        try:
            ad = json.loads(aj)
            for c in (ad.get("events") or []):
                if c.get("id"):
                    arch[c["id"]] = c
            print(f"архив: {len(arch)} карточек, generated_at={ad.get('generated_at')}")
        except Exception as e:
            print("архив не разобран:", e)

    sample_n = int(__import__("os").environ.get("SAMPLE", "60"))
    sample = random.sample(en_ev, min(sample_n, len(en_ev)))
    defects = []
    checked = 0
    no_card = 0
    stats = {"cyr_title": 0, "low_sim": 0, "empty_title": 0, "h1_mismatch": 0, "no_title_en": 0}
    srcs = {}
    sims = []

    for u in sample:
        m = re.search(r"/en/event/([0-9a-f-]{36})/", u)
        st, page = get(u)
        if st != 200 or not page:
            continue
        checked += 1
        t = re.search(r"<title>(.*?)</title>", page, re.S)
        title = norm(t.group(1)) if t else ""
        d = re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']*)["\']', page, re.I)
        if not d:
            d = re.search(r'<meta[^>]+content=["\']([^"\']*)["\'][^>]+name=["\']description["\']', page, re.I)
        desc = norm(d.group(1)) if d else ""
        h1m = re.search(r"<h1[^>]*>(.*?)</h1>", page, re.S | re.I)
        h1 = norm(re.sub(r"<[^>]+>", "", h1m.group(1))) if h1m else ""

        cid = m.group(1) if m else ""
        card = byid.get(cid)
        src_kind = "снимок"
        if not card:
            card = arch.get(cid)
            src_kind = "архив"
        if not card:
            no_card += 1
            continue
        srcs[src_kind] = srcs.get(src_kind, 0) + 1
        ten = norm(card.get("title_en") or "")
        tru = norm(card.get("title_ru") or card.get("title") or "")
        base, suf = strip_suffix(title)
        s = sim(base, ten) if ten else 0.0
        sims.append(s)

        reasons = []
        if not title:
            reasons.append("пустой title"); stats["empty_title"] += 1
        if not ten:
            stats["no_title_en"] += 1
            # карточка без EN-названия: страница должна хотя бы не печатать кириллицу в title
            if cyr_ratio(base) > 0.3:
                reasons.append("нет title_en и title кириллицей")
        else:
            if cyr_ratio(base) > 0.3:
                reasons.append("title кириллицей при живом title_en"); stats["cyr_title"] += 1
            elif looks_wrong(title, ten):
                reasons.append(f"title не похож на title_en (sim={s:.2f})"); stats["low_sim"] += 1
            if cyr_ratio(h1) > 0.3 and not cyr_ratio(ten) > 0.5:
                reasons.append("H1 кириллицей"); stats["h1_mismatch"] += 1
        if reasons:
            defects.append((cid, u, title, ten, h1, reasons))

    print(f"проверено страниц {checked}, из них без карточки в снимке и архиве {no_card}; карточки: {srcs}")
    if sims:
        sims.sort()
        print(f"сходство title/title_en: min {sims[0]:.2f} медиана {sims[len(sims)//2]:.2f} max {sims[-1]:.2f}")
    print("СТАТИСТИКА:", {k: v for k, v in stats.items() if v})
    print(f"ДЕФЕКТОВ: {len(defects)}")
    for cid, u, title, ten, h1, reasons in defects[:12]:
        print("-", cid, u)
        print("   title:", title[:110])
        print("   title_en:", ten[:110])
        print("   H1:", h1[:90])
        print("   причины:", "; ".join(reasons))

if __name__ == "__main__":
    main()
