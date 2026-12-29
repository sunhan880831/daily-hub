#!/usr/bin/env python3
"""每日 AI 与金融要闻更新脚本（零第三方依赖，仅使用 Python 3 标准库）。

- 使用国内无 VPN 可直连的纯简体中文权威 RSS 源生成常规 4 条 AI + 4 条金融要闻
- 内置 AI 必备「额度重置每日监测」（Codex / Antigravity 反重力 / Claude）：
  1) 复用 AI_FEEDS 全量条目扫描（零额外请求）
  2) Bing News RSS 中英文检索（自动解开 apiclick 直链，不附加 mkt=zh-CN，带重试）
  3) Google News RSS 中英文检索（剥离标题末尾来源并过滤样板摘要）
- 72 小时时效窗口过滤 + 精准防误报规则 + 去重与优先级排序（中文直链优先）
- 若某工具全部源请求失败，自动回退保留现有 data/news.json 中的对应旧记录，绝不误报
- 若配置环境变量 GEMINI_API_KEY，则调用 Gemini REST API 精炼常规要闻并润色英文重置快讯
- 同时原子写出 data/news.json 与 data/news.js
- 支持 --test-self 进行完全离线的解析、过滤、清洗、轮询、重置监测与写入自检
"""

from __future__ import annotations

import datetime as dt
import email.utils
import hashlib
import html
import json
import os
import pathlib
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
NEWS_JSON_PATH = DATA_DIR / "news.json"
NEWS_JS_PATH = DATA_DIR / "news.js"

FETCH_TIMEOUT = 15
RESET_FETCH_TIMEOUT = 12
MAX_PER_CATEGORY = 4
RESET_WINDOW_DAYS = 3
RESET_WINDOW_HOURS = RESET_WINDOW_DAYS * 24
RESET_TODAY_HOURS = 36
RESET_FUTURE_TOLERANCE_HOURS = -24
MAX_RESET_ITEMS_PER_TOOL = 2
BJ_TZ = dt.timezone(dt.timedelta(hours=8))

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

# (来源名, URL, 是否需要按 AI 关键词过滤)
AI_FEEDS = [
    ("量子位", "https://www.qbitai.com/feed", False),
    ("IT之家", "https://www.ithome.com/rss/", True),
    ("爱范儿", "https://www.ifanr.com/feed", True),
    ("钛媒体", "https://www.tmtpost.com/rss.xml", True),
]

FINANCE_FEEDS = [
    ("华尔街见闻", "https://dedicated.wallstreetcn.com/rss.xml", False),
    ("中新网财经", "https://www.chinanews.com.cn/rss/finance.xml", False),
    ("界面新闻", "https://a.jiemian.com/index.php?m=article&a=rss", False),
]

# AI 必备监测对象（顺序固定，永不缺失）
RESET_WATCH_SPECS = [
    {
        "id": "codex",
        "name": "Codex",
        "alias": "OpenAI",
        "displayName": "Codex",
        "queries": [
            ("bing", "zh", "Codex 额度 重置"),
            ("gnews", "zh", "(Codex OR OpenAI) (重置 OR 额度重置 OR 限额重置) when:4d"),
            ("bing", "en", "OpenAI Codex usage limit reset"),
            (
                "gnews",
                "en",
                '(Codex OR ChatGPT) ("limit reset" OR "limits set to reset" OR "usage reset" '
                'OR "quota reset" OR "banked reset" OR "holiday reset") when:4d',
            ),
        ],
    },
    {
        "id": "antigravity",
        "name": "反重力",
        "alias": "Antigravity",
        "displayName": "反重力（Antigravity）",
        "queries": [
            ("bing", "zh", "Antigravity 额度 重置"),
            ("gnews", "zh", "(Antigravity OR 反重力) (重置 OR 额度重置 OR 配额重置 OR 补满) when:4d"),
            ("bing", "en", "Google Antigravity quota reset"),
            (
                "gnews",
                "en",
                "Antigravity (reset OR refill OR replenished) (quota OR limit OR usage OR Gemini) when:4d",
            ),
        ],
    },
    {
        "id": "claude",
        "name": "Claude",
        "alias": "Anthropic",
        "displayName": "Claude",
        "queries": [
            ("bing", "zh", "Claude 额度 重置"),
            (
                "gnews",
                "zh",
                '(Claude OR "Claude Code" OR Anthropic) (重置 OR 额度重置 OR 限额重置 OR 双倍用量 OR 额度翻倍) when:4d',
            ),
            ("bing", "en", "Claude usage limit reset"),
            (
                "gnews",
                "en",
                '(Claude OR "Claude Code" OR Anthropic) ("limit reset" OR "usage reset" OR "free reset" '
                'OR "quota reset" OR "holiday reset" OR "double usage" OR "2x usage") when:4d',
            ),
        ],
    },
]

AI_KEYWORDS = (
    "ai",
    "人工智能",
    "大模型",
    "模型",
    "agent",
    "智能体",
    "算力",
    "芯片",
    "gpu",
    "具身",
    "机器人",
    "openai",
    "chatgpt",
    "claude",
    "anthropic",
    "gemini",
    "deepseek",
    "通义",
    "千问",
    "豆包",
    "智谱",
    "kimi",
    "英伟达",
    "nvidia",
    "机器学习",
    "多模态",
    "算法",
    "vibe coding",
    "rsi",
)

NOISE_PATTERNS = (
    r"量子位\s*[|｜]\s*公众号\s*QbitAI[^\n。]*",
    r"点击(?:下方)?阅读原文[^\n。]*",
    r"关注[「『]?[^」』]{1,12}[」』]?公众号[^\n。]*",
    r"本文来自微信公众号[^\n。]*",
    r"来源[：:]\s*[^\s，。；|｜]{2,16}\s*",
    r"^\s*【[^】]{1,10}】\s*",
    r"^\s*财联社\d+月\d+日电[，,]\s*",
    r"^\s*中新经纬\d+月\d+日电[，,]\s*",
    r"^\s*新华网[^\n]{0,14}电[，,\s]*",
    r"^\s*新华社[^\n]{0,14}电\s*(?:（[^）]{1,12}）|\([^)]{1,12}\))?[，,\s]*",
    r"^\s*中新社[^\n]{0,14}电\s*(?:（[^）]{1,12}）|\([^)]{1,12}\))?[，,\s]*",
    r"^\s*人民网[^\n]{0,14}电[，,\s]*",
    r"^\s*IT之家\s*\d+\s*月\s*\d+\s*日消息[，,]\s*",
    r"#欢迎[^\n。]*",
)

