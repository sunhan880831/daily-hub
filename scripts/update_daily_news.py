#!/usr/bin/env python3
"""每日 AI 与金融要闻更新脚本（零第三方依赖，仅使用 Python 3 标准库）。

- 使用国内无 VPN 可直连的纯简体中文权威 RSS 源
- 对综合科技源按 AI 关键词过滤，对多源结果轮询均衡挑选 4 条 AI + 4 条金融
- 清洗冗余公众号尾巴与 HTML 标签，按中文句末自然截断保持整齐简短
- 若配置环境变量 GEMINI_API_KEY，则调用 Gemini REST API 进一步精炼；未配置时直接产出优质简体中文
- 全部抓取失败时退出码 0 并保留原文件，绝不清空现有要闻
- 同时原子写出 data/news.json 与 data/news.js
- 支持 --test-self 进行完全离线的解析、过滤、清洗、轮询与写入自检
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
import urllib.request
import xml.etree.ElementTree as ET

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
NEWS_JSON_PATH = DATA_DIR / "news.json"
NEWS_JS_PATH = DATA_DIR / "news.js"

FETCH_TIMEOUT = 15
MAX_PER_CATEGORY = 4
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

    # 优先按中文句末自然截断，避免半句话生硬截开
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
            # 短英文词使用边界匹配，避免把 "rail" / "said" 误判为 "ai"
            if re.search(rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])", hay):
                return True
        elif kw in hay:
            return True
    return False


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
                "url": link,
            }
        )

    return items


def dedupe_items(items: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out: list[dict] = []
    for item in items:
        key = re.sub(r"[\W_]+", "", (item.get("title") or "").lower())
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
            key = re.sub(r"[\W_]+", "", (item.get("title") or "").lower())
            if not key or key in seen:
                continue
            seen.add(key)
            picked.append(item)
            if len(picked) >= limit:
                return picked
    return picked


def fetch_url(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as resp:
        return resp.read()


def collect_feed_buckets(feeds: list[tuple[str, str, bool]], category: str, today_str: str) -> list[list[dict]]:
    buckets: list[list[dict]] = []
    for source_name, url, filter_ai in feeds:
        try:
            raw = fetch_url(url)
            parsed = dedupe_items(parse_feed_xml(raw, source_name, category, today_str, filter_ai=filter_ai))
            parsed.sort(key=lambda x: str(x.get("date") or ""), reverse=True)
            if parsed:
                buckets.append(parsed[:6])
        except Exception as exc:
            print(f"[warn] 跳过订阅源 {source_name}: {exc}", file=sys.stderr)
    return buckets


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
            summary = clean_cn_summary(str(entry.get("summary") or ""), str(entry.get("source") or "公开资讯"), max_len=110)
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

    print("SELF-TEST OK: 中文 RSS 解析、AI 关键词过滤、噪音清洗、轮询均衡与 JSON/JS 原子写入全部通过。")
    return 0


def main() -> int:
    if "--test-self" in sys.argv:
        return run_self_test()

    now_bj = dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
    today_str = now_bj.strftime("%Y-%m-%d")

    ai_buckets = collect_feed_buckets(AI_FEEDS, "ai", today_str)
    fin_buckets = collect_feed_buckets(FINANCE_FEEDS, "finance", today_str)

    ai_picked = round_robin_pick(ai_buckets, MAX_PER_CATEGORY)
    fin_picked = round_robin_pick(fin_buckets, MAX_PER_CATEGORY)

    if not ai_picked and not fin_picked:
        print("[warn] 未抓取到任何新条目，保留现有 data/news.json 与 data/news.js 不变。")
        return 0

    ai_pool = round_robin_pick(ai_buckets, 10)
    fin_pool = round_robin_pick(fin_buckets, 10)
    summarized = summarize_with_gemini(ai_pool, fin_pool, today_str)
    if summarized:
        items = summarized
        mode = "gemini"
    else:
        items = ai_picked + fin_picked
        mode = "rss-cn"

    news_obj = {
        "updatedAt": today_str,
        "mode": mode,
        "items": items,
    }
    write_news_bundle(news_obj)
    print(f"[ok] 已更新 {len(items)} 条中文要闻（AI={len(ai_picked)}, finance={len(fin_picked)}, mode={mode}, date={today_str}）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
