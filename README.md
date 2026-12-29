# 日课 · 极简日常

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Live Demo](https://img.shields.io/badge/在线体验-GitHub%20Pages-0D9488.svg)](https://sunhan880831.github.io/daily-hub/)

一个**极简浅白、手机竖屏优先、0 元无服务器**的个人每日首页网页工具（PWA）。  
纯原生 HTML / CSS / JavaScript 实现，打开即用，支持**离线秒开**、**国内无 VPN 直连中文要闻**、**真人美式英语发音**与**个人私有 Gist 跨设备云同步**。

- **在线体验（点开即用，无需注册）**：https://sunhan880831.github.io/daily-hub/
- **隐私完全隔离**：公共仓库只存放网页代码与公开书库/词库；你的清单、记事、打卡与收藏书籍仅保存在你自己的浏览器本地或你自己的 GitHub 私有 Gist 中，任何人都看不到。

---

## 核心板块

顶部主区为 **清单**，下方整齐排布 **要闻 · 精读 · 单词 · 记事**：

1. **清单（今日 / 明天）**
   - 今天记在“明天”的事项，次日打开自动流转至“今日”（严格本地时区）；
   - 往日未完成事项可一键顺延或忽略；配柔和渐变进度条。
2. **要闻（AI & 金融 · 每日自动更新）**
   - **AI 必备 · 额度重置每日监测**：置顶固定监测 **Codex（OpenAI）**、**反重力（Antigravity）**、**Claude（Anthropic）** 三款软件近 3 日的额度/限额重置动态（有则置顶亮出最新消息与原文链接，无则明确标注「暂无重置」）；
   - 每天北京时间 **07:30 与 19:30** 由 GitHub Actions 自动更新（常规 4 条 AI 前沿 + 4 条金融财经来自国内无 VPN 直连简体中文权威源），默认零 API 费用；
   - 已接入：量子位、IT之家（AI 过滤）、爱范儿（AI 过滤）、钛媒体（AI 过滤）、华尔街见闻、中新网财经、界面新闻（全 HTTPS），重置监测额外结合 Bing News / Google News 中英文检索与 72 小时时效防误报规则。
3. **精读（每日名著 + 搜书引擎）**
   - 内置 **30 本精选经典**（10 本音乐与音乐家 + 经济金融、哲学心理、文学历史），每天推荐一本，2 分钟读完；
   - 输入即搜本地书库，回车并发检索全网（带 6 秒超时防卡死保护）并提供豆瓣读书 / 微信读书直达；支持一键收入个人书库，可选填入本机免费 `GEMINI_API_KEY` 提炼精读卡片。
4. **单词（每日 10 词 · 真人美式发音）**
   - 内置 **120 个不重复实用英文词汇**（12 组 × 每日 10 词，覆盖高频 / 金融 / AI / 音乐 4 类）；
   - 联网直播有道 HTTPS **真人美式英语音频**（离线自动降级本机语音），支持隐藏释义自测、双语例句展开与连签天数统计。
5. **重要记事**
   - 记录重要事项备忘与重要支出，支持置顶、4 类标签（关键备忘 / 重要安排 / 大额支出 / 乐器设备）、本月支出汇总与编辑。

---

## 两种使用方式

### 方式 1：直接使用在线版（零配置）
1. 手机或电脑浏览器直接打开：https://sunhan880831.github.io/daily-hub/
2. **添加到手机桌面变身 App**：
   - iPhone（Safari）：点底部分享按钮 → **「添加到主屏幕」**；
   - Android（Chrome / Edge / 自带浏览器）：先在微信外打开 → 菜单里点 **「添加到桌面」或「安装应用」**。
3. 手机打开过一次并下拉刷新后，内置 PWA Service Worker 会完成离线缓存，之后断网或弱网也能秒开。

### 方式 2：点右上角 `Fork` 拥有你自己的定制版
1. 点击本仓库右上角 **`Fork`**，复刻一份到你自己的 GitHub 账号；
2. 在你的仓库里进入 **`Settings` → `Pages`**，`Source` 选 **`Deploy from a branch`**、分支 **`main`**、目录 **`/ (root)`**，保存即可生成你的专属永久网址；
3. 进入 **`Actions`** 页面启用 **`每日自动更新要闻`** 工作流，之后每天早上 07:30 会自动更新你仓库里的中文要闻（也可按需修改 `data/books.json`、`data/vocab.json` 定制自己的书库和词库）。

---

## 开启换手机云同步（可选，完全免费）

1. 打开 [GitHub 新建令牌直达页](https://github.com/settings/tokens/new?description=daily-hub-sync&scopes=gist)（已默认只勾选最小权限 `gist`，建议有效期选 `No expiration`）；
2. 点击页面底部 **`Generate token`**，复制生成的 `ghp_...` 同步钥匙；
3. 打开「日课」右上角 **「本地」** 按钮 → 粘贴令牌（Gist ID 留空自动创建/匹配私有 `daily-hub-data.json`）→ 点 **「保存并立即同步」**；
4. 换新手机时，在旧设备点击 **「复制换机配置码」** 私密发给自己，在新设备点 **「导入配置码」** 粘贴即可接上全部数据。

> **安全提醒**：`ghp_...` 同步钥匙和 `DAILYHUB1:` 配置码仅限本人私密保存，切勿截图或分享给他人。也支持随时在设置弹窗中导出/导入本地 `.json` 备份。

---

## 可选进阶配置

- **AI 中文精炼要闻**：默认免密钥即可抓纯简体中文 RSS；如想让大模型进一步把每条浓缩成超短要点，可在仓库 `Settings → Secrets and variables → Actions` 中添加免费申请的 `GEMINI_API_KEY`。
- **本地离线开发预览**：直接双击 [index.html](./index.html) 即可在电脑浏览器中离线打开预览（所有数据文件均有 `.js` 离线包装，无 CORS 报错）。

---

## 文件结构

- `index.html`：主页面（支持双击离线打开）
- `css/style.css`：清透浅白柔彩样式系统
- `js/app.js`：清单流转、要闻、精读搜书、单词发音、重要记事核心逻辑
- `js/sync.js`：GitHub 私有 Gist 双向云同步与防覆盖合并逻辑
- `sw.js` / `manifest.json` / `icon.svg`：PWA 离线秒开缓存与主屏幕图标配置
- `data/books.json` / `data/books.js`：30 本精选名著书库
- `data/vocab.json` / `data/vocab.js`：120 个不重复实用英文单词库
- `data/news.json` / `data/news.js`：每日 AI 与金融要闻数据
- `scripts/update_daily_news.py`：国内直连中文要闻更新脚本（零第三方依赖）
- `.github/workflows/daily-news.yml`：GitHub Actions 每日 07:30 定时任务

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。如果这个小工具帮到了你，欢迎点右上角 **Star** 支持一下。
