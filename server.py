"""Cross-Strait Signal Radar: official PRC source search and static web app."""

import json
import os
import re
import ssl
import sys
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

import certifi


APP_DIR = Path(__file__).resolve().parent
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
UPSTREAM_LIMIT = threading.BoundedSemaphore(3)
CACHE_LOCK = threading.Lock()
SEARCH_CACHE = {}
WEIBO_CACHE = {}
CACHE_TTL = 15 * 60
STALE_TTL = 6 * 60 * 60
MAX_CACHE_ENTRIES = 120

STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/app.js": "app.js",
    "/styles.css": "styles.css",
    "/advanced.css": "advanced.css",
    "/features.css": "features.css",
    "/features2.css": "features2.css",
    "/mobile.css": "mobile.css",
    "/mobile2.css": "mobile2.css",
    "/enhancements.css": "enhancements.css",
    "/china.css": "china.css",
}


SOURCE_REGISTRY = {
    "gwytb.gov.cn": {"name": "中共中央台辦／國務院台辦", "category": "政府機關", "officialUrl": "https://www.gwytb.gov.cn/"},
    "mfa.gov.cn": {"name": "中華人民共和國外交部", "category": "政府機關", "officialUrl": "https://www.mfa.gov.cn/"},
    "ccg.gov.cn": {"name": "中國海警局", "category": "政府機關", "officialUrl": "https://www.ccg.gov.cn/"},
    "mod.gov.cn": {"name": "中華人民共和國國防部", "category": "軍方發布", "officialUrl": "http://www.mod.gov.cn/"},
    "81.cn": {"name": "中國軍網／解放軍報", "category": "軍方發布", "officialUrl": "http://www.81.cn/"},
    "junhao.mil.cn": {"name": "中國軍號", "category": "軍方發布", "officialUrl": "https://www.junhao.mil.cn/"},
    "news.cn": {"name": "新華社／新華網", "category": "官方媒體", "officialUrl": "http://www.news.cn/"},
    "xinhuanet.com": {"name": "新華社／新華網", "category": "官方媒體", "officialUrl": "http://www.news.cn/"},
    "people.com.cn": {"name": "人民網／人民日報", "category": "官方媒體", "officialUrl": "http://www.people.com.cn/"},
    "people.cn": {"name": "人民網／人民日報", "category": "官方媒體", "officialUrl": "http://www.people.com.cn/"},
    "cctv.com": {"name": "央視網／中央廣播電視總台", "category": "官方媒體", "officialUrl": "https://www.cctv.com/"},
    "cnr.cn": {"name": "央廣網", "category": "官方媒體", "officialUrl": "https://www.cnr.cn/"},
    "chinanews.com.cn": {"name": "中國新聞網", "category": "官方媒體", "officialUrl": "https://www.chinanews.com.cn/"},
    "gmw.cn": {"name": "光明網", "category": "官方媒體", "officialUrl": "https://www.gmw.cn/"},
    "china.com.cn": {"name": "中國網", "category": "官方媒體", "officialUrl": "http://www.china.com.cn/"},
    "taiwan.cn": {"name": "中國台灣網", "category": "官方媒體", "officialUrl": "http://www.taiwan.cn/"},
}

SEARCH_GROUPS = {
    "政府機關": ("gwytb.gov.cn", "mfa.gov.cn", "ccg.gov.cn"),
    "軍方發布": ("mod.gov.cn", "81.cn", "junhao.mil.cn"),
    "官方媒體": ("news.cn", "xinhuanet.com", "people.com.cn", "people.cn", "cctv.com", "cnr.cn", "chinanews.com.cn", "gmw.cn", "china.com.cn", "taiwan.cn"),
}

WEIBO_ACCOUNTS = (
    {"uid": "7483054836", "name": "東部戰區", "officialUrl": "https://weibo.com/u/7483054836"},
    {"uid": "7739029497", "name": "中國軍號", "officialUrl": "https://weibo.com/u/7739029497"},
)

RSSHUB_BASES = tuple(
    value.strip().rstrip("/")
    for value in os.getenv(
        "RSSHUB_BASES",
        "",
    ).split(",")
    if value.strip()
)