# 强重置动作词（必须命中标题）
RESET_ACTION_RE = re.compile(
    r"重置|清零|补满|双倍用量|双倍额度|额度翻倍|用量翻倍|免费刷新|恢复额度|恢复限额"
    r"|\breset(?:s|ting)?\b|\brefill(?:ed|s|ing)?\b|\breplenish(?:ed|es|ing)?\b"
    r"|double\s+usage|\b2x\s+usage\b|holiday\s+usage\s+promotion"
    r"|restores?\s+(?:[\w-]+\s+){0,3}(?:limit|limits|quota|quotas)",
    flags=re.IGNORECASE,
)

# 额度/福利上下文（标题或摘要至少命中其一）
RESET_CONTEXT_RE = re.compile(
    r"额度|配额|限额|用量|次数|白嫖|福利|圣诞|节日|假期|周刷新|5小时|tibo|翻倍|补满"
    r"|quota|limit|limits|usage|cap|caps|allowance|holiday|christmas|free|banked"
    r"|promo|promotion|refill|replenish|double|2x",
    flags=re.IGNORECASE,
)

# 常青教程/科普与多主题拼盘周报排除（命中标题即剔除）
RESET_EVERGREEN_EXCLUDE_RE = re.compile(
    r"when\s+they\s+reset\s+on\s+each\s+plan"
    r"|session,\s*weekly\s+and\s+message\s+caps"
    r"|how\s+(?:[\w\s]+)?limits?\s+work"
    r"|usage\s+limits?\s*(?:explained|guide|overview)"
    r"|(?:省\s*token|省额度|使用)\s*(?:指南|攻略|教程)"
    r"|complete\s+guide\s+to\s+.*limits"
    r"|explained,.*,\s*and\s+"
    r"|\b(?:weekly\s+roundup|daily\s+digest)\b",
    flags=re.IGNORECASE,
)

# 低质/不可直连转载站与迟滞社交聚合源过滤
RESET_BLOCKED_SOURCES = (
    "禁闻网",
    "bannedbook",
    "大纪元",
    "epochtimes",
    "新唐人",
    "ntdtv",
    "希望之声",
    "soundofhope",
    "阿波罗",
    "看中国",
    "secretchina",
    "万维读者",
    "digg",
)

RESET_BLOCKED_HOSTS = (
    "bannedbook.org",
    "epochtimes.com",
    "ntdtv.com",
    "soundofhope.org",
    "secretchina.com",
    "aboluowang.com",
    "digg.com",
)

# 明显非额度类重置排除（密码重置、恢复出厂等）
RESET_NON_QUOTA_EXCLUDE_RE = re.compile(
    r"密码重置|重置密码|password\s+reset|factory\s+reset|恢复出厂|重置网络",
    flags=re.IGNORECASE,
)

CODEX_TITLE_RE = re.compile(r"\bcodex\b|\btibo\b|thsottiaux", flags=re.IGNORECASE)
CODEX_FALLBACK_BRAND_RE = re.compile(r"\bopenai\b|\bchatgpt\b", flags=re.IGNORECASE)
CODEX_FALLBACK_QUOTA_RE = re.compile(r"额度|限额|配额|\blimits?\b|\busage\b|\bquota\b", flags=re.IGNORECASE)
CODEX_FALLBACK_ACTION_RE = re.compile(r"重置|\breset(?:s|ting)?\b|\brefill(?:ed|s|ing)?\b", flags=re.IGNORECASE)

ANTIGRAVITY_RE = re.compile(r"\bantigravity\b|反重力", flags=re.IGNORECASE)
GOOGLE_GEMINI_RE = re.compile(r"谷歌|\bgoogle\b|\bgemini\b", flags=re.IGNORECASE)

CLAUDE_TITLE_RE = re.compile(r"\bclaude\b|\banthropic\b", flags=re.IGNORECASE)


def strip_html(raw: str) -> str:
    text = html.unescape(raw or "")
    text = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def clean_cn_summary(raw: str, source_name: str, max_len: int = 92) -> str:
    text = strip_html(raw)
    for pat in NOISE_PATTERNS:
        text = re.sub(pat, " ", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip(" |｜·-—，,；;：:")

    if not text:
        return f"来自 {source_name} 的最新中文资讯，点击展开查看原文详情。"

    if len(text) <= max_len:
        return text

    window = text[:max_len]
    cut_positions = [window.rfind(ch) for ch in ("。", "！", "？", "；")]
    best = max(cut_positions)
    if best >= 28:
        return window[: best + 1].strip()

    comma_cut = max(window.rfind("，"), window.rfind(","))
    if comma_cut >= 42:
        return window[:comma_cut].rstrip() + "…"

    return window[: max_len - 1].rstrip() + "…"


def matches_ai_topic(title: str, summary: str) -> bool:
    hay = f"{title} {summary}".lower()
    for kw in AI_KEYWORDS:
        if kw.isascii():
            if re.search(rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])", hay):
                return True
        elif kw in hay:
            return True
    return False


def has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


def normalize_title_key(title: str) -> str:
    return re.sub(r"[\W_]+", "", (title or "").lower())


def is_google_news_url(url: str) -> bool:
    if not url:
        return False
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
        return host == "news.google.com" or host.endswith(".news.google.com")
    except Exception:
        return "news.google.com" in url.lower()


def is_blocked_reset_source(source: str, url: str) -> bool:
    src_l = (source or "").lower()
    if any(tok.lower() in src_l for tok in RESET_BLOCKED_SOURCES):
        return True
    if url:
        try:
            host = (urllib.parse.urlparse(url).hostname or "").lower()
            for bh in RESET_BLOCKED_HOSTS:
                if host == bh or host.endswith("." + bh):
                    return True
        except Exception:
            pass
    return False


def strip_platform_title_tags(title: str) -> str:
    """剥离新浪等平台聚合标题末尾的话题标签串（如 |ChatGPT|Codex|反重力_新浪新闻）。"""
    t = (title or "").strip()
    t = re.sub(r"\s*\|[^|]*?(?:\|[^|]*?)*(?:_新浪新闻|_新浪网|_新浪科技)\s*$", "", t)
    t = re.sub(r"(?:_新浪新闻|_新浪网|_新浪科技)\s*$", "", t)
    return t.strip() or (title or "").strip()


