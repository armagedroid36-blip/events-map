"""Классификация «плохих» статусов ссылок карточек: анти-бот хост vs реально мёртвая.

Питфол (23.10.2026, скилл event-collection-pipeline): t.me режется по IP+SNI в RU,
facebook.com отдаёт 400/000 автоматике скопом, Cloudflare-хосты плавают 202/403.
Без этой классификации чекер ссылок печатает их как «мёртвые» и класс раздувается.
"""

ANTI_BOT_HOSTS = (
    "t.me", "telegram.me", "telegram.org", "telegram.dog",
    "facebook.com", "fb.com", "fb.me", "instagram.com",
    "wa.me", "whatsapp.com", "tiktok.com",
)


def host_of(url: str) -> str:
    try:
        from urllib.parse import urlparse
        return (urlparse(url).netloc or "").lower()
    except Exception:
        return ""


def is_antibot(url: str, code) -> bool:
    """True — статус объясняется блокировкой автоматики, а не смертью страницы."""
    h = host_of(url)
    if not h:
        return False
    for a in ANTI_BOT_HOSTS:
        if h == a or h.endswith("." + a):
            return True
    return False


def split_bad(items):
    """items: [(url, code)] -> (dead, antibot)."""
    dead, antibot = [], []
    for url, code in items:
        (antibot if is_antibot(url, code) else dead).append((url, code))
    return dead, antibot