TRAD_TO_SIMP = str.maketrans({
    "臺": "台", "灣": "湾", "軍": "军", "戰": "战", "國": "国", "獨": "独", "統": "统",
    "區": "区", "備": "备", "機": "机", "艦": "舰", "習": "习", "聯": "联", "聲": "声",
    "動": "动", "態": "态", "報": "报", "導": "导", "發": "发", "佈": "布", "華": "华", "對": "对",
    "經": "经", "濟": "济", "貿": "贸", "易": "易", "制": "制", "裁": "裁", "會": "会",
    "兩": "两", "岸": "岸", "關": "关", "係": "系", "勢": "势", "講": "讲", "話": "话",
    "演": "演", "練": "练", "圍": "围", "島": "岛", "東": "东", "號": "号", "聞": "闻",
    "與": "与", "邊": "边", "訓": "训", "實": "实", "彈": "弹", "擊": "击", "飛": "飞",
    "術": "术", "權": "权", "維": "维", "護": "护", "則": "则", "後": "后", "體": "体",
})

BASELINE_TERMS = ("台湾", "台海", "台岛", "两岸", "台独", "统一", "武统", "赖清德")
POLICY_TERMS = ("对台", "涉台", "台独", "两岸", "统一", "台海", "东部战区", "解放军", "国台办", "军演", "海警")
FOCUS_TERMS = ("对台", "涉台", "台湾", "台岛", "台独", "两岸", "统一", "台海", "东部战区", "国台办", "赖清德", "金门")
SPAM_TITLE = re.compile(
    r"番号|成人视频|赌场|博彩|体育投注|体育app下载|世界杯直播.*(?:app|官网)|"
    r"(?:九游|开元|沙巴|亚美|伟德|乐鱼|米乐|酷游|bet).*?(?:官网|下载|平台|体育|娱乐)|"
    r"(?:ios|android|安卓).*?下载",
    re.I,
)
GENERIC_OFFICIAL_TITLE = re.compile(r"外交部.*(?:记者会|答问)|国防部.*(?:发布|答问)|国务院台办|国台办|新闻发布会", re.I)
SOURCE_SIGNAL_TITLE = re.compile(r"东部战区|中国军号|解放军.*台|海警.*(?:台|金门)", re.I)
TOKEN_ALIASES = {
    "军演": ("军演", "演习", "演训", "操演", "联合利剑"),
    "军事": ("军事", "军方", "解放军", "战区", "战备"),
    "经贸": ("经贸", "贸易", "经济", "台商"),
    "制裁": ("制裁", "惩戒", "反制", "限制"),
    "海警": ("海警", "执法", "巡查"),
    "国台办": ("国台办", "台办"),
}


class HTMLText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        value = data.strip()
        if value:
            self.parts.append(value)


def strip_html(value):
    parser = HTMLText()
    try:
        parser.feed(unescape(str(value or "")))
        text = " ".join(parser.parts)
    except Exception:
        text = str(value or "")
    return re.sub(r"\s+", " ", text).strip()


def open_url(request, timeout=20):
    with UPSTREAM_LIMIT:
        return urlopen(request, timeout=timeout, context=SSL_CONTEXT)


def source_for_url(value):
    host = (urlparse(str(value or "")).hostname or "").lower().removeprefix("www.")
    for domain, info in SOURCE_REGISTRY.items():
        if host == domain or host.endswith("." + domain):
            return domain, info
    return None, None


def to_seen(value):
    raw = str(value or "").strip()
    if not raw:
        return ""
    try:
        dt = parsedate_to_datetime(raw)
    except Exception:
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except Exception:
            return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def in_range(seen, date_from, date_to):
    day = str(seen or "")[:8]
    return date_from.replace("-", "") <= day <= date_to.replace("-", "")


def simplify(value):
    return str(value or "").translate(TRAD_TO_SIMP)


def effective_query(user_query):
    query = simplify(user_query).strip()
    policy = " OR ".join(POLICY_TERMS)
    if any(term in query for term in POLICY_TERMS):
        return query
    return f"({query}) ({policy})"