def strip_gnews_title_suffix(title: str, source: str) -> str:
    t = (title or "").strip()
    s = (source or "").strip()
    if s:
        pattern = rf"\s+[-–—|｜]\s+{re.escape(s)}\s*$"
        cleaned = re.sub(pattern, "", t, flags=re.IGNORECASE).strip()
        if cleaned:
            t = cleaned
    return strip_platform_title_tags(t)


def is_boilerplate_summary(summary_raw: str, title: str, source: str) -> bool:
    s = strip_html(summary_raw)
    if not s:
        return True
    if source and s.endswith(source):
        s_wo_src = s[: -len(source)].strip(" -–—|｜·")
        if normalize_title_key(s_wo_src) == normalize_title_key(title):
            return True
    if normalize_title_key(s) == normalize_title_key(title):
        return True
    # Google News 描述常是 "<title> <source>" 的重复文本
    tk = normalize_title_key(title)
    sk = normalize_title_key(s)
    if tk and sk and (sk == tk or (sk.startswith(tk) and len(sk) - len(tk) <= max(len(source) + 6, 18))):
        return True
    return False


def unwrap_bing_url(url: str) -> str:
    s = safe_url(url)
    if not s:
        return ""
    try:
        parsed = urllib.parse.urlparse(s)
        host = (parsed.hostname or "").lower()
        if "bing.com" in host and parsed.path.lower().endswith("/news/apiclick.aspx"):
            qs = urllib.parse.parse_qs(parsed.query)
            target = (qs.get("url") or [""])[0]
            unwrapped = safe_url(target)
            if unwrapped:
                return unwrapped
    except Exception:
        pass
    return s


def local_tag(tag: str) -> str:
    if "}" in tag:
        return tag.split("}", 1)[1].lower()
    return tag.lower()


