#!/usr/bin/env python3
"""每日 AI 与金融要闻更新脚本（零第三方依赖，仅使用 Python 3 标准库）。

- 从稳定公开 RSS/Atom 源抓取最新 AI 与金融条目
- 若配置环境变量 GEMINI_API_KEY，则调用 Gemini REST API 提炼中文标题与精炼摘要
- 未配置 API Key 或调用失败时，自动降级为清洗后的结构化 RSS 条目
- 全部抓取失败时退出码 0 并保留原文件，绝不清空现有要闻
- 同时原子写出 data/news.json 与 data/news.js
- 支持 --test-self 进行完全离线的解析与生成自检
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
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
NEWS_JSON_PATH = DATA_DIR / "news.json"
NEWS_JS_PATH = DATA_DIR / "news.js"

FETCH_TIMEOUT = 12
MAX_PER_CATEGORY = 4
USER_AGENT = "DailyHubNewsBot/1.0 (+https://pages.github.com/)"

AI_FEEDS = [
    ("TechCrunch AI", "https://techcrunch.com/category/artificial-intelligence/feed/"),
    ("The Verge AI", "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml"),
    ("MIT Tech Review", "https://www.technologyreview.com/topic/artificial-intelligence/feed/"),
]

FINANCE_FEEDS = [
    ("CNBC Finance", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664"),
    ("MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_topstories"),
    ("WSJ Markets", "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain"),
]


def strip_html(raw: str) -> str:
    text = html.unescape(raw or "")
    text = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def local_tag(tag: str) -> str:
    if "}" in tag:
        return tag.split("}", 1)[1].lower()
    return tag.lower()


def parse_date_str(raw: str, fallback: str) -> str:
    s = (raw or "").strip()
    if not s:
        return fallback
    try:
        parsed = email.utils.parsedate_to_datetime(s)
        return parsed.strftime("%Y-%m-%d")
    except Exception:
        pass
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    return fallback


def safe_url(url: str) -> str:
    s = (url or "").strip()
    if s.startswith("http://") or s.startswith("https://"):
        return s
    return ""


def make_item_id(category: str, title: str, url: str) -> str:
    digest = hashlib.sha1(f"{category}|{title}|{url}".encode("utf-8")).hexdigest()[:10]
    prefix = "fin" if category == "finance" else "ai"
    return f"{prefix}-{digest}"


def parse_feed_xml(xml_bytes: bytes, source_name: str, category: str, fallback_date: str) -> list[dict]:
    items: list[dict] = []
    root = ET.fromstring(xml_bytes)

    for elem in root.iter():
        tag = local_tag(elem.tag)
        if tag not in ("item", "entry"):
            continue

        title = ""
        summary = ""
        link = ""
        date_raw = ""

        for child in elem:
            ctag = local_tag(child.tag)
            ctext = (child.text or "").strip()
            if ctag == "title" and not title:
                title = strip_html(ctext)
            elif ctag in ("description", "summary", "content") and not summary:
                summary = strip_html(ctext)
            elif ctag == "link" and not link:
                href = (child.attrib.get("href") or "").strip()
                link = safe_url(href or ctext)
            elif ctag in ("pubdate", "published", "updated") and not date_raw:
                date_raw = ctext

        if not title:
            continue

        if len(summary) > 160:
            summary = summary[:157].rstrip() + "…"
        if not summary:
            summary = f"来自 {source_name} 的最新动态，点击展开查看原文详情。"

        items.append(
            {
                "id": make_item_id(category, title, link),
                "category": category,
                "title": title[:100],
                "summary": summary,
                "source": source_name,
                "date": parse_date_str(date_raw, fallback_date),
                "url": link,
            }
        )

    return items


def dedupe_items(items: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out: list[dict] = []
    for item in items:
        key = re.sub(r"\W+", "", (item.get("title") or "").lower())
        if not key or key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def fetch_url(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as resp:
        return resp.read()


def collect_feeds(feeds: list[tuple[str, str]], category: str, today_str: str) -> list[dict]:
    collected: list[dict] = []
    for source_name, url in feeds:
        try:
            raw = fetch_url(url)
            parsed = parse_feed_xml(raw, source_name, category, today_str)
            collected.extend(parsed[:6])
        except Exception as exc:
            print(f"[warn] 跳过订阅源 {source_name}: {exc}", file=sys.stderr)
    return dedupe_items(collected)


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
        "ai": ai_items[:10],
        "finance": fin_items[:10],
    }

    prompt = (
        "请从以下候选新闻中筛选出最重要的 4 条 AI 前沿新闻和 4 条全球金融新闻，"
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
            summary = strip_html(str(entry.get("summary") or ""))[:140]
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
        print(f"[warn] Gemini 提炼失败，降级为原始 RSS 条目: {exc}", file=sys.stderr)
        return None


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


def write_news_bundle(news_obj: dict, json_path: pathlib.Path = NEWS_JSON_PATH, js_path: pathlib.Path = NEWS_JS_PATH) -> None:
    json_text = json.dumps(news_obj, ensure_ascii=False, indent=2) + "\n"
    js_text = "window.__INITIAL_NEWS__ = " + json.dumps(news_obj, ensure_ascii=False, indent=2) + ";\n"
    atomic_write_text(json_path, json_text)
    atomic_write_text(js_path, js_text)


def run_self_test() -> int:
    sample_rss = b"""<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>Demo</title>
      <item>
        <title>Frontier &amp; Agentic Model Release</title>
        <description>&lt;p&gt;New benchmark shows &lt;b&gt;strong&lt;/b&gt; reasoning.&lt;/p&gt;</description>
        <link>https://example.com/ai-1</link>
        <pubDate>Sat, 26 Dec 2026 07:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Frontier &amp; Agentic Model Release</title>
        <description>Duplicate entry should be removed.</description>
        <link>https://example.com/ai-dup</link>
        <pubDate>Sat, 26 Dec 2026 07:05:00 GMT</pubDate>
      </item>
    </channel></rss>"""

    sample_atom = b"""<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>Treasury Yields Hold Steady</title>
        <summary>Investors digest latest inflation data ahead of year-end.</summary>
        <link rel="alternate" href="https://example.com/fin-1" />
        <updated>2026-12-26T06:30:00Z</updated>
      </entry>
    </feed>"""

    ai_parsed = dedupe_items(parse_feed_xml(sample_rss, "Test AI", "ai", "2026-12-26"))
    fin_parsed = dedupe_items(parse_feed_xml(sample_atom, "Test Fin", "finance", "2026-12-26"))

    assert len(ai_parsed) == 1, f"去重失败: {len(ai_parsed)}"
    assert ai_parsed[0]["title"] == "Frontier & Agentic Model Release"
    assert "<" not in ai_parsed[0]["summary"] and ">" not in ai_parsed[0]["summary"]
    assert ai_parsed[0]["date"] == "2026-12-26"
    assert ai_parsed[0]["url"] == "https://example.com/ai-1"

    assert len(fin_parsed) == 1
    assert fin_parsed[0]["category"] == "finance"
    assert fin_parsed[0]["url"] == "https://example.com/fin-1"
    assert safe_url("javascript:alert(1)") == ""

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = pathlib.Path(tmp)
        jp = tmp_dir / "news.json"
        jsp = tmp_dir / "news.js"
        payload = {"updatedAt": "2026-12-26", "mode": "test", "items": ai_parsed + fin_parsed}
        write_news_bundle(payload, jp, jsp)
        loaded = json.loads(jp.read_text(encoding="utf-8"))
        js_raw = jsp.read_text(encoding="utf-8")
        assert len(loaded["items"]) == 2
        assert js_raw.startswith("window.__INITIAL_NEWS__ = ")
        assert js_raw.strip().endswith(";")

    print("SELF-TEST OK: RSS/Atom 解析、HTML 清洗、去重、URL 过滤与 JSON/JS 原子写入全部通过。")
    return 0


def main() -> int:
    if "--test-self" in sys.argv:
        return run_self_test()

    now_bj = dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
    today_str = now_bj.strftime("%Y-%m-%d")

    ai_raw = collect_feeds(AI_FEEDS, "ai", today_str)
    fin_raw = collect_feeds(FINANCE_FEEDS, "finance", today_str)

    if not ai_raw and not fin_raw:
        print("[warn] 未抓取到任何新条目，保留现有 data/news.json 与 data/news.js 不变。")
        return 0

    summarized = summarize_with_gemini(ai_raw, fin_raw, today_str)
    if summarized:
        items = summarized
        mode = "gemini"
    else:
        items = ai_raw[:MAX_PER_CATEGORY] + fin_raw[:MAX_PER_CATEGORY]
        mode = "rss"

    news_obj = {
        "updatedAt": today_str,
        "mode": mode,
        "items": items,
    }
    write_news_bundle(news_obj)
    print(f"[ok] 已更新 {len(items)} 条要闻（mode={mode}, date={today_str}）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