def query_tokens(value):
    normalized = simplify(value)
    chunks = re.findall(r"[\u4e00-\u9fff]{2,}|[A-Za-z0-9]{2,}", normalized)
    ignored = {"AND", "OR", "NOT", "台湾", "台海", "两岸"}
    return [chunk.lower() for chunk in chunks if chunk.upper() not in ignored and chunk not in ignored]


def social_matches(text, user_query):
    normalized = simplify(strip_html(text)).lower()
    if not any(term.lower() in normalized for term in BASELINE_TERMS):
        return False
    tokens = query_tokens(user_query)
    return not tokens or any(token in normalized for token in tokens)


def token_in_text(token, text):
    return any(alias in text for alias in TOKEN_ALIASES.get(token, (token,)))


def indexed_result_matches(title, description, user_query, category, domain=""):
    text = simplify(f"{title} {strip_html(description)}")
    # Avoid treating the common weather phrase “應對颱風” as the policy term “對台”.
    text = text.replace("应对台风", "应对风灾")
    if SPAM_TITLE.search(text):
        return False
    has_baseline = any(term in text for term in BASELINE_TERMS)
    has_focus = any(term in text for term in FOCUS_TERMS)
    tokens = query_tokens(user_query)
    has_query_token = not tokens or any(token_in_text(token, text.lower()) for token in tokens)
    # Google indexes the body of ministry transcripts even when their title is only a date.
    if category == "政府機關":
        if domain == "gwytb.gov.cn":
            return True
        if not tokens:
            return has_baseline or has_focus or bool(GENERIC_OFFICIAL_TITLE.search(text))
        return has_query_token or bool(GENERIC_OFFICIAL_TITLE.search(text))
    if domain in {"mod.gov.cn", "junhao.mil.cn"} and GENERIC_OFFICIAL_TITLE.search(text):
        return True
    if GENERIC_OFFICIAL_TITLE.search(text):
        return has_baseline and has_query_token
    if has_query_token and SOURCE_SIGNAL_TITLE.search(text):
        return True
    if not tokens:
        return has_focus
    return has_focus and has_query_token