def parse_pub_datetime_bj(raw: str) -> dt.datetime | None:
    s = (raw or "").strip()
    if not s:
        return None
    try:
        parsed = email.utils.parsedate_to_datetime(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(BJ_TZ)
    except Exception:
        pass
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?", s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        hh = int(m.group(4) or 12)
        mm = int(m.group(5) or 0)
        ss = int(m.group(6) or 0)
        try:
            return dt.datetime(y, mo, d, hh, mm, ss, tzinfo=BJ_TZ)
        except ValueError:
            return None
    return None


def parse_date_str(raw: str, fallback: str) -> str:
    parsed = parse_pub_datetime_bj(raw)
    if parsed is not None:
        return parsed.strftime("%Y-%m-%d")
    return fallback


def format_cn_month_day(date_str: str) -> str:
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", str(date_str or "").strip())
    if not m:
        return str(date_str or "")
    return f"{int(m.group(2))}月{int(m.group(3))}日"


def safe_url(url: str) -> str:
    s = (url or "").strip()
    if s.startswith("http://") or s.startswith("https://"):
        return s
    return ""


def make_item_id(category: str, title: str, url: str) -> str:
    digest = hashlib.sha1(f"{category}|{title}|{url}".encode("utf-8")).hexdigest()[:10]
    prefix = "fin" if category == "finance" else "ai"
    return f"{prefix}-{digest}"


def parse_feed_xml(
    xml_bytes: bytes,
    source_name: str,
    category: str,
    fallback_date: str,
    filter_ai: bool = False,
) -> list[dict]:
    items: list[dict] = []
    root = ET.fromstring(xml_bytes)

    for elem in root.iter():
        tag = local_tag(elem.tag)
        if tag not in ("item", "entry"):
            continue

        title = ""
        summary_raw = ""
        link = ""
        date_raw = ""

        for child in elem:
            ctag = local_tag(child.tag)
            ctext = (child.text or "").strip()
            if ctag == "title" and not title:
                title = strip_html(ctext)
            elif ctag in ("description", "summary", "content") and not summary_raw:
                summary_raw = ctext
            elif ctag == "link" and not link:
                href = (child.attrib.get("href") or "").strip()
                link = safe_url(href or ctext)
            elif ctag in ("pubdate", "published", "updated") and not date_raw:
                date_raw = ctext

        if not title:
            continue

        if filter_ai and not matches_ai_topic(title, strip_html(summary_raw)):
            continue

        summary = clean_cn_summary(summary_raw, source_name)
        items.append(
            {
                "id": make_item_id(category, title, link),
                "category": category,
                "title": title[:60],
                "summary": summary,
                "source": source_name,
                "date": parse_date_str(date_raw, fallback_date),
                "dateRaw": date_raw,
                "summaryRaw": summary_raw,
                "url": link,
            }
        )

    return items


def parse_search_rss_xml(xml_bytes: bytes, engine: str, default_source: str = "资讯") -> list[dict]:
    """解析 Bing News RSS / Google News RSS 搜索结果。"""
    items: list[dict] = []
    root = ET.fromstring(xml_bytes)

    for elem in root.iter():
        tag = local_tag(elem.tag)
        if tag not in ("item", "entry"):
            continue

        title_raw = ""
        summary_raw = ""
        link_raw = ""
        date_raw = ""
        source_val = ""

        for child in elem:
            ctag = local_tag(child.tag)
            ctext = (child.text or "").strip()
            if ctag == "title" and not title_raw:
                title_raw = strip_html(ctext)
            elif ctag in ("description", "summary", "content") and not summary_raw:
                summary_raw = ctext
            elif ctag == "link" and not link_raw:
                href = (child.attrib.get("href") or "").strip()
                link_raw = href or ctext
            elif ctag in ("pubdate", "published", "updated") and not date_raw:
                date_raw = ctext
            elif ctag == "source" and not source_val:
                source_val = strip_html(ctext)

        if not title_raw:
            continue

        source = (source_val or default_source).strip()[:40]
        if engine == "bing":
            link = unwrap_bing_url(link_raw)
            title = title_raw
        else:
            link = safe_url(link_raw)
            title = strip_gnews_title_suffix(title_raw, source)

        items.append(
            {
                "title": title,
                "summaryRaw": summary_raw,
                "source": source,
                "dateRaw": date_raw,
                "url": link,
                "engine": engine,
            }
        )

    return items


def matches_reset_watch(tool_id: str, title: str, summary: str) -> bool:
    t = strip_platform_title_tags(strip_html(title))
    s = strip_html(summary)
    if not t:
        return False

    if RESET_EVERGREEN_EXCLUDE_RE.search(t):
        return False
    if RESET_NON_QUOTA_EXCLUDE_RE.search(t):
        return False

    # 必须命中强重置动作词（标题）
    if not RESET_ACTION_RE.search(t):
        return False

    # 标题或摘要需含额度/福利上下文，避免无关“重置”误报
    if not RESET_CONTEXT_RE.search(f"{t} {s}"):
        return False

    if tool_id == "codex":
        if CODEX_TITLE_RE.search(t):
            return True
        if (
            CODEX_FALLBACK_BRAND_RE.search(t)
            and CODEX_FALLBACK_QUOTA_RE.search(t)
            and CODEX_FALLBACK_ACTION_RE.search(t)
        ):
            # 排除以 Claude / 反重力为唯一主角的对比标题
            if (CLAUDE_TITLE_RE.search(t) or ANTIGRAVITY_RE.search(t)) and not CODEX_TITLE_RE.search(t):
                return False
            return True
        return False

    if tool_id == "antigravity":
        if ANTIGRAVITY_RE.search(t):
            return True
        if ANTIGRAVITY_RE.search(s) and GOOGLE_GEMINI_RE.search(t):
            return True
        return False

    if tool_id == "claude":
        return bool(CLAUDE_TITLE_RE.search(t))

    return False


def format_reset_summary(
    display_name: str,
    title: str,
    summary_raw: str,
    source: str,
    date_str: str,
    engine: str,
) -> str:
    md_label = format_cn_month_day(date_str)
    src_label = source or "公开资讯"
    if has_cjk(title):
        if engine == "gnews" or is_boilerplate_summary(summary_raw, title, source):
            return f"来自 {src_label} 的最新报道（{md_label}），监测到 {display_name} 额度重置相关动态，可展开查看原文。"
        cleaned = clean_cn_summary(summary_raw, src_label, max_len=96)
        if normalize_title_key(cleaned) == normalize_title_key(title):
            return f"来自 {src_label} 的最新报道（{md_label}），监测到 {display_name} 额度重置相关动态，可展开查看原文。"
        return cleaned
    return f"英文快讯（{src_label} · {md_label}）：监测到 {display_name} 额度重置动态，建议及时查看客户端或官网额度面板。"


def strip_internal_fields(items: list[dict]) -> list[dict]:
    out: list[dict] = []
    for item in items:
        out.append(
            {
                "id": item["id"],
                "category": item["category"],
                "title": item["title"],
                "summary": item["summary"],
                "source": item["source"],
                "date": item["date"],
                "url": item["url"],
            }
        )
    return out


def dedupe_items(items: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out: list[dict] = []
    for item in items:
        key = normalize_title_key(item.get("title") or "")
        if not key or key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def round_robin_pick(buckets: list[list[dict]], limit: int) -> list[dict]:
    """按来源轮询均衡抽取，避免同一媒体占满全部名额。"""
    picked: list[dict] = []
    seen: set[str] = set()
    max_depth = max((len(b) for b in buckets), default=0)

    for depth in range(max_depth):
        for bucket in buckets:
            if depth >= len(bucket):
                continue
            item = bucket[depth]
            key = normalize_title_key(item.get("title") or "")
            if not key or key in seen:
                continue
            seen.add(key)
            picked.append(item)
            if len(picked) >= limit:
                return picked
    return picked


def fetch_url(url: str, timeout: int = FETCH_TIMEOUT, retries: int = 0) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_exc = exc
            if attempt < retries:
                delay = 2.0 if "429" in str(exc) else 0.8
                time.sleep(delay)
    raise last_exc if last_exc is not None else RuntimeError("fetch failed")


def build_search_rss_url(engine: str, lang: str, query: str) -> str:
    q = urllib.parse.quote(query)
    if engine == "bing":
        # 严禁附加 &mkt=zh-CN，会导致 Bing 返回非 XML 页面
        return f"https://www.bing.com/news/search?q={q}&format=rss"
    if lang == "zh":
        return f"https://news.google.com/rss/search?q={q}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
    return f"https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"


def collect_feed_buckets(
    feeds: list[tuple[str, str, bool]],
    category: str,
    today_str: str,
) -> tuple[list[list[dict]], list[dict]]:
    buckets: list[list[dict]] = []
    all_parsed: list[dict] = []
    for source_name, url, filter_ai in feeds:
        try:
            raw = fetch_url(url)
            parsed = dedupe_items(parse_feed_xml(raw, source_name, category, today_str, filter_ai=filter_ai))
            parsed.sort(key=lambda x: str(x.get("date") or ""), reverse=True)
            if parsed:
                all_parsed.extend(parsed)
                buckets.append(parsed[:6])
        except Exception as exc:
            print(f"[warn] 跳过订阅源 {source_name}: {exc}", file=sys.stderr)
    return buckets, all_parsed


def load_existing_reset_watch(path: pathlib.Path = NEWS_JSON_PATH) -> dict[str, dict]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        rw = data.get("resetWatch")
        if not isinstance(rw, dict):
            return {}
        tools = rw.get("tools")
        if not isinstance(tools, list):
            return {}
        out: dict[str, dict] = {}
        for t in tools:
            if isinstance(t, dict) and t.get("id"):
                out[str(t["id"])] = t
        return out
    except Exception:
        return {}


def evaluate_reset_candidates(
    spec: dict,
    candidates: list[dict],
    now_bj: dt.datetime,
) -> dict:
    """对某一款工具的候选新闻做精准匹配、72 小时时效过滤、去重（同标题保留更优直链）与优先级排序。"""
    best_by_key: dict[str, dict] = {}

    for raw in candidates:
        title = strip_platform_title_tags(strip_html(str(raw.get("title") or "")))
        summary_raw = str(raw.get("summaryRaw") or raw.get("summary") or "")
        summary_plain = strip_html(summary_raw)
        source = strip_html(str(raw.get("source") or "公开资讯"))[:40]
        url = safe_url(str(raw.get("url") or ""))
        date_raw = str(raw.get("dateRaw") or raw.get("date") or "")
        engine = str(raw.get("engine") or "rss")

        if is_blocked_reset_source(source, url):
            continue

        if not matches_reset_watch(spec["id"], title, summary_plain):
            continue

        pub_dt = parse_pub_datetime_bj(date_raw)
        if pub_dt is None:
            continue

        age_hours = (now_bj - pub_dt).total_seconds() / 3600.0
        if age_hours < RESET_FUTURE_TOLERANCE_HOURS or age_hours > RESET_WINDOW_HOURS:
            continue

        title_key = normalize_title_key(title)
        if not title_key:
            continue

        freshness_tier = 0 if age_hours <= RESET_TODAY_HOURS else 1
        cn_rank = 0 if has_cjk(title) else 1
        direct_rank = 0 if (url and not is_google_news_url(url)) else 1
        date_str = pub_dt.strftime("%Y-%m-%d")
        sort_key = (freshness_tier, cn_rank, direct_rank, -pub_dt.timestamp())

        entry = {
            "title": title[:90],
            "summary": format_reset_summary(
                spec["displayName"], title, summary_raw, source, date_str, engine
            ),
            "source": source,
            "date": date_str,
            "url": url,
            "_ageHours": age_hours,
            "_sortKey": sort_key,
        }

        prev = best_by_key.get(title_key)
        if prev is None or sort_key < prev["_sortKey"]:
            best_by_key[title_key] = entry

    matched = sorted(best_by_key.values(), key=lambda x: x["_sortKey"])
    top_raw = matched[:MAX_RESET_ITEMS_PER_TOOL]
    if not top_raw:
        return {
            "id": spec["id"],
            "name": spec["name"],
            "alias": spec["alias"],
            "hasReset": False,
            "status": "none",
            "statusLabel": "暂无重置",
            "headline": "",
            "summary": f"近 {RESET_WINDOW_DAYS} 日未监测到官方额度重置新闻。",
            "source": "",
            "date": "",
            "url": "",
            "items": [],
        }

    top_clean = [
        {
            "title": m["title"],
            "summary": m["summary"],
            "source": m["source"],
            "date": m["date"],
            "url": m["url"],
        }
        for m in top_raw
    ]
    best = top_raw[0]
    is_today = best["_ageHours"] <= RESET_TODAY_HOURS
    return {
        "id": spec["id"],
        "name": spec["name"],
        "alias": spec["alias"],
        "hasReset": True,
        "status": "today" if is_today else "recent",
        "statusLabel": "有新重置" if is_today else f"近{RESET_WINDOW_DAYS}日有重置",
        "headline": best["title"],
        "summary": best["summary"],
        "source": best["source"],
        "date": best["date"],
        "url": best["url"],
        "items": top_clean,
    }


def collect_reset_watch(
    ai_all_items: list[dict],
    now_bj: dt.datetime,
    existing_by_id: dict[str, dict] | None = None,
) -> dict:
    existing_map = existing_by_id if existing_by_id is not None else load_existing_reset_watch()
    tools_out: list[dict] = []

    for spec in RESET_WATCH_SPECS:
        candidates: list[dict] = []
        for item in ai_all_items:
            candidates.append(
                {
                    "title": item.get("title") or "",
                    "summaryRaw": item.get("summaryRaw") or item.get("summary") or "",
                    "source": item.get("source") or "",
                    "dateRaw": item.get("dateRaw") or item.get("date") or "",
                    "url": item.get("url") or "",
                    "engine": "rss",
                }
            )

        fetched_ok = 0
        for engine, lang, query in spec["queries"]:
            url = build_search_rss_url(engine, lang, query)
            retries = 1
            if engine == "gnews":
                time.sleep(0.6)
            try:
                raw_bytes = fetch_url(url, timeout=RESET_FETCH_TIMEOUT, retries=retries)
                parsed = parse_search_rss_xml(raw_bytes, engine=engine)
                fetched_ok += 1
                candidates.extend(parsed)
            except Exception as exc:
                print(
                    f"[warn] 重置监测源跳过 ({spec['id']}/{engine}/{lang}): {exc}",
                    file=sys.stderr,
                )

        if fetched_ok == 0 and spec["id"] in existing_map:
            print(
                f"[warn] {spec['name']} 全部监测源均失败，保留旧记录不误报。",
                file=sys.stderr,
            )
            tools_out.append(existing_map[spec["id"]])
            continue

        result = evaluate_reset_candidates(spec, candidates, now_bj)
        tools_out.append(result)

    return {
        "checkedAt": now_bj.strftime("%Y-%m-%d %H:%M"),
        "windowDays": RESET_WINDOW_DAYS,
        "tools": tools_out,
    }


def summarize_with_gemini(ai_items: list[dict], fin_items: list[dict], today_str: str) -> list[dict] | None:
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None

    model = (os.environ.get("GEMINI_MODEL") or "gemini-2.5-flash").strip()
    endpoint = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        f"?key={api_key}"
    )

    payload_candidates = {
        "ai": strip_internal_fields(ai_items[:10]),
        "finance": strip_internal_fields(fin_items[:10]),
    }

    prompt = (
        "请从以下候选新闻中筛选出最重要的 4 条 AI 前沿新闻和 4 条全球/中国金融财经新闻，"
        "整理为面向中文用户的极简每日要闻。要求：\n"
        "1. 每条输出严格字段：category（只能是 \"ai\" 或 \"finance\"）、title（22字以内简体中文标题）、"
        "summary（1到2句精炼简体中文总结，70字以内）、source（保留来源名）、date（YYYY-MM-DD）、url（保留原链接，勿编造）。\n"
        "2. 只输出纯 JSON 数组，不要包含 Markdown 代码块或任何额外解释。\n"
        "候选新闻如下：\n"
        + json.dumps(payload_candidates, ensure_ascii=False)
    )

    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
    }

    req = urllib.request.Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        text = data["candidates"][0]["content"]["parts"][0]["text"].strip()
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE).strip()
        arr = json.loads(text)
        if not isinstance(arr, list):
            return None

        cleaned: list[dict] = []
        for entry in arr:
            if not isinstance(entry, dict):
                continue
            cat = entry.get("category")
            if cat not in ("ai", "finance"):
                continue
            title = strip_html(str(entry.get("title") or ""))[:60]
            summary = clean_cn_summary(
                str(entry.get("summary") or ""),
                str(entry.get("source") or "公开资讯"),
                max_len=110,
            )
            source = strip_html(str(entry.get("source") or "公开资讯"))[:40]
            date_s = parse_date_str(str(entry.get("date") or ""), today_str)
            url = safe_url(str(entry.get("url") or ""))
            if not title or not summary:
                continue
            cleaned.append(
                {
                    "id": make_item_id(cat, title, url),
                    "category": cat,
                    "title": title,
                    "summary": summary,
                    "source": source,
                    "date": date_s,
                    "url": url,
                }
            )

        ai_out = [x for x in cleaned if x["category"] == "ai"][:MAX_PER_CATEGORY]
        fin_out = [x for x in cleaned if x["category"] == "finance"][:MAX_PER_CATEGORY]
        if len(ai_out) == 0 and len(fin_out) == 0:
            return None
        return ai_out + fin_out
    except Exception as exc:
        print(f"[warn] Gemini 提炼失败，降级为清洗后的中文 RSS 条目: {exc}", file=sys.stderr)
        return None


