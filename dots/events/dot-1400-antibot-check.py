import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "scripts"))
import importlib.util

spec = importlib.util.spec_from_file_location(
    "lsc", r"C:\Users\armag\projects\events-map\scripts\link-status-classify.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

ok = fail = 0


def case(url, code, expect):
    global ok, fail
    got = mod.is_antibot(url, code)
    if got == expect:
        ok += 1
    else:
        fail += 1
        print("FAIL", url, code, "expect", expect, "got", got)


case("https://t.me/nyachang_ru/25695", "000", True)
case("https://t.me/danang_afisha/6339", 404, True)
case("https://www.facebook.com/CyprusFederationSportsFishingsea?utm_source=chatgpt.com", 400, True)
case("https://m.facebook.com/x", "000", True)
case("https://instagram.com/p/abc", 429, True)
case("https://cyprusnow.app/event/foo", 404, False)
case("https://cyprus.bz/ru/event/35fb/", 500, False)
case("https://notme.t.me.evil.com/x", 404, False)   # не поддомен t.me
case("https://t.me.evil.com/x", 404, False)
case("", 404, False)

dead, anti = mod.split_bad([
    ("https://t.me/a/1", "000"),
    ("https://cyprusnow.app/event/x", 404),
    ("https://www.facebook.com/y", 400),
])
assert len(dead) == 1 and len(anti) == 2, (dead, anti)

print("%d ok, %d fail" % (ok, fail))
sys.exit(1 if fail else 0)