def google_group_search(category, domains, user_query, date_from, date_to):
    inclusive_end = (datetime.strptime(date_to, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")
    sites = " OR ".join(f"site:{domain}" for domain in domains)
    rss_query = f"({effective_query(user_query)}) after:{date_from} before:{inclusive_end} ({sites})"
    params = urlencode({"q": rss_query, "hl": "zh-CN", "gl": "CN", "ceid": "CN:zh-Hans"})
    request = Request(
        "https://news.google.com/rss/search?" + params,
        headers={"User-Agent": "Mozilla/5.0 CrossStraitRadar/1.0", "Accept": "application/rss+xml, application/xml"},
    )
    with open_url(request, 22) as response:
        raw = response.read(2_500_000)
    root = ET.fromstring(raw)
    articles = []
    for item in root.findall("./channel/item")[:100]:
        title = strip_html(item.findtext("title"))
        description = item.findtext("description") or ""
        link = (item.findtext("link") or "").strip()
        source = item.find("source")
        source_name = strip_html(source.text if source is not None else "")
        source_url = (source.attrib.get("url", "") if source is not None else "").strip()
        domain, info = source_for_url(source_url)
        if not info or domain not in domains or info["category"] != category:
            continue
        if source_name and title.endswith(" - " + source_name):
            title = title[: -(len(source_name) + 3)].strip()
        seen = to_seen(item.findtext("pubDate"))
        if not title or not link or not seen or not in_range(seen, date_from, date_to):
            continue
        if not indexed_result_matches(title, description, user_query, category, domain):
            continue
        articles.append({
            "title": title,
            "url": link,
            "publisherUrl": info["officialUrl"],
            "domain": info["name"],
            "sourceDomain": domain,
            "sourceType": info["category"],
            "officialSource": True,
            "language": "簡體中文",
            "seendate": seen,
            "excerpt": "",
            "socialimage": "",
        })
    return articles


def parse_feed(raw, account, user_query, date_from, date_to):
    root = ET.fromstring(raw)
    items = root.findall("./channel/item")
    if not items:
        items = root.findall(".//{http://www.w3.org/2005/Atom}entry")
    articles = []
    for item in items[:60]:
        is_atom = item.tag.endswith("entry")
        if is_atom:
            ns = "{http://www.w3.org/2005/Atom}"
            title = item.findtext(ns + "title") or ""
            content = item.findtext(ns + "content") or item.findtext(ns + "summary") or ""
            link_node = item.find(ns + "link")
            link = link_node.attrib.get("href", "") if link_node is not None else ""
            published = item.findtext(ns + "published") or item.findtext(ns + "updated") or ""
        else:
            title = item.findtext("title") or ""
            content = item.findtext("description") or item.findtext("content:encoded") or ""
            link = item.findtext("link") or ""
            published = item.findtext("pubDate") or item.findtext("dc:date") or ""
        clean_title = strip_html(title)
        clean_content = strip_html(content)
        seen = to_seen(published)
        if not seen or not in_range(seen, date_from, date_to):
            continue
        if not social_matches(clean_title + " " + clean_content, user_query):
            continue
        if not link.startswith(("https://weibo.com/", "https://www.weibo.com/", "https://m.weibo.cn/")):
            link = account["officialUrl"]
        articles.append({
            "title": clean_title[:260] or clean_content[:80] or f"{account['name']}官方貼文",
            "url": link,
            "publisherUrl": account["officialUrl"],
            "domain": account["name"] + "（微博）",
            "sourceDomain": "weibo.com",
            "sourceType": "官方社群",
            "officialSource": True,
            "language": "簡體中文",
            "seendate": seen,
            "excerpt": clean_content[:420],
            "socialimage": "",
        })
    return articles


def fetch_weibo(account, user_query, date_from, date_to):
    if not RSSHUB_BASES:
        raise RuntimeError("微博未提供穩定的無登入公開 API；請由官方入口直達")
    cache_key = account["uid"]
    now = time.time()
    with CACHE_LOCK:
        cached = WEIBO_CACHE.get(cache_key)
    if cached and now - cached[0] < CACHE_TTL:
        raw, provider = cached[1], cached[2]
        return parse_feed(raw, account, user_query, date_from, date_to), provider

    errors = []
    for base in RSSHUB_BASES:
        route = f"{base}/weibo/user/{account['uid']}"
        try:
            request = Request(route, headers={"User-Agent": "Mozilla/5.0 CrossStraitRadar/1.0", "Accept": "application/rss+xml, application/atom+xml"})
            with open_url(request, 7) as response:
                raw = response.read(2_000_000)
            if not raw.lstrip().startswith((b"<?xml", b"<rss", b"<feed")):
                raise RuntimeError("not an XML feed")
            ET.fromstring(raw)
            with CACHE_LOCK:
                WEIBO_CACHE[cache_key] = (now, raw, base)
            return parse_feed(raw, account, user_query, date_from, date_to), base
        except Exception as exc:
            errors.append(f"{urlparse(base).hostname}: {type(exc).__name__}")
    raise RuntimeError("微博公開索引無法連線（" + ", ".join(errors[:3]) + "）")


def deduplicate(articles):
    output = []
    seen = set()
    for article in sorted(articles, key=lambda item: (item.get("seendate", ""), item.get("domain", ""), item.get("title", "")), reverse=True):
        normalized_title = re.sub(r"[^\w\u4e00-\u9fff]+", "", simplify(article.get("title", "")).lower())[:180]
        key = (article.get("sourceType"), normalized_title)
        if not normalized_title or key in seen:
            continue
        seen.add(key)
        output.append(article)
    return output[:240]


def trim_cache(cache):
    if len(cache) <= MAX_CACHE_ENTRIES:
        return
    oldest = sorted(cache, key=lambda key: cache[key][0])[: len(cache) - MAX_CACHE_ENTRIES]
    for key in oldest:
        cache.pop(key, None)


def news_search(user_query, date_from, date_to):
    if not user_query or len(user_query) > 300:
        raise ValueError("請輸入 1 至 300 字的搜尋條件")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_from) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_to):
        raise ValueError("日期格式不正確")
    start = datetime.strptime(date_from, "%Y-%m-%d")
    end = datetime.strptime(date_to, "%Y-%m-%d")
    if start > end or (end - start).days > 92:
        raise ValueError("搜尋期間必須介於 1 至 93 天")

    key = (simplify(user_query).strip(), date_from, date_to)
    now = time.time()
    with CACHE_LOCK:
        cached = SEARCH_CACHE.get(key)
    if cached and now - cached[0] < CACHE_TTL:
        return cached[1]

    articles = []
    coverage = []
    errors = []
    futures = {}
    with ThreadPoolExecutor(max_workers=5) as executor:
        for category, domains in SEARCH_GROUPS.items():
            future = executor.submit(google_group_search, category, domains, user_query, date_from, date_to)
            futures[future] = (category, None)
        for account in WEIBO_ACCOUNTS:
            future = executor.submit(fetch_weibo, account, user_query, date_from, date_to)
            futures[future] = ("官方社群", account)

        for future in as_completed(futures):
            category, account = futures[future]
            label = account["name"] + "微博" if account else category
            try:
                value = future.result()
                provider = "Google 新聞官方網域索引"
                if account:
                    items, provider = value
                else:
                    items = value
                articles.extend(items)
                coverage.append({
                    "name": label,
                    "category": category,
                    "status": "ok",
                    "count": len(items),
                    "provider": provider,
                    "officialUrl": account["officialUrl"] if account else "",
                })
            except Exception as exc:
                errors.append(f"{label}: {exc}")
                coverage.append({
                    "name": label,
                    "category": category,
                    "status": "unavailable",
                    "count": 0,
                    "message": str(exc),
                    "officialUrl": account["officialUrl"] if account else "",
                })

    articles = deduplicate(articles)
    result = {
        "provider": "Google 新聞官方網域索引；微博官方帳號直達",
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "query": simplify(user_query),
        "articles": articles,
        "coverage": sorted(coverage, key=lambda item: (item["category"], item["name"])),
        "warnings": errors,
        "cache": "fresh",
    }

    if not articles and errors and all(row["status"] == "unavailable" for row in coverage):
        if cached and now - cached[0] < STALE_TTL:
            stale = dict(cached[1])
            stale["cache"] = "stale"
            stale["warnings"] = errors
            return stale
        raise RuntimeError("所有公開資料源目前均無法連線，請稍後重試")

    with CACHE_LOCK:
        SEARCH_CACHE[key] = (now, result)
        trim_cache(SEARCH_CACHE)
    return result


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        clean = urlparse(path).path
        filename = STATIC_FILES.get(clean)
        return str(APP_DIR / filename) if filename else str(APP_DIR / "__not_found__")

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/health":
            self.send_json({"status": "ok", "service": "ccp-taiwan-monitor", "officialDomains": len(SOURCE_REGISTRY), "weiboAccounts": len(WEIBO_ACCOUNTS)})
            return
        if path == "/api/sources":
            self.send_json({"sources": SOURCE_REGISTRY, "weibo": WEIBO_ACCOUNTS})
            return
        if path not in STATIC_FILES:
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path != "/api/search":
            self.send_error(404)
            return
        try:
            raw_length = int(self.headers.get("Content-Length", "0"))
            if raw_length <= 0 or raw_length > 10_000:
                self.send_json({"error": "請求內容過大或為空"}, 413)
                return
            body = json.loads(self.rfile.read(raw_length))
            result = news_search(str(body.get("query", "")).strip(), str(body.get("from", "")), str(body.get("to", "")))
            self.send_json(result)
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 400)
        except Exception as exc:
            self.send_json({"error": str(exc)}, 503)

    def send_json(self, value, status=200):
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        sys.stdout.write("%s - %s\n" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    port = int(sys.argv[1] if len(sys.argv) > 1 else os.getenv("PORT", "4281"))
    print(f"Cross-Strait Signal Radar listening on {port}")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