def refine_reset_watch_with_gemini(reset_watch: dict) -> dict:
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return reset_watch

    to_refine: list[dict] = []
    for tool in reset_watch.get("tools", []):
        if not tool.get("hasReset"):
            continue
        headline = str(tool.get("headline") or "")
        if headline and not has_cjk(headline):
            to_refine.append(
                {
                    "id": tool["id"],
                    "title": headline,
                    "source": tool.get("source") or "",
                    "date": tool.get("date") or "",
                }
            )

    if not to_refine:
        return reset_watch

    model = (os.environ.get("GEMINI_MODEL") or "gemini-2.5-flash").strip()
    endpoint = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        f"?key={api_key}"
    )
    prompt = (
        "请将以下英文 AI 额度重置快讯标题准确翻译并润色为简洁的简体中文，"
        "每条输出 JSON 对象，包含 id、headline（24字以内中文标题）、summary（1句话中文要点，55字以内，不要编造未提及的事实）。"
        "只输出纯 JSON 数组：\n"
        + json.dumps(to_refine, ensure_ascii=False)
    )
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
    }
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        text = data["candidates"][0]["content"]["parts"][0]["text"].strip()
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE).strip()
        arr = json.loads(text)
        if not isinstance(arr, list):
            return reset_watch
        mapped = {
            str(x.get("id")): x
            for x in arr
            if isinstance(x, dict) and x.get("id") and x.get("headline")
        }
        for tool in reset_watch.get("tools", []):
            hit = mapped.get(str(tool.get("id")))
            if not hit:
                continue
            cn_head = strip_html(str(hit.get("headline") or ""))[:60]
            cn_sum = strip_html(str(hit.get("summary") or ""))[:110]
            if cn_head:
                tool["headline"] = cn_head
                if tool.get("items"):
                    tool["items"][0]["title"] = cn_head
            if cn_sum:
                tool["summary"] = cn_sum
                if tool.get("items"):
                    tool["items"][0]["summary"] = cn_sum
    except Exception as exc:
        print(f"[warn] Gemini 润色重置快讯失败，保留原始快讯: {exc}", file=sys.stderr)
    return reset_watch


