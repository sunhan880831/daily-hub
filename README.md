# 日课 · 极简日常

一个专为自己打造的**清透浅白、手机竖屏优先、0 元上线**个人每日首页：顶部主区为 **清单**，下方严格 4 项模块为 **要闻 · 精读 · 单词 · 记事**：

1. **清单（今日 / 明天）**：今天记在“明天”的事项，次日打开自动流转至“今日”；往日未完成事项可一键顺延至今日或忽略；带柔和渐变的进度条。
2. **要闻（AI & 金融）**：首页精炼展示 AI 前沿与金融要闻，支持筛选与点击查看原文；配合 GitHub Actions 每天早上自动更新。
3. **精读（每日名著 + 搜书引擎）**：内置 30 本精选经典（含 10 本音乐与音乐家类，以及经济金融、哲学心理、文学历史），每天推荐一本，2 分钟读完；同时内置搜书引擎（输入即搜本地，回车全网检索中文维基百科与 Apple Books，支持直达豆瓣 / 微信读书、一键收入个人书库并可选 AI 提炼精读）。
4. **单词（每日 10 词打卡）**：内置 120 个不重复高频实用词汇（12 组 × 每日 10 词，覆盖高频 / AI / 金融 / 音乐 4 类），支持打钩签到、连续打卡天数统计、隐藏释义自测、双语例句展开与浏览器原生发音朗读。
5. **重要记事**：记录重要事项备忘与重要支出，支持置顶、4 类标签筛选（关键备忘 / 重要安排 / 大额支出 / 乐器设备）、本月支出统计与编辑。

---

## 一、马上在电脑预览试用（无需任何配置）

直接双击文件夹里的 **`index.html`**，用浏览器打开即可试用。

> 小提示：在浏览器中按 `F12`（Mac 为 `Option + Command + I`）切换到手机竖屏预览，能直接看到最真实的手机手感。

---

## 二、0 元放到网上 & 添加到手机桌面（约 3 分钟）

1. 打开 [GitHub](https://github.com) 登录你的账号，点右上角 **`+` → `New repository`** 新建仓库：
   - 仓库名随便起，例如 `daily-hub`
   - 选择 **Public**（免费 GitHub Pages 要求公开仓库，**放心，你的个人待办、收藏书籍和重要记事不会放进这个仓库**，而是存进单独的私有 Gist 或本地浏览器！）
   - 创建后，把本文件夹里的所有文件上传进去（推荐用 GitHub Desktop 或网页端的 `Add file → Upload files`；注意隐藏目录 `.github/workflows/daily-news.yml` 如用网页上传，可点 `Add file → Create new file` 手动粘贴）。
2. 进入仓库的 **`Settings`（设置）→ 左侧 `Pages`**：
   - `Source` 选择 **`Deploy from a branch`**
   - 分支选 **`main`**、目录选 **`/ (root)`**，点 **`Save`**。
3. 等待 1 分钟，页面上方会出现专属网址，例如：
   `https://你的用户名.github.io/daily-hub/`
4. 手机浏览器打开这个网址：
   - **iPhone（Safari）**：点底部分享按钮 → **「添加到主屏幕」**
   - **Android（Chrome / Edge）**：点右上角菜单 → **「安装应用」或「添加到主屏幕」**

---

## 三、开启换手机云同步（GitHub 私有 Gist，完全免费）

1. 登录 GitHub → 点右上角头像 → **`Settings`（设置）→ 左侧最底部 `Developer settings` → `Personal access tokens` → `Tokens (classic)` → `Generate new token (classic)`**。
2. 填写一个备注（例如 `daily-hub`），**只勾选 `gist` 这一个权限**，过期时间可按需选择，生成后复制以 `ghp_` 开头的令牌。
3. 打开「日课」右上角的 **「本地」** 按钮：
   - 把令牌粘贴到 **GitHub 个人令牌** 输入框；
   - **私有 Gist ID 留空**即可，点 **「保存并立即同步」**，程序会自动创建一个仅你自己可见的私有 Gist（文件名 `daily-hub-data.json`）。
4. **换新手机时**：点击旧手机上的 **「复制换机配置码」**，通过私密方式发给自己，在新手机「同步与备份」里点 **「导入配置码」** 粘贴即可一键接上所有数据。

> 安全提醒：换机配置码包含你的个人密钥，请仅发给自己，切勿发到群聊或公开平台。也可以随时点击 **「导出备份 (.json)」** 留存本地副本。

---

## 四、开启每日自动抓新闻（电脑关机也会天天更新）

上传好 `.github/workflows/daily-news.yml` 后，GitHub 会在**每天北京时间 07:30** 自动抓取最新 AI 与金融要闻并推送到网页（也可以在仓库的 **`Actions`** 页面随时点 **`Run workflow`** 手动触发一次）。

- **默认免配置模式**：不填任何 API Key 也能自动更新（展示清洗后的公开 RSS 资讯）。
- **推荐中文精炼模式（可选免费）**：
  1. 在 Google AI Studio 免费申请一个 `GEMINI_API_KEY`；
  2. 打开 GitHub 仓库的 **`Settings` → `Secrets and variables` → `Actions` → `New repository secret`**；
  3. Name 填 `GEMINI_API_KEY`，Secret 粘贴密钥保存。之后每天早上都会自动提炼成精炼的中文标题与 1～2 句摘要。

---

## 五、文件结构说明

- `index.html`：主页面（支持双击离线打开）
- `css/style.css`：极简浅白样式系统
- `js/app.js`：清单流转、要闻、精读与搜书引擎、重要记事等核心逻辑
- `js/sync.js`：GitHub 私有 Gist 云同步与合并逻辑
- `data/books.json` / `data/books.js`：30 本精选名著书库
- `data/vocab.json` / `data/vocab.js`：120 个高频英文单词库（每日 10 词）
- `data/news.json` / `data/news.js`：首页 AI 与金融要闻数据
- `scripts/update_daily_news.py`：每日自动更新要闻脚本（零第三方依赖）
- `.github/workflows/daily-news.yml`：GitHub Actions 定时任务
- `manifest.json` / `icon.svg`：手机主屏幕图标与全屏配置