def atomic_write_text(path: pathlib.Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def write_news_bundle(
    news_obj: dict,
    json_path: pathlib.Path = NEWS_JSON_PATH,
    js_path: pathlib.Path = NEWS_JS_PATH,
) -> None:
    json_text = json.dumps(news_obj, ensure_ascii=False, indent=2) + "\n"
    js_text = "window.__INITIAL_NEWS__ = " + json.dumps(news_obj, ensure_ascii=False, indent=2) + ";\n"
    atomic_write_text(json_path, json_text)
    atomic_write_text(js_path, js_text)


def run_self_test() -> int:
    sample_ai_rss = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>Demo CN Tech</title>
      <item>
        <title>某新手机正式发布，支持百瓦快充</title>
        <description>外观轻薄，预计下周开售。</description>
        <link>https://example.com/phone-1</link>
        <pubDate>Sat, 26 Dec 2026 07:00:00 GMT</pubDate>
      </item>
      <item>
        <title>开源大模型智能体框架完成升级</title>
        <description><![CDATA[<p>量子位 | 公众号 QbitAI 新版本显著提升长程推理稳定性，并降低工具调用延迟。点击阅读原文</p>]]></description>
        <link>https://example.com/ai-1</link>
        <pubDate>Sat, 26 Dec 2026 07:10:00 GMT</pubDate>
      </item>
      <item>
        <title>开源大模型智能体框架完成升级</title>
        <description>重复标题应被去重。</description>
        <link>https://example.com/ai-dup</link>
        <pubDate>Sat, 26 Dec 2026 07:15:00 GMT</pubDate>
      </item>
    </channel></rss>""".encode("utf-8")

    sample_fin_rss = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>Demo CN Fin</title>
      <item>
        <title>央行开展逆回购操作维护流动性平稳</title>
        <description>【快讯】人民网12月26日电，央行今日开展公开市场操作，保持市场流动性合理充裕。本文来自微信公众号某某财经</description>
        <link>https://example.com/fin-1</link>
        <pubDate>Sat, 26 Dec 2026 06:30:00 GMT</pubDate>
      </item>
    </channel></rss>""".encode("utf-8")

    ai_parsed = dedupe_items(parse_feed_xml(sample_ai_rss, "量子位", "ai", "2026-12-26", filter_ai=True))
    fin_parsed = dedupe_items(parse_feed_xml(sample_fin_rss, "人民网财经", "finance", "2026-12-26", filter_ai=False))

    assert len(ai_parsed) == 1, f"AI 过滤或去重失败: {len(ai_parsed)}"
    assert "公众号" not in ai_parsed[0]["summary"], ai_parsed[0]["summary"]
    assert "阅读原文" not in ai_parsed[0]["summary"], ai_parsed[0]["summary"]
    assert not matches_ai_topic("火车轨 rail safety check", "said hello")

    assert len(fin_parsed) == 1
    assert "微信公众号" not in fin_parsed[0]["summary"], fin_parsed[0]["summary"]
    assert "人民网12月26日电" not in fin_parsed[0]["summary"], fin_parsed[0]["summary"]
    assert safe_url("javascript:alert(1)") == ""

    picked = round_robin_pick(
        [
            [{"title": "A1"}, {"title": "A2"}],
            [{"title": "B1"}, {"title": "B2"}],
            [{"title": "C1"}],
        ],
        4,
    )
    assert [x["title"] for x in picked] == ["A1", "B1", "C1", "A2"], f"轮询均衡失败: {picked}"

    # 1) Bing News apiclick 解链 + <News:Source> 解析
    sample_bing_rss = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:News="http://www.bing.com/schema/news"><channel><title>Bing</title>
      <item>
        <title>OpenAI 负责人确认 Codex 额度今日再度重置</title>
        <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3A%2F%2Fwww.ithome.com%2F1%2F047%2F771.htm&amp;c=123</link>
        <description>OpenAI 宣布面向订阅用户进行新一轮 Codex 额度重置。</description>
        <pubDate>Tue, 29 Dec 2026 06:00:00 GMT</pubDate>
        <News:Source>IT之家</News:Source>
      </item>
    </channel></rss>""".encode("utf-8")
    bing_items = parse_search_rss_xml(sample_bing_rss, engine="bing")
    assert len(bing_items) == 1
    assert bing_items[0]["url"] == "https://www.ithome.com/1/047/771.htm", bing_items[0]["url"]
    assert bing_items[0]["source"] == "IT之家", bing_items[0]["source"]

    # 2) Google News 标题去尾巴与样板摘要识别
    sample_gnews_rss = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>GNews</title>
      <item>
        <title>ChatGPT limits set to reset again: Don't waste a saved one - Notebookcheck</title>
        <link>https://news.google.com/rss/articles/CBMiDemo123</link>
        <description>&lt;a href="https://news.google.com/rss/articles/CBMiDemo123"&gt;ChatGPT limits set to reset again: Don't waste a saved one&lt;/a&gt; Notebookcheck</description>
        <pubDate>Tue, 29 Dec 2026 07:37:00 GMT</pubDate>
        <source url="https://www.notebookcheck.net">Notebookcheck</source>
      </item>
    </channel></rss>""".encode("utf-8")
    gnews_items = parse_search_rss_xml(sample_gnews_rss, engine="gnews")
    assert len(gnews_items) == 1
    assert gnews_items[0]["title"] == "ChatGPT limits set to reset again: Don't waste a saved one", gnews_items[0]["title"]
    assert is_boilerplate_summary(gnews_items[0]["summaryRaw"], gnews_items[0]["title"], gnews_items[0]["source"])

    # 3) 正例 / 反例精准匹配
    assert matches_reset_watch("codex", "OpenAI Codex usage limits reset again", "holiday refill")
    assert matches_reset_watch("codex", "ChatGPT limits set to reset again: Don't waste a saved one", "")
    assert matches_reset_watch("antigravity", "Google Antigravity resets Gemini quota as holiday surprise", "")
    assert matches_reset_watch("antigravity", "谷歌反重力额度已补满且周刷新照旧", "")
    assert matches_reset_watch("claude", "Anthropic offers Claude 2x usage and free limit reset", "")
    assert matches_reset_watch("claude", "订阅用户称，Claude 的用量限额重置提示在到期前就消失了", "")

    assert not matches_reset_watch("antigravity", "把这篇省 token 指南喂给谷歌反重力！同样额度多干一半活", "省额度教程")
    assert not matches_reset_watch("claude", "Claude Usage Limits: When They Reset on Each Plan", "Guide")
    assert not matches_reset_watch("claude", "Claude Usage Limits: Session, Weekly and Message Caps", "")
    assert not matches_reset_watch("claude", "建议连夜卸载 Claude，这才叫 AI 安全", "安全分析")
    assert not matches_reset_watch("codex", "Codex 账号密码重置失败怎么办", "安全设置")
    assert not matches_reset_watch("codex", "OpenAI 与 Claude 对比：Claude 额度限时重置", "")
    # 新浪聚合标签剥离防串台误报
    assert matches_reset_watch("codex", "Codex 额度重置了，昨晚没安排高难度任务有点后悔|ChatGPT|Codex|反重力_新浪新闻", "")
    assert not matches_reset_watch("antigravity", "Codex 额度重置了，昨晚没安排高难度任务有点后悔|ChatGPT|Codex|反重力_新浪新闻", "")
    assert strip_platform_title_tags("累计 Token 都 703 亿了，额度重置却像开了无限续杯|OpenAI|Tibo|额度_新浪新闻") == "累计 Token 都 703 亿了，额度重置却像开了无限续杯"
    # 多主题拼盘汇总排除与聚焦报道保留
    assert not matches_reset_watch("antigravity", "AI Model Size Explained, Antigravity Quota Resets, and Waymo in Pennsylvania", "")
    assert matches_reset_watch("antigravity", "Antigravity Quota Reset: 3 Confirmed, 4th Unverified", "")
    # 低质/不可直连来源与社交聚合排除
    assert is_blocked_reset_source("禁闻网", "https://news.google.com/rss/articles/demo")
    assert is_blocked_reset_source("Digg", "https://digg.com/tech/123")
    assert not is_blocked_reset_source("Notebookcheck", "https://www.notebookcheck.net/demo")

    # 4) 72 小时时效过滤与排序偏好（中文直链优先）
    now_bj = dt.datetime(2026, 12, 29, 22, 0, 0, tzinfo=BJ_TZ)
    codex_spec = RESET_WATCH_SPECS[0]
    anti_spec = RESET_WATCH_SPECS[1]
    claude_spec = RESET_WATCH_SPECS[2]

    codex_res = evaluate_reset_candidates(
        codex_spec,
        gnews_items + bing_items,
        now_bj,
    )
    assert codex_res["hasReset"] is True and codex_res["status"] == "today"
    assert codex_res["source"] == "IT之家", f"应优先中文直链: {codex_res}"
    assert len(codex_res["items"]) == 2

    anti_old = evaluate_reset_candidates(
        anti_spec,
        [
            {
                "title": "Google Antigravity resets Gemini quota as holiday surprise",
                "summaryRaw": "Antigravity holiday reset",
                "source": "9to5Google",
                "dateRaw": "Thu, 24 Dec 2026 16:28:00 GMT",
                "url": "https://9to5google.com/2026/12/24/reset",
                "engine": "bing",
            }
        ],
        now_bj,
    )
    assert anti_old["hasReset"] is False and anti_old["status"] == "none", anti_old

    claude_recent = evaluate_reset_candidates(
        claude_spec,
        [
            {
                "title": "订阅用户称，Claude 的用量限额重置提示在到期前就消失了",
                "summaryRaw": "订阅用户称，Claude 的用量限额重置提示在到期前就消失了 Notebookcheck CN",
                "source": "Notebookcheck CN",
                "dateRaw": "Sun, 27 Dec 2026 12:00:00 GMT",
                "url": "https://news.google.com/rss/articles/CBMiClaude",
                "engine": "gnews",
            }
        ],
        now_bj,
    )
    assert claude_recent["hasReset"] is True and claude_recent["status"] == "recent", claude_recent

    # 同标题 GNews 在前、Bing 直链在后时，去重应保留 Bing 直链
    dedupe_prefer_direct = evaluate_reset_candidates(
        codex_spec,
        [
            {
                "title": "ChatGPT limits set to reset again: Don't waste a saved one",
                "summaryRaw": "Notebookcheck",
                "source": "Notebookcheck",
                "dateRaw": "Tue, 29 Dec 2026 07:37:00 GMT",
                "url": "https://news.google.com/rss/articles/CBMiGNewsDup",
                "engine": "gnews",
            },
            {
                "title": "ChatGPT limits set to reset again: Don't waste a saved one",
                "summaryRaw": "OpenAI holiday reset details.",
                "source": "Notebookcheck",
                "dateRaw": "Tue, 29 Dec 2026 00:38:00 GMT",
                "url": "https://www.notebookcheck.net/ChatGPT-limits-set-to-reset-again.html",
                "engine": "bing",
            },
        ],
        now_bj,
    )
    assert len(dedupe_prefer_direct["items"]) == 1
    assert dedupe_prefer_direct["url"].startswith("https://www.notebookcheck.net/"), dedupe_prefer_direct

    # 被屏蔽来源（禁闻网 / Digg）应从候选中剔除
    anti_filtered = evaluate_reset_candidates(
        anti_spec,
        [
            {
                "title": "Google Antigravity 再次为全体用户重置 Gemini 配额，周刷新时间不变",
                "summaryRaw": "",
                "source": "禁闻网",
                "dateRaw": "Tue, 29 Dec 2026 01:00:00 GMT",
                "url": "https://news.google.com/rss/articles/demoBanned",
                "engine": "gnews",
            },
            {
                "title": "Gemini quota reset announced for Antigravity, minus the weekly timer shuffle",
                "summaryRaw": "",
                "source": "Digg",
                "dateRaw": "Tue, 29 Dec 2026 01:00:00 GMT",
                "url": "https://digg.com/demo",
                "engine": "gnews",
            },
            {
                "title": "Antigravity Quota Reset: 3 Confirmed, 4th Unverified",
                "summaryRaw": "",
                "source": "explainx.ai",
                "dateRaw": "Tue, 29 Dec 2026 00:00:00 GMT",
                "url": "https://news.google.com/rss/articles/demoExplainx",
                "engine": "gnews",
            },
        ],
        now_bj,
    )
    assert len(anti_filtered["items"]) == 1
    assert anti_filtered["source"] == "explainx.ai", anti_filtered

    # 5) 验证 Bing URL 不含 mkt=zh-CN
    assert "mkt=" not in build_search_rss_url("bing", "zh", "Codex 额度 重置")

    # 6) 原子写入与结构校验
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = pathlib.Path(tmp)
        jp = tmp_dir / "news.json"
        jsp = tmp_dir / "news.js"
        payload = {
            "updatedAt": "2026-12-29",
            "mode": "test",
            "resetWatch": {
                "checkedAt": "2026-12-29 22:00",
                "windowDays": RESET_WINDOW_DAYS,
                "tools": [codex_res, anti_old, claude_recent],
            },
            "items": strip_internal_fields(ai_parsed + fin_parsed),
        }
        write_news_bundle(payload, jp, jsp)
        loaded = json.loads(jp.read_text(encoding="utf-8"))
        js_raw = jsp.read_text(encoding="utf-8")
        assert len(loaded["items"]) == 2
        assert [t["id"] for t in loaded["resetWatch"]["tools"]] == ["codex", "antigravity", "claude"]
        assert js_raw.startswith("window.__INITIAL_NEWS__ = ")
        assert js_raw.strip().endswith(";")

    print(
        "SELF-TEST OK: 中文 RSS 解析、AI 关键词过滤、噪音清洗、轮询均衡、"
        "Bing/GNews 解析、三款软件重置监测防误报与 72h 窗口、JSON/JS 原子写入全部通过。"
    )
    return 0


def main() -> int:
    if "--test-self" in sys.argv:
        return run_self_test()

    now_bj = dt.datetime.now(BJ_TZ)
    today_str = now_bj.strftime("%Y-%m-%d")

    ai_buckets, ai_all_items = collect_feed_buckets(AI_FEEDS, "ai", today_str)
    fin_buckets, _ = collect_feed_buckets(FINANCE_FEEDS, "finance", today_str)

    ai_picked = round_robin_pick(ai_buckets, MAX_PER_CATEGORY)
    fin_picked = round_robin_pick(fin_buckets, MAX_PER_CATEGORY)

    reset_watch = collect_reset_watch(ai_all_items, now_bj)
    reset_watch = refine_reset_watch_with_gemini(reset_watch)

    if not ai_picked and not fin_picked:
        # 常规源全失败时，仍保留原有 items，但更新有效的 resetWatch
        if NEWS_JSON_PATH.exists():
            try:
                old_obj = json.loads(NEWS_JSON_PATH.read_text(encoding="utf-8"))
                if isinstance(old_obj, dict) and old_obj.get("items"):
                    old_obj["resetWatch"] = reset_watch
                    write_news_bundle(old_obj)
                    print("[warn] 常规要闻未抓到新条目，已保留原 items 并刷新 resetWatch。")
                    return 0
            except Exception:
                pass
        print("[warn] 未抓取到任何新条目，保留现有 data/news.json 与 data/news.js 不变。")
        return 0

    ai_pool = round_robin_pick(ai_buckets, 10)
    fin_pool = round_robin_pick(fin_buckets, 10)
    summarized = summarize_with_gemini(ai_pool, fin_pool, today_str)
    if summarized:
        items = summarized
        mode = "gemini"
    else:
        items = strip_internal_fields(ai_picked + fin_picked)
        mode = "rss-cn"

    news_obj = {
        "updatedAt": today_str,
        "mode": mode,
        "resetWatch": reset_watch,
        "items": items,
    }
    write_news_bundle(news_obj)
    watch_summary = ", ".join(f"{t['id']}={t['status']}" for t in reset_watch["tools"])
    print(
        f"[ok] 已更新 {len(items)} 条中文要闻（AI={len(ai_picked)}, finance={len(fin_picked)}, "
        f"mode={mode}, date={today_str}）| 重置监测: {watch_summary}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
