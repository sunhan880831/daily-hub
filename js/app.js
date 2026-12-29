(function () {
  'use strict';

  var STORAGE_KEY = 'daily_hub_state_v1';
  var NEWS_CACHE_KEY = 'daily_hub_news_cache_v1';
  var WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  var SYNC_DEBOUNCE_MS = 1500;
  var MEMO_DEFAULT_TAG = '关键备忘';
  var EXPENSE_DEFAULT_TAG = '大额支出';
  var WORDS_PER_SET = 10;

  var ICONS = {
    check: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.2 6.5 11.5 12.8 4.8"></path></svg>',
    arrowRight: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10M9.2 4.2 13 8l-3.8 3.8"></path></svg>',
    arrowLeft: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3M6.8 4.2 3 8l3.8 3.8"></path></svg>',
    trash: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.4h10.4M6 4.4V3h4v1.4M4.8 4.4l.6 8.4h5.2l.6-8.4"></path></svg>',
    pin: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 3h5.6l-.8 4 2 2H4l2-2-.8-4Z"></path><path d="M8 9v4"></path></svg>',
    edit: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.8a1.5 1.5 0 0 1 2.1 2.1L6 12.2l-3 .8.8-3 7.4-7.2Z"></path></svg>',
    external: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 3H13v3.5M13 3 7.2 8.8"></path><path d="M12.2 9.5V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4.8a1 1 0 0 1 1-1h2.5"></path></svg>',
    speaker: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.4h2.6L8.8 3.8v8.4L5.6 9.6H3V6.4Z"></path><path d="M11.2 5.6a3.4 3.4 0 0 1 0 4.8"></path><path d="M13 3.9a5.8 5.8 0 0 1 0 8.2"></path></svg>'
  };

  /* 严格使用本地时区生成 YYYY-MM-DD，避免 UTC 跨天错位 */
  function getLocalDateStr(offsetDays) {
    var d = new Date();
    d.setHours(12, 0, 0, 0);
    if (offsetDays) {
      d.setDate(d.getDate() + offsetDays);
    }
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function getLocalMonthPrefix() {
    return getLocalDateStr(0).slice(0, 7);
  }

  function getLocalDayIndex() {
    var now = new Date();
    var utcMidnight = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.floor(utcMidnight / 86400000);
  }

  function formatDisplayDate(dateStr) {
    return String(dateStr || '').replace(/-/g, '.');
  }

  function formatShortDate(dateStr) {
    var parts = String(dateStr || '').split('-');
    if (parts.length !== 3) return dateStr || '';
    return Number(parts[1]) + '月' + Number(parts[2]) + '日';
  }

  function formatMoney(num) {
    var n = Number(num || 0);
    if (!isFinite(n)) return '¥0';
    var hasDecimal = Math.abs(n - Math.round(n)) > 0.001;
    return '¥' + n.toLocaleString('zh-CN', {
      minimumFractionDigits: hasDecimal ? 2 : 0,
      maximumFractionDigits: 2
    });
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeUrl(url) {
    var s = String(url || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    return '';
  }

  function stripHtmlTags(raw) {
    return String(raw || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function makeId(prefix) {
    return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function loadState() {
    var fallback = {
      version: 1,
      updatedAt: 0,
      tasks: [],
      ledger: [],
      customBooks: [],
      readBookIds: [],
      vocabCheckins: [],
      learnedWordIds: []
    };
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return {
        version: 1,
        updatedAt: Number(parsed.updatedAt || 0),
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
        customBooks: Array.isArray(parsed.customBooks) ? parsed.customBooks : [],
        readBookIds: Array.isArray(parsed.readBookIds) ? parsed.readBookIds : [],
        vocabCheckins: Array.isArray(parsed.vocabCheckins) ? parsed.vocabCheckins : [],
        learnedWordIds: Array.isArray(parsed.learnedWordIds) ? parsed.learnedWordIds : []
      };
    } catch (e) {
      return fallback;
    }
  }

  function saveState(skipSync) {
    state.updatedAt = Date.now();
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast('本地存储空间不足，请先导出备份');
    }
    if (!skipSync && window.DailySync && window.DailySync.isConfigured()) {
      scheduleSync();
    }
  }

  function loadInitialNews() {
    var bundled = window.__INITIAL_NEWS__ && typeof window.__INITIAL_NEWS__ === 'object'
      ? window.__INITIAL_NEWS__
      : { updatedAt: getLocalDateStr(0), items: [] };
    try {
      var raw = window.localStorage.getItem(NEWS_CACHE_KEY);
      if (!raw) return bundled;
      var cached = JSON.parse(raw);
      if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
        var cDate = String(cached.updatedAt || '');
        var bDate = String(bundled.updatedAt || '');
        /* 升级当天若本地旧缓存尚无 resetWatch 而内置数据已包含，则优先用内置数据 */
        if (bundled.resetWatch && !cached.resetWatch && cDate <= bDate) {
          return bundled;
        }
        if (cDate >= bDate) {
          return cached;
        }
      }
    } catch (e) {
      /* 忽略异常缓存 */
    }
    return bundled;
  }

  function saveNewsCache(data) {
    try {
      window.localStorage.setItem(NEWS_CACHE_KEY, JSON.stringify(data));
    } catch (e) {
      /* 忽略存储空间不足 */
    }
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var opts = options ? Object.assign({}, options) : {};
    if (typeof window.AbortController === 'function') {
      var ctrl = new window.AbortController();
      opts.signal = ctrl.signal;
      var timer = setTimeout(function () {
        ctrl.abort();
      }, timeoutMs);
      return window.fetch(url, opts).finally(function () {
        clearTimeout(timer);
      });
    }
    return window.fetch(url, opts);
  }

  /* 全局运行时状态 */
  var state = loadState();
  var builtInBooks = Array.isArray(window.__INITIAL_BOOKS__) ? window.__INITIAL_BOOKS__.slice() : [];
  var vocabList = Array.isArray(window.__INITIAL_VOCAB__) ? window.__INITIAL_VOCAB__.slice() : [];
  var newsData = loadInitialNews();

  var currentTodayStr = getLocalDateStr(0);
  var taskTab = 'today';
  var newsTab = 'all';
  var expandedNewsId = null;
  var expandedWatchId = null;
  var ledgerTab = 'all';
  var editingLedgerId = null;
  var formKind = 'memo';
  var formTag = MEMO_DEFAULT_TAG;
  var bookOffset = 0;
  var libraryCat = '全部';
  var vocabOffset = 0;
  var vocabMasked = false;
  var expandedWordId = null;
  var activeWebBook = null;
  var webSearchResults = [];
  var isSearchingWeb = false;
  var webSearchError = '';
  var hasSearchedWebFor = '';
  var isRefiningAI = false;
  var syncTimer = null;
  var toastTimer = null;
  var isSyncing = false;
  var lastSyncError = '';
  var lastAutoSyncAt = 0;
  var vocabAudio = null;
  var activeSpeakBtn = null;

  /* DOM 快捷引用 */
  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('is-hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add('is-hidden');
    }, 2400);
  }

  /* 合并书库：内置 30 本 + 个人收藏书籍 */
  function getAllBooks() {
    var custom = (state.customBooks || []).filter(function (b) {
      return b && !b.deleted && b.id && b.title;
    });
    return builtInBooks.concat(custom);
  }

  /* 顶部日期与导航 */
  function renderHeader() {
    var now = new Date();
    var dateStr = getLocalDateStr(0);
    var weekday = WEEKDAYS[now.getDay()];
    $('header-date').textContent = formatDisplayDate(dateStr) + ' · ' + weekday;
    renderSyncStatus();
  }

  function renderSyncStatus() {
    var dot = $('sync-dot');
    var label = $('sync-label');
    var detail = $('sync-status-detail');
    var disconnectBtn = $('btn-sync-disconnect');
    var cfg = window.DailySync ? window.DailySync.loadConfig() : { token: '', gistId: '', lastSyncAt: 0 };

    dot.className = 'sync-dot';

    if (isSyncing) {
      dot.classList.add('is-syncing');
      label.textContent = '同步中';
      detail.textContent = '正在与 GitHub 私有 Gist 双向合并...';
      return;
    }

    if (!cfg.token) {
      label.textContent = '本地';
      detail.textContent = '未连接云端，数据仅保存在当前浏览器';
      disconnectBtn.classList.add('is-hidden');
      return;
    }

    disconnectBtn.classList.remove('is-hidden');

    if (lastSyncError) {
      dot.classList.add('is-error');
      label.textContent = '未同步';
      detail.textContent = lastSyncError;
      return;
    }

    dot.classList.add('is-ok');
    if (cfg.lastSyncAt) {
      var d = new Date(cfg.lastSyncAt);
      var hh = String(d.getHours()).padStart(2, '0');
      var mm = String(d.getMinutes()).padStart(2, '0');
      label.textContent = '已同步';
      detail.textContent = '已连接私有 Gist · 最近同步 ' + hh + ':' + mm;
    } else {
      label.textContent = '已连接';
      detail.textContent = '已配置令牌，点击“立即同步”完成首次同步';
    }
  }

  function setupAnchorNav() {
    var btns = document.querySelectorAll('.anchor-btn');
    var sectionIds = ['sec-tasks', 'sec-news', 'sec-book', 'sec-vocab', 'sec-ledger'];

    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var targetId = btn.getAttribute('data-target');
        var sec = $(targetId);
        if (sec) {
          sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
          setActiveAnchor(targetId);
        }
      });
    });

    function setActiveAnchor(id) {
      btns.forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-target') === id);
      });
    }

    if ('IntersectionObserver' in window) {
      var observer = new IntersectionObserver(function (entries) {
        var best = null;
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            if (!best || entries[i].intersectionRatio > best.intersectionRatio) {
              best = entries[i];
            }
          }
        }
        if (best && best.target && best.target.id) {
          setActiveAnchor(best.target.id);
        }
      }, { rootMargin: '-110px 0px -55% 0px', threshold: [0.1, 0.35, 0.6] });

      sectionIds.forEach(function (id) {
        var el = $(id);
        if (el) observer.observe(el);
      });
    }
  }

  /* 模块 1：今日 / 明日清单 */
  function getActiveTaskDate() {
    return taskTab === 'today' ? getLocalDateStr(0) : getLocalDateStr(1);
  }

  function renderTasks() {
    var todayStr = getLocalDateStr(0);
    var targetDate = getActiveTaskDate();

    $('tasks-date-hint').textContent = formatShortDate(targetDate);
    $('task-input').placeholder = taskTab === 'today'
      ? '记一件今天要完成的事...'
      : '记一件明天要做的事，次日自动到今日...';

    document.querySelectorAll('[data-task-tab]').forEach(function (btn) {
      var active = btn.getAttribute('data-task-tab') === taskTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    var carryover = state.tasks.filter(function (t) {
      return !t.deleted && !t.done && t.date < todayStr;
    });
    var strip = $('carryover-strip');
    if (taskTab === 'today' && carryover.length > 0) {
      strip.classList.remove('is-hidden');
      $('carryover-text').textContent = '往日未完成 ' + carryover.length + ' 项';
    } else {
      strip.classList.add('is-hidden');
    }

    var list = state.tasks.filter(function (t) {
      return !t.deleted && t.date === targetDate;
    });
    list.sort(function (a, b) {
      if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
      return Number(a.createdAt || 0) - Number(b.createdAt || 0);
    });

    var doneCount = list.filter(function (t) { return t.done; }).length;
    var totalCount = list.length;
    var pct = totalCount === 0 ? 0 : Math.round((doneCount / totalCount) * 100);

    $('tasks-pct').textContent = pct + '%';
    $('tasks-progress-fill').style.width = pct + '%';
    $('tasks-progress-count').textContent = doneCount + ' / ' + totalCount;
    $('tasks-progress-wrap').classList.toggle('is-hidden', taskTab !== 'today');
    $('tasks-pct').classList.toggle('is-hidden', taskTab !== 'today');

    var clearBtn = $('btn-clear-done');
    clearBtn.classList.toggle('is-hidden', doneCount === 0);
    $('tasks-foot-note').textContent = taskTab === 'today'
      ? '今日记在“明天”，次日自动流转至此'
      : '此处记录将在明天早上自动进入“今日”';

    var ul = $('task-list');
    if (list.length === 0) {
      ul.innerHTML = '<li class="empty-state">' + (
        taskTab === 'today' ? '今天还没有待办，添一件重要小事吧' : '明天还没有安排，睡前写好更从容'
      ) + '</li>';
      return;
    }

    var moveIcon = taskTab === 'today' ? ICONS.arrowRight : ICONS.arrowLeft;
    var moveLabel = taskTab === 'today' ? '移到明天' : '移到今日';

    ul.innerHTML = list.map(function (t) {
      var doneClass = t.done ? ' is-done' : '';
      var chkClass = t.done ? ' is-checked' : '';
      return '<li class="task-item' + doneClass + '" data-task-id="' + escapeHtml(t.id) + '">' +
        '<button type="button" class="check-btn' + chkClass + '" data-action="toggle-task" aria-label="' + (t.done ? '取消完成' : '标记完成') + '">' +
          (t.done ? ICONS.check : '') +
        '</button>' +
        '<span class="task-text">' + escapeHtml(t.text) + '</span>' +
        '<div class="row-actions">' +
          '<button type="button" class="row-icon-btn" data-action="move-task" title="' + moveLabel + '" aria-label="' + moveLabel + '">' + moveIcon + '</button>' +
          '<button type="button" class="row-icon-btn" data-action="delete-task" title="删除" aria-label="删除">' + ICONS.trash + '</button>' +
        '</div>' +
      '</li>';
    }).join('');
  }

  function setupTasks() {
    document.querySelectorAll('[data-task-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        taskTab = btn.getAttribute('data-task-tab');
        renderTasks();
      });
    });

    $('task-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var input = $('task-input');
      var text = input.value.trim();
      if (!text) return;
      var now = Date.now();
      state.tasks.push({
        id: makeId('t'),
        text: text,
        date: getActiveTaskDate(),
        done: false,
        createdAt: now,
        updatedAt: now
      });
      input.value = '';
      saveState();
      renderTasks();
    });

    $('task-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var li = btn.closest('[data-task-id]');
      if (!li) return;
      var id = li.getAttribute('data-task-id');
      var task = state.tasks.find(function (t) { return t.id === id; });
      if (!task) return;

      var action = btn.getAttribute('data-action');
      if (action === 'toggle-task') {
        task.done = !task.done;
        task.updatedAt = Date.now();
        saveState();
        renderTasks();
      } else if (action === 'move-task') {
        task.date = taskTab === 'today' ? getLocalDateStr(1) : getLocalDateStr(0);
        task.updatedAt = Date.now();
        saveState();
        renderTasks();
        showToast(taskTab === 'today' ? '已移至明天' : '已移至今日');
      } else if (action === 'delete-task') {
        task.deleted = true;
        task.updatedAt = Date.now();
        saveState();
        renderTasks();
      }
    });

    $('btn-carryover-move').addEventListener('click', function () {
      var todayStr = getLocalDateStr(0);
      var now = Date.now();
      var count = 0;
      state.tasks.forEach(function (t) {
        if (!t.deleted && !t.done && t.date < todayStr) {
          t.date = todayStr;
          t.updatedAt = now;
          count++;
        }
      });
      if (count > 0) {
        saveState();
        renderTasks();
        showToast('已顺延 ' + count + ' 项至今日');
      }
    });

    $('btn-carryover-dismiss').addEventListener('click', function () {
      var todayStr = getLocalDateStr(0);
      var now = Date.now();
      state.tasks.forEach(function (t) {
        if (!t.deleted && !t.done && t.date < todayStr) {
          t.deleted = true;
          t.updatedAt = now;
        }
      });
      saveState();
      renderTasks();
      showToast('已忽略往日未完成项');
    });

    $('btn-clear-done').addEventListener('click', function () {
      var targetDate = getActiveTaskDate();
      var now = Date.now();
      var count = 0;
      state.tasks.forEach(function (t) {
        if (!t.deleted && t.date === targetDate && t.done) {
          t.deleted = true;
          t.updatedAt = now;
          count++;
        }
      });
      if (count > 0) {
        saveState();
        renderTasks();
        showToast('已清理 ' + count + ' 项已完成');
      }
    });
  }

  /* 模块 2：AI 与金融要闻 + AI 必备额度重置监测 */
  var RESET_WATCH_DEFAULTS = [
    { id: 'codex', name: 'Codex', alias: 'OpenAI' },
    { id: 'antigravity', name: '反重力', alias: 'Antigravity' },
    { id: 'claude', name: 'Claude', alias: 'Anthropic' }
  ];

  function renderResetWatch() {
    var box = $('news-reset-watch');
    if (!box) return;

    if (newsTab === 'finance') {
      box.classList.add('is-hidden');
      return;
    }
    box.classList.remove('is-hidden');

    var rw = newsData && newsData.resetWatch && typeof newsData.resetWatch === 'object'
      ? newsData.resetWatch
      : null;
    var windowDays = rw && Number(rw.windowDays) > 0 ? Number(rw.windowDays) : 3;
    var checkedAt = rw && rw.checkedAt ? String(rw.checkedAt).slice(5, 16).replace('-', '.') : '';
    var metaText = checkedAt ? ('检于 ' + checkedAt) : ('近' + windowDays + '日监测');

    var byId = {};
    if (rw && Array.isArray(rw.tools)) {
      rw.tools.forEach(function (t) {
        if (t && t.id) byId[String(t.id)] = t;
      });
    }

    var rowsHtml = RESET_WATCH_DEFAULTS.map(function (def) {
      var info = byId[def.id] || {};
      var hasReset = Boolean(info.hasReset);
      var status = hasReset ? (info.status === 'today' ? 'today' : 'recent') : 'none';
      var statusLabel = String(info.statusLabel || (hasReset ? (status === 'today' ? '有新重置' : '近' + windowDays + '日有重置') : '暂无重置'));
      var name = String(info.name || def.name);
      var alias = String(info.alias || def.alias);
      var headline = hasReset ? String(info.headline || '') : '';
      var source = String(info.source || '');
      var dateShort = info.date ? String(info.date).slice(5).replace('-', '.') : '';
      var subMeta = [source, dateShort].filter(Boolean).join(' · ');
      var summary = String(info.summary || ('近 ' + windowDays + ' 日未监测到官方额度重置新闻。'));
      var isExpanded = expandedWatchId === def.id;

      var linksHtml = '';
      if (isExpanded && hasReset) {
        var rawItems = Array.isArray(info.items) && info.items.length > 0
          ? info.items.slice(0, 2)
          : (info.url ? [{ source: source || '查看原文', url: info.url }] : []);
        var validLinks = rawItems.map(function (it, idx) {
          var safeHref = sanitizeUrl(it && it.url);
          if (!safeHref) return '';
          var labelText = (it && it.source) ? ('来源 ' + (idx + 1) + '：' + it.source) : ('查看原文 ' + (idx + 1));
          return '<a class="news-ext-link" href="' + escapeHtml(safeHref) + '" target="_blank" rel="noopener noreferrer">' +
            escapeHtml(labelText) + ' ' + ICONS.external + '</a>';
        }).filter(Boolean);
        if (validLinks.length > 0) {
          linksHtml = '<div class="reset-watch-links">' + validLinks.join('') + '</div>';
        }
      }

      var detailSummary = isExpanded
        ? (hasReset
          ? summary
          : (summary + (checkedAt ? ('（最近检查：' + checkedAt + '）') : '')))
        : '';

      return '<li class="reset-watch-item">' +
        '<button type="button" class="reset-watch-btn" data-watch-id="' + escapeHtml(def.id) + '" aria-expanded="' + (isExpanded ? 'true' : 'false') + '">' +
          '<div class="reset-watch-row">' +
            '<div class="reset-watch-name-wrap">' +
              '<span class="reset-watch-name">' + escapeHtml(name) + '</span>' +
              '<span class="reset-watch-alias">' + escapeHtml(alias) + '</span>' +
            '</div>' +
            '<span class="reset-status-pill is-' + status + '">' + escapeHtml(statusLabel) + '</span>' +
          '</div>' +
          (hasReset && headline
            ? '<p class="reset-watch-headline">' + escapeHtml(headline) + '</p>' +
              (subMeta ? '<p class="reset-watch-submeta num">' + escapeHtml(subMeta) + '</p>' : '')
            : '') +
        '</button>' +
        (isExpanded
          ? '<div class="reset-watch-detail">' +
              '<p class="reset-watch-summary">' + escapeHtml(detailSummary) + '</p>' +
              linksHtml +
            '</div>'
          : '') +
      '</li>';
    }).join('');

    box.innerHTML =
      '<div class="reset-watch-head">' +
        '<div class="reset-watch-title-group">' +
          '<span class="reset-watch-badge">必备</span>' +
          '<span class="reset-watch-title">额度重置每日监测</span>' +
        '</div>' +
        '<span class="reset-watch-meta num">' + escapeHtml(metaText) + '</span>' +
      '</div>' +
      '<ul class="reset-watch-list">' + rowsHtml + '</ul>';
  }

  function renderNews() {
    document.querySelectorAll('[data-news-tab]').forEach(function (btn) {
      var active = btn.getAttribute('data-news-tab') === newsTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    var updatedText = newsData.updatedAt ? formatDisplayDate(newsData.updatedAt) : '未知';
    $('news-updated').textContent = '更新于 ' + updatedText;

    renderResetWatch();

    var allItems = Array.isArray(newsData.items) ? newsData.items : [];
    var items = newsTab === 'all' ? allItems : allItems.filter(function (item) {
      return item.category === newsTab;
    });

    var ul = $('news-list');
    if (items.length === 0) {
      ul.innerHTML = '<li class="empty-state">暂无对应分类要闻</li>';
      return;
    }

    ul.innerHTML = items.map(function (item) {
      var isFin = item.category === 'finance';
      var catLabel = isFin ? '金融' : 'AI';
      var safeUrl = sanitizeUrl(item.url);
      var expanded = expandedNewsId === item.id;
      var shortDate = item.date ? String(item.date).slice(5).replace('-', '.') : '';

      return '<li class="news-item">' +
        '<button type="button" class="news-toggle-btn" data-news-id="' + escapeHtml(item.id) + '">' +
          '<div class="news-meta-row">' +
            '<div class="news-tag-group">' +
              '<span class="news-cat-pill' + (isFin ? ' is-finance' : '') + '">' + catLabel + '</span>' +
              '<span class="news-source">' + escapeHtml(item.source || '') + '</span>' +
            '</div>' +
            '<span class="news-date num">' + escapeHtml(shortDate) + '</span>' +
          '</div>' +
          '<h3 class="news-title">' + escapeHtml(item.title || '') + '</h3>' +
          '<p class="news-summary">' + escapeHtml(item.summary || '') + '</p>' +
        '</button>' +
        (expanded && safeUrl
          ? '<div class="news-expand-row"><a class="news-ext-link" href="' + escapeHtml(safeUrl) + '" target="_blank" rel="noopener noreferrer">查看原文 ' + ICONS.external + '</a></div>'
          : '') +
      '</li>';
    }).join('');
  }

  function refreshNewsFromServer(silent) {
    if (window.location.protocol === 'file:') {
      if (!silent) showToast('本地预览已加载内置要闻，上线后可拉取每日更新');
      return;
    }
    var label = $('news-refresh-label');
    if (!silent && label) label.textContent = '刷新中';
    fetchWithTimeout('./data/news.json?t=' + Date.now(), { cache: 'no-store' }, 6000)
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (data && Array.isArray(data.items) && data.items.length > 0) {
          newsData = data;
          saveNewsCache(data);
          renderNews();
          if (!silent) showToast('要闻已刷新');
        } else if (!silent) {
          showToast('暂未获取到新内容');
        }
      })
      .catch(function () {
        if (!silent) showToast('刷新失败，已保留当前要闻');
      })
      .finally(function () {
        if (!silent && label) label.textContent = '刷新';
      });
  }

  function setupNews() {
    document.querySelectorAll('[data-news-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        newsTab = btn.getAttribute('data-news-tab');
        renderNews();
      });
    });

    $('news-list').addEventListener('click', function (e) {
      var btn = e.target.closest('.news-toggle-btn');
      if (!btn) return;
      var id = btn.getAttribute('data-news-id');
      expandedNewsId = expandedNewsId === id ? null : id;
      renderNews();
    });

    var resetWatchBox = $('news-reset-watch');
    if (resetWatchBox) {
      resetWatchBox.addEventListener('click', function (e) {
        if (e.target.closest('a')) return;
        var btn = e.target.closest('.reset-watch-btn');
        if (!btn) return;
        var id = btn.getAttribute('data-watch-id');
        expandedWatchId = expandedWatchId === id ? null : id;
        renderResetWatch();
      });
    }

    $('btn-refresh-news').addEventListener('click', function () {
      refreshNewsFromServer(false);
    });
  }

  /* 模块 3：每日名著精读 + 搜书引擎 */
  function getTodayBookIndex() {
    var all = getAllBooks();
    if (all.length === 0) return 0;
    return ((getLocalDayIndex() % all.length) + all.length) % all.length;
  }

  function getCurrentBookIndex() {
    var all = getAllBooks();
    if (all.length === 0) return 0;
    var base = getTodayBookIndex();
    return (((base + bookOffset) % all.length) + all.length) % all.length;
  }

  function getCategoryChipClass(category) {
    if (category === '音乐') return ' is-music';
    if (category === '经济') return ' is-econ';
    if (category === '哲学') return ' is-phil';
    if (category === '文学历史') return ' is-lit';
    if (category === '个人收藏' || category === '全网检索') return ' is-custom';
    return '';
  }

  function isBookSavedInCustom(bookObj) {
    if (!bookObj) return false;
    return (state.customBooks || []).some(function (b) {
      return !b.deleted && (b.id === bookObj.id || (b.title === bookObj.title && b.author === bookObj.author));
    });
  }

  function formatBookTitle(title) {
    var t = String(title || '').trim();
    if (!t) return '未命名书目';
    if (t.indexOf('《') === 0 && t.indexOf('》') === t.length - 1) return t;
    return '《' + t + '》';
  }

  function renderBook() {
    var all = getAllBooks();
    if (all.length === 0 && !activeWebBook) {
      $('book-title').textContent = '暂无书目';
      return;
    }

    var readCount = state.readBookIds.filter(function (id) {
      return all.some(function (b) { return b.id === id; });
    }).length;
    $('book-read-count').textContent = '已读 ' + readCount + '/' + all.length;

    var book;
    var badge = $('book-day-badge');
    var libActions = $('book-actions-library');
    var webActions = $('book-actions-web');

    if (activeWebBook) {
      book = activeWebBook;
      badge.textContent = book.aiRefined ? 'AI 精读' : '全网检索';
      badge.className = 'soft-pill is-web';
      libActions.classList.add('is-hidden');
      webActions.classList.remove('is-hidden');

      var saved = isBookSavedInCustom(book);
      var saveBtn = $('btn-web-save-book');
      saveBtn.textContent = saved ? '已收入书库' : '收入我的书库';
      saveBtn.classList.toggle('is-read', saved);

      var refineBtn = $('btn-web-ai-refine');
      refineBtn.textContent = isRefiningAI ? '提炼中...' : 'AI 提炼精读';
      refineBtn.disabled = isRefiningAI;
    } else {
      var idx = getCurrentBookIndex();
      book = all[idx];
      badge.textContent = bookOffset === 0 ? '今日推荐' : '第 ' + String(idx + 1).padStart(2, '0') + ' 本';
      badge.className = 'soft-pill';
      libActions.classList.remove('is-hidden');
      webActions.classList.add('is-hidden');
      $('btn-book-today').classList.toggle('is-hidden', bookOffset === 0);

      var isRead = state.readBookIds.indexOf(book.id) !== -1;
      var readBtn = $('btn-book-read');
      readBtn.textContent = isRead ? '已读 · 取消标记' : '标记已读';
      readBtn.classList.toggle('is-read', isRead);
    }

    $('book-title').textContent = formatBookTitle(book.title);
    var chip = $('book-category');
    chip.textContent = book.category || '个人收藏';
    chip.className = 'cat-chip' + getCategoryChipClass(book.category || '个人收藏');

    var metaParts = [];
    if (book.author) metaParts.push(book.author);
    if (book.sourceLabel) metaParts.push(book.sourceLabel);
    metaParts.push('约 ' + (book.readMinutes || 2) + ' 分钟精读');
    $('book-meta').textContent = metaParts.join(' · ');

    $('book-essence').textContent = book.essence || '暂无简介内容。';

    var points = Array.isArray(book.points) ? book.points : [];
    $('book-points').innerHTML = points.map(function (pt, i) {
      return '<li class="point-item">' +
        '<span class="point-index">0' + (i + 1) + '</span>' +
        '<span>' + escapeHtml(pt) + '</span>' +
      '</li>';
    }).join('');

    $('book-quote').textContent = book.quote ? ('“' + book.quote + '”') : '';
    $('book-quote').classList.toggle('is-hidden', !book.quote);
    $('book-prompt').textContent = book.prompt ? ('今日一思：' + book.prompt) : '';
    $('book-prompt').classList.toggle('is-hidden', !book.prompt);

    var safeSourceUrl = sanitizeUrl(book.sourceUrl);
    var sourceRow = $('book-source-row');
    if (safeSourceUrl) {
      sourceRow.classList.remove('is-hidden');
      $('book-source-link').href = safeSourceUrl;
    } else {
      sourceRow.classList.add('is-hidden');
    }
  }

  function renderLibrarySheet() {
    var all = getAllBooks();
    var readCount = state.readBookIds.filter(function (id) {
      return all.some(function (b) { return b.id === id; });
    }).length;
    $('library-sheet-sub').textContent = '共 ' + all.length + ' 本 · 已读 ' + readCount + ' 本';

    document.querySelectorAll('[data-lib-cat]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-lib-cat') === libraryCat);
    });

    var filtered = all.map(function (book, index) {
      return { book: book, index: index };
    }).filter(function (entry) {
      if (libraryCat === '全部') return true;
      if (libraryCat === '个人收藏') return Boolean(entry.book.isCustom);
      return entry.book.category === libraryCat;
    });

    var ul = $('library-list');
    if (filtered.length === 0) {
      ul.innerHTML = '<li class="empty-state">' +
        (libraryCat === '个人收藏' ? '还没有收藏的书，在精读卡片上方搜一本书即可收入' : '该分类暂无书目') +
      '</li>';
      return;
    }

    ul.innerHTML = filtered.map(function (entry) {
      var b = entry.book;
      var isRead = state.readBookIds.indexOf(b.id) !== -1;
      var catLabel = b.category || (b.isCustom ? '个人收藏' : '');
      return '<li class="library-item">' +
        '<button type="button" class="library-row-btn" data-pick-book-idx="' + entry.index + '">' +
          '<div class="library-row-left">' +
            '<span class="library-idx num">' + String(entry.index + 1).padStart(2, '0') + '</span>' +
            '<div class="library-text-wrap">' +
              '<div class="library-book-title">' + escapeHtml(formatBookTitle(b.title)) + '</div>' +
              '<div class="library-book-author">' + escapeHtml(b.author || '佚名') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="library-row-right">' +
            '<span class="cat-chip' + getCategoryChipClass(catLabel) + '">' + escapeHtml(catLabel) + '</span>' +
            (isRead ? '<span class="read-mark">已读</span>' : '') +
          '</div>' +
        '</button>' +
        (b.isCustom
          ? '<button type="button" class="row-icon-btn" data-del-custom-book="' + escapeHtml(b.id) + '" title="移出收藏" aria-label="移出收藏">' + ICONS.trash + '</button>'
          : '') +
      '</li>';
    }).join('');
  }

  /* 搜书引擎：本地秒搜 + 中文维基百科 & Apple Books 并发检索 */
  function searchLocalBooks(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    return getAllBooks().map(function (book, index) {
      return { book: book, index: index };
    }).filter(function (entry) {
      var b = entry.book;
      var hay = [b.title, b.author, b.category, b.essence].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    }).slice(0, 6);
  }

  function splitSummaryIntoBookCard(title, rawSummary, meta) {
    var clean = stripHtmlTags(rawSummary).replace(/（[^）]*编辑[^）]*）/g, '').trim();
    var sentences = clean
      .split(/(?<=[。！？；\n])/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length >= 6; });

    var essence = sentences.length > 0
      ? sentences[0].slice(0, 120)
      : (clean ? clean.slice(0, 120) : '已检索到该书条目，可点击“AI 提炼精读”生成更浓缩的读书卡片。');

    var points = [];
    for (var i = 1; i < sentences.length && points.length < 3; i++) {
      points.push(sentences[i].slice(0, 96));
    }
    if (points.length === 0) {
      points.push('点击上方“AI 提炼精读”（需本机填入免费 Gemini 密钥）可自动整理 3 条核心洞见。');
      points.push('也可以点击“查看简介原文”或直接去豆瓣读书 / 微信读书深入了解目录与评价。');
    }

    var quote = meta.sourceLabel
      ? ('整理自 ' + meta.sourceLabel + ' 公开条目，建议结合原书深度阅读。')
      : '建议结合原书与自身思考做精简笔记。';

    return {
      id: meta.id || ('web_' + Math.random().toString(36).slice(2, 10)),
      title: String(title || '').replace(/\s*\([^)]*\)\s*$/, '').trim() || title,
      author: meta.author || '待补充作者',
      category: '个人收藏',
      readMinutes: 2,
      essence: essence,
      points: points,
      quote: quote,
      prompt: '如果你只想从这本书里带走一个观点或问题，最吸引你的是哪一点？',
      sourceLabel: meta.sourceLabel || '全网检索',
      sourceUrl: sanitizeUrl(meta.sourceUrl),
      rawSummary: clean.slice(0, 800),
      isCustom: true,
      aiRefined: false
    };
  }

  function isLikelyNonBookWikiTitle(title, query) {
    var badWords = ['角色列表', '电视剧', '电视连续剧', '电影', '電影', '原声带', '原聲帶', '动画', '動畫', '游戏', '遊戲', '专辑', '專輯'];
    var q = String(query || '');
    for (var i = 0; i < badWords.length; i++) {
      if (title.indexOf(badWords[i]) !== -1 && q.indexOf(badWords[i]) === -1) {
        return true;
      }
    }
    return false;
  }

  function fetchWikiBooks(query) {
    var url = 'https://zh.wikipedia.org/w/api.php?action=query&generator=search'
      + '&gsrsearch=' + encodeURIComponent(query)
      + '&gsrlimit=6&prop=extracts|info&exintro=1&explaintext=1&exchars=520'
      + '&inprop=url&variant=zh-cn&utf8=1&format=json&origin=*';

    return fetchWithTimeout(url, {}, 6000).then(function (res) {
      if (!res.ok) throw new Error('Wiki HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      var pagesMap = data && data.query && data.query.pages ? data.query.pages : null;
      if (!pagesMap) return [];
      var pages = Object.keys(pagesMap).map(function (k) { return pagesMap[k]; });
      pages.sort(function (a, b) { return Number(a.index || 99) - Number(b.index || 99); });

      var out = [];
      for (var i = 0; i < pages.length; i++) {
        var p = pages[i];
        var rawTitle = String(p.title || '').trim();
        var extract = String(p.extract || '').trim();
        if (!rawTitle || !extract) continue;
        if (isLikelyNonBookWikiTitle(rawTitle, query)) continue;

        var authorMatch = extract.match(/(?:作者|著者|编著|著)[：:为是]?\s*([^\s，。；、（(]{2,14})/);
        var guessedAuthor = authorMatch ? authorMatch[1] : '维基百科条目';

        out.push(splitSummaryIntoBookCard(rawTitle, extract, {
          id: 'wiki_' + String(p.pageid || rawTitle),
          author: guessedAuthor,
          sourceLabel: '中文维基百科',
          sourceUrl: p.fullurl || ('https://zh.wikipedia.org/wiki/' + encodeURIComponent(rawTitle))
        }));
      }
      return out.slice(0, 4);
    });
  }

  function fetchAppleBooks(query) {
    var url = 'https://itunes.apple.com/search?term=' + encodeURIComponent(query)
      + '&media=ebook&country=tw&limit=5';

    return fetchWithTimeout(url, {}, 6000).then(function (res) {
      if (!res.ok) throw new Error('Apple HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      var list = data && Array.isArray(data.results) ? data.results : [];
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        var title = String(item.trackName || item.trackCensoredName || '').trim();
        if (!title) continue;
        var author = String(item.artistName || 'Apple Books').trim();
        var desc = stripHtmlTags(item.description || '');
        if (!desc) continue;

        out.push(splitSummaryIntoBookCard(title, desc, {
          id: 'abooks_' + String(item.trackId || title),
          author: author,
          sourceLabel: 'Apple Books',
          sourceUrl: item.trackViewUrl || ''
        }));
      }
      return out.slice(0, 4);
    });
  }

  function updateExternalSearchLinks(query) {
    var q = String(query || '').trim();
    var douban = $('link-douban-search');
    var weread = $('link-weread-search');
    douban.href = q
      ? ('https://search.douban.com/book/subject_search?search_text=' + encodeURIComponent(q))
      : 'https://search.douban.com/book/subject_search';
    weread.href = q
      ? ('https://weread.qq.com/web/search/books?keyword=' + encodeURIComponent(q))
      : 'https://weread.qq.com/web/search/books';
  }

  function renderSearchPanel() {
    var q = $('book-search-input').value.trim();
    var panel = $('book-search-panel');
    var clearBtn = $('btn-clear-book-search');

    clearBtn.classList.toggle('is-hidden', q.length === 0);
    updateExternalSearchLinks(q);

    if (!q) {
      panel.classList.add('is-hidden');
      return;
    }

    panel.classList.remove('is-hidden');

    var localHits = searchLocalBooks(q);
    var localGroup = $('search-local-group');
    if (localHits.length > 0) {
      localGroup.classList.remove('is-hidden');
      $('search-local-count').textContent = String(localHits.length);
      $('search-local-list').innerHTML = localHits.map(function (entry) {
        var b = entry.book;
        return '<li>' +
          '<button type="button" class="search-result-btn" data-local-pick-idx="' + entry.index + '">' +
            '<div class="search-res-main">' +
              '<div class="search-res-title">' + escapeHtml(formatBookTitle(b.title)) + '</div>' +
              '<div class="search-res-sub">' + escapeHtml(b.author || '佚名') + '</div>' +
            '</div>' +
            '<span class="cat-chip' + getCategoryChipClass(b.category) + '">' + escapeHtml(b.category || '书库') + '</span>' +
          '</button>' +
        '</li>';
      }).join('');
    } else {
      localGroup.classList.add('is-hidden');
    }

    var webGroup = $('search-web-group');
    var statusLine = $('search-status-line');

    if (isSearchingWeb) {
      webGroup.classList.add('is-hidden');
      statusLine.classList.remove('is-hidden');
      statusLine.textContent = '正在全网检索「' + q + '」...';
      return;
    }

    if (hasSearchedWebFor === q && webSearchResults.length > 0) {
      webGroup.classList.remove('is-hidden');
      $('search-web-count').textContent = String(webSearchResults.length);
      $('search-web-list').innerHTML = webSearchResults.map(function (b, idx) {
        return '<li>' +
          '<button type="button" class="search-result-btn" data-web-pick-idx="' + idx + '">' +
            '<div class="search-res-main">' +
              '<div class="search-res-title">' + escapeHtml(formatBookTitle(b.title)) + '</div>' +
              '<div class="search-res-sub">' + escapeHtml(b.author) + ' · ' + escapeHtml(b.sourceLabel) + '</div>' +
            '</div>' +
            '<span class="cat-chip is-custom">阅读</span>' +
          '</button>' +
        '</li>';
      }).join('');
      statusLine.classList.add('is-hidden');
    } else if (hasSearchedWebFor === q) {
      webGroup.classList.add('is-hidden');
      statusLine.classList.remove('is-hidden');
      statusLine.textContent = webSearchError || '未在全网检索到相关条目，可点下方直达豆瓣或微信读书';
    } else {
      webGroup.classList.add('is-hidden');
      statusLine.classList.remove('is-hidden');
      statusLine.textContent = localHits.length > 0
        ? '按回车或点放大镜，继续全网搜索更多书籍'
        : '本地暂无匹配，按回车或点放大镜全网找书';
    }
  }

  function runWebBookSearch(query) {
    var q = String(query || '').trim();
    if (!q) return;

    isSearchingWeb = true;
    webSearchError = '';
    webSearchResults = [];
    hasSearchedWebFor = q;
    renderSearchPanel();

    var tasks = [fetchWikiBooks(q), fetchAppleBooks(q)];
    Promise.allSettled(tasks).then(function (results) {
      var combined = [];
      var seen = Object.create(null);
      var anyFulfilled = false;

      results.forEach(function (res) {
        if (res.status === 'fulfilled' && Array.isArray(res.value)) {
          anyFulfilled = true;
          res.value.forEach(function (book) {
            var key = String(book.title || '').toLowerCase().replace(/\s+/g, '');
            if (!key || seen[key]) return;
            seen[key] = true;
            combined.push(book);
          });
        }
      });

      webSearchResults = combined.slice(0, 6);
      if (!anyFulfilled) {
        webSearchError = '当前网络暂时无法访问全网接口，可直接点下方去豆瓣 / 微信读书搜索';
      } else if (webSearchResults.length === 0) {
        webSearchError = '未找到匹配的公开书目，可尝试换个书名或点下方外链查看';
      }
    }).finally(function () {
      isSearchingWeb = false;
      renderSearchPanel();
    });
  }

  function saveActiveWebBook() {
    if (!activeWebBook) return;
    if (isBookSavedInCustom(activeWebBook)) {
      showToast('这本书已经在你的书库里啦');
      return;
    }
    var now = Date.now();
    var record = {
      id: activeWebBook.id || makeId('bk'),
      title: activeWebBook.title,
      author: activeWebBook.author || '佚名',
      category: '个人收藏',
      readMinutes: activeWebBook.readMinutes || 2,
      essence: activeWebBook.essence || '',
      points: Array.isArray(activeWebBook.points) ? activeWebBook.points.slice(0, 3) : [],
      quote: activeWebBook.quote || '',
      prompt: activeWebBook.prompt || '',
      sourceLabel: activeWebBook.sourceLabel || '',
      sourceUrl: sanitizeUrl(activeWebBook.sourceUrl),
      rawSummary: activeWebBook.rawSummary || '',
      isCustom: true,
      aiRefined: Boolean(activeWebBook.aiRefined),
      createdAt: now,
      updatedAt: now
    };
    state.customBooks = Array.isArray(state.customBooks) ? state.customBooks : [];
    state.customBooks.push(record);
    saveState();
    renderBook();
    showToast('已收入我的书库');
  }

  function refineActiveBookWithAI() {
    if (!activeWebBook || isRefiningAI) return;
    var apiKey = window.DailySync ? window.DailySync.loadGeminiKey() : '';
    if (!apiKey) {
      openSyncDrawer();
      showToast('请先在设置底部填入免费的 Gemini 密钥');
      return;
    }

    isRefiningAI = true;
    renderBook();

    var prompt = '请把书籍《' + activeWebBook.title + '》（作者：' + (activeWebBook.author || '未知') + '）整理为一张极简 2 分钟精读卡。'
      + '参考公开简介：' + (activeWebBook.rawSummary || activeWebBook.essence || '')
      + '\n严格只返回纯 JSON 对象，字段如下：'
      + '{"author":"中文作者名","essence":"一句话精髓（35字以内）","points":["要点1（35字以内）","要点2（35字以内）","要点3（35字以内）"],"quote":"一句代表性金句或核心观点","prompt":"一句适合今天的反思提问"}';

    var endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(apiKey);
    window.fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
      })
    }).then(function (res) {
      if (!res.ok) throw new Error('API 返回错误（' + res.status + '）');
      return res.json();
    }).then(function (data) {
      var text = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts
        ? data.candidates[0].content.parts[0].text
        : '';
      text = String(text || '').replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
      var parsed = JSON.parse(text);
      if (parsed && parsed.essence && Array.isArray(parsed.points)) {
        activeWebBook.author = parsed.author || activeWebBook.author;
        activeWebBook.essence = String(parsed.essence).trim();
        activeWebBook.points = parsed.points.slice(0, 3).map(function (s) { return String(s).trim(); });
        activeWebBook.quote = String(parsed.quote || activeWebBook.quote || '').trim();
        activeWebBook.prompt = String(parsed.prompt || activeWebBook.prompt || '').trim();
        activeWebBook.aiRefined = true;

        var savedItem = (state.customBooks || []).find(function (b) { return !b.deleted && b.id === activeWebBook.id; });
        if (savedItem) {
          savedItem.author = activeWebBook.author;
          savedItem.essence = activeWebBook.essence;
          savedItem.points = activeWebBook.points.slice();
          savedItem.quote = activeWebBook.quote;
          savedItem.prompt = activeWebBook.prompt;
          savedItem.aiRefined = true;
          savedItem.updatedAt = Date.now();
          saveState();
        }
        showToast('AI 精读卡片已生成');
      } else {
        throw new Error('返回内容格式异常');
      }
    }).catch(function (err) {
      showToast('AI 提炼失败：' + (err && err.message ? err.message : '请检查密钥或网络'));
    }).finally(function () {
      isRefiningAI = false;
      renderBook();
    });
  }

  function setupBook() {
    $('btn-book-prev').addEventListener('click', function () {
      activeWebBook = null;
      bookOffset -= 1;
      renderBook();
    });

    $('btn-book-next').addEventListener('click', function () {
      activeWebBook = null;
      bookOffset += 1;
      renderBook();
    });

    $('btn-book-today').addEventListener('click', function () {
      activeWebBook = null;
      bookOffset = 0;
      renderBook();
    });

    $('btn-book-read').addEventListener('click', function () {
      var all = getAllBooks();
      if (all.length === 0) return;
      var book = all[getCurrentBookIndex()];
      var pos = state.readBookIds.indexOf(book.id);
      if (pos === -1) {
        state.readBookIds.push(book.id);
        showToast('已记为已读');
      } else {
        state.readBookIds.splice(pos, 1);
      }
      saveState();
      renderBook();
    });

    $('btn-web-back-today').addEventListener('click', function () {
      activeWebBook = null;
      bookOffset = 0;
      renderBook();
    });

    $('btn-web-save-book').addEventListener('click', saveActiveWebBook);
    $('btn-web-ai-refine').addEventListener('click', refineActiveBookWithAI);

    /* 搜书输入与提交 */
    $('book-search-input').addEventListener('input', function () {
      var q = $('book-search-input').value.trim();
      if (q !== hasSearchedWebFor) {
        webSearchResults = [];
        webSearchError = '';
      }
      renderSearchPanel();
    });

    $('book-search-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var q = $('book-search-input').value.trim();
      if (!q) {
        showToast('请先输入书名或作者');
        return;
      }
      runWebBookSearch(q);
    });

    $('btn-clear-book-search').addEventListener('click', function () {
      $('book-search-input').value = '';
      webSearchResults = [];
      hasSearchedWebFor = '';
      webSearchError = '';
      renderSearchPanel();
      $('book-search-input').focus();
    });

    $('book-search-panel').addEventListener('click', function (e) {
      var localBtn = e.target.closest('[data-local-pick-idx]');
      if (localBtn) {
        var idx = Number(localBtn.getAttribute('data-local-pick-idx'));
        activeWebBook = null;
        bookOffset = idx - getTodayBookIndex();
        $('book-search-panel').classList.add('is-hidden');
        renderBook();
        return;
      }
      var webBtn = e.target.closest('[data-web-pick-idx]');
      if (webBtn) {
        var wIdx = Number(webBtn.getAttribute('data-web-pick-idx'));
        var picked = webSearchResults[wIdx];
        if (picked) {
          activeWebBook = Object.assign({}, picked);
          $('book-search-panel').classList.add('is-hidden');
          renderBook();
        }
      }
    });

    $('btn-open-library').addEventListener('click', function () {
      renderLibrarySheet();
      openSheet('library-backdrop');
    });

    $('library-filters').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-lib-cat]');
      if (!btn) return;
      libraryCat = btn.getAttribute('data-lib-cat');
      renderLibrarySheet();
    });

    $('library-list').addEventListener('click', function (e) {
      var delBtn = e.target.closest('[data-del-custom-book]');
      if (delBtn) {
        var bid = delBtn.getAttribute('data-del-custom-book');
        var found = (state.customBooks || []).find(function (b) { return b.id === bid; });
        if (found) {
          found.deleted = true;
          found.updatedAt = Date.now();
          saveState();
          renderLibrarySheet();
          renderBook();
          showToast('已移出个人收藏');
        }
        return;
      }

      var btn = e.target.closest('[data-pick-book-idx]');
      if (!btn) return;
      var targetIdx = Number(btn.getAttribute('data-pick-book-idx'));
      activeWebBook = null;
      bookOffset = targetIdx - getTodayBookIndex();
      closeSheet('library-backdrop');
      renderBook();
    });
  }

  /* 模块：每日 10 词打卡 */
  function getTotalVocabSets() {
    if (vocabList.length === 0) return 0;
    return Math.ceil(vocabList.length / WORDS_PER_SET);
  }

  function getTodayVocabSetIndex() {
    var totalSets = getTotalVocabSets();
    if (totalSets === 0) return 0;
    return ((getLocalDayIndex() % totalSets) + totalSets) % totalSets;
  }

  function getCurrentVocabSetIndex() {
    var totalSets = getTotalVocabSets();
    if (totalSets === 0) return 0;
    var base = getTodayVocabSetIndex();
    return (((base + vocabOffset) % totalSets) + totalSets) % totalSets;
  }

  function getCurrentVocabWords() {
    var setIdx = getCurrentVocabSetIndex();
    var start = setIdx * WORDS_PER_SET;
    return vocabList.slice(start, start + WORDS_PER_SET);
  }

  function getTodayCheckinRecord(createIfMissing) {
    var todayStr = getLocalDateStr(0);
    state.vocabCheckins = Array.isArray(state.vocabCheckins) ? state.vocabCheckins : [];
    var rec = state.vocabCheckins.find(function (c) {
      return c && c.id === todayStr;
    });
    if (!rec && createIfMissing) {
      rec = {
        id: todayStr,
        setIndex: getTodayVocabSetIndex(),
        wordIds: [],
        completed: false,
        updatedAt: Date.now()
      };
      state.vocabCheckins.push(rec);
    }
    return rec || null;
  }

  function isWordCheckedInView(wordId) {
    if (vocabOffset === 0) {
      var rec = getTodayCheckinRecord(false);
      return Boolean(rec && Array.isArray(rec.wordIds) && rec.wordIds.indexOf(wordId) !== -1);
    }
    return Array.isArray(state.learnedWordIds) && state.learnedWordIds.indexOf(wordId) !== -1;
  }

  function computeVocabStreak() {
    var doneDates = Object.create(null);
    (state.vocabCheckins || []).forEach(function (c) {
      if (c && !c.deleted && c.completed && c.id) {
        doneDates[String(c.id)] = true;
      }
    });
    var offset = doneDates[getLocalDateStr(0)] ? 0 : -1;
    var streak = 0;
    while (streak < 3650) {
      if (doneDates[getLocalDateStr(offset)]) {
        streak += 1;
        offset -= 1;
      } else {
        break;
      }
    }
    return streak;
  }

  function getVocabTagClass(tag) {
    if (tag === 'AI') return ' is-ai';
    if (tag === '金融') return ' is-fin';
    if (tag === '音乐') return ' is-music';
    return ' is-core';
  }

  function clearActiveSpeakState() {
    if (activeSpeakBtn) {
      activeSpeakBtn.classList.remove('is-speaking');
      activeSpeakBtn = null;
    }
  }

  function setActiveSpeakBtn(btnEl) {
    clearActiveSpeakState();
    if (btnEl) {
      activeSpeakBtn = btnEl;
      activeSpeakBtn.classList.add('is-speaking');
    }
  }

  function pickEnglishVoice() {
    if (!('speechSynthesis' in window) || typeof window.speechSynthesis.getVoices !== 'function') {
      return null;
    }
    var voices = window.speechSynthesis.getVoices() || [];
    var usVoice = voices.find(function (v) { return /^en[-_]US/i.test(String(v.lang || '')); });
    if (usVoice) return usVoice;
    return voices.find(function (v) { return /^en\b/i.test(String(v.lang || '')); }) || null;
  }

  function speakWithSystemTTS(cleanWord, btnEl) {
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      clearActiveSpeakState();
      showToast('当前离线或设备不支持发音');
      return;
    }
    function doSpeak() {
      try {
        var utter = new window.SpeechSynthesisUtterance(cleanWord);
        utter.lang = 'en-US';
        utter.rate = 0.9;
        var matchedVoice = pickEnglishVoice();
        if (matchedVoice) utter.voice = matchedVoice;
        utter.onend = clearActiveSpeakState;
        utter.onerror = clearActiveSpeakState;
        setActiveSpeakBtn(btnEl);
        window.speechSynthesis.speak(utter);
      } catch (e) {
        clearActiveSpeakState();
        showToast('发音播放失败，请稍后重试');
      }
    }
    try {
      /* 仅在正在播报或排队时取消，并延迟 40ms 再朗读，避免 WebKit/Chrome 误吞下一句 */
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
        setTimeout(doSpeak, 40);
      } else {
        doSpeak();
      }
    } catch (e) {
      doSpeak();
    }
  }

  function speakEnglishWord(word, btnEl) {
    var cleanWord = String(word || '').trim();
    if (!cleanWord) return;

    if (typeof window.Audio !== 'function') {
      speakWithSystemTTS(cleanWord, btnEl);
      return;
    }

    var fallbackTriggered = false;
    function fallback() {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      speakWithSystemTTS(cleanWord, btnEl);
    }

    try {
      if (!vocabAudio) {
        vocabAudio = new window.Audio();
        vocabAudio.preload = 'none';
      } else {
        vocabAudio.pause();
      }

      setActiveSpeakBtn(btnEl);
      vocabAudio.onended = clearActiveSpeakState;
      vocabAudio.onerror = fallback;
      /* 在点击事件内同步设置并 play()，确保符合 Safari 与安卓浏览器用户手势播放策略 */
      vocabAudio.src = 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(cleanWord) + '&type=2';
      var playPromise = vocabAudio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(fallback);
      }
    } catch (e) {
      fallback();
    }
  }

  function renderVocab() {
    var totalSets = getTotalVocabSets();
    if (totalSets === 0) {
      $('vocab-list').innerHTML = '<li class="empty-state">暂无词库内容</li>';
      return;
    }

    var setIdx = getCurrentVocabSetIndex();
    var words = getCurrentVocabWords();
    var checkedCount = words.filter(function (w) { return isWordCheckedInView(w.id); }).length;
    var totalCount = words.length;
    var pct = totalCount === 0 ? 0 : Math.round((checkedCount / totalCount) * 100);
    var isAllDone = totalCount > 0 && checkedCount === totalCount;

    $('vocab-set-badge').textContent = vocabOffset === 0 ? '今日 10 词' : '第 ' + (setIdx + 1) + ' 组';
    var badge = $('vocab-progress-badge');
    badge.textContent = isAllDone ? '已完成 ' + checkedCount + '/' + totalCount : checkedCount + '/' + totalCount;
    badge.classList.toggle('is-done', isAllDone);

    $('vocab-progress-fill').style.width = pct + '%';
    $('vocab-progress-pct').textContent = pct + '%';

    var learnedTotal = (state.learnedWordIds || []).filter(function (id) {
      return vocabList.some(function (w) { return w.id === id; });
    }).length;
    var streak = computeVocabStreak();
    $('vocab-stats-meta').textContent = '已掌握 ' + learnedTotal + '/' + vocabList.length + ' · 连签 ' + streak + ' 天';

    $('btn-vocab-toggle-mask').textContent = vocabMasked ? '显示释义' : '隐藏释义';
    $('btn-vocab-today').classList.toggle('is-hidden', vocabOffset === 0);
    $('btn-vocab-reset').classList.toggle('is-hidden', checkedCount === 0);

    var ul = $('vocab-list');
    ul.innerHTML = words.map(function (w) {
      var checked = isWordCheckedInView(w.id);
      var expanded = expandedWordId === w.id;
      var hideMeaning = vocabMasked && !expanded;

      return '<li class="vocab-item' + (checked ? ' is-checked' : '') + '" data-word-id="' + escapeHtml(w.id) + '">' +
        '<div class="vocab-row">' +
          '<button type="button" class="check-btn vocab-check-btn' + (checked ? ' is-checked' : '') + '" data-vocab-action="toggle" aria-label="' + (checked ? '取消打卡' : '打卡掌握') + '">' +
            (checked ? ICONS.check : '') +
          '</button>' +
          '<button type="button" class="vocab-main-btn" data-vocab-action="expand">' +
            '<div class="vocab-word-line">' +
              '<span class="vocab-word">' + escapeHtml(w.word) + '</span>' +
              '<span class="vocab-phonetic num">' + escapeHtml(w.phonetic || '') + '</span>' +
              '<span class="vocab-tag-chip' + getVocabTagClass(w.tag) + '">' + escapeHtml(w.tag || '高频') + '</span>' +
            '</div>' +
            '<div class="vocab-meaning' + (hideMeaning ? ' is-masked' : '') + '">' +
              (hideMeaning ? '点击查看释义与例句' : escapeHtml((w.pos ? w.pos + ' ' : '') + (w.meaning || ''))) +
            '</div>' +
          '</button>' +
          '<button type="button" class="vocab-speak-btn" data-vocab-action="speak" title="朗读发音" aria-label="朗读 ' + escapeHtml(w.word) + '">' + ICONS.speaker + '</button>' +
        '</div>' +
        (expanded && (w.example || w.exampleZh)
          ? '<div class="vocab-example-box">' +
              (w.example ? '<p class="vocab-example-en">' + escapeHtml(w.example) + '</p>' : '') +
              (w.exampleZh ? '<p class="vocab-example-zh">' + escapeHtml(w.exampleZh) + '</p>' : '') +
            '</div>'
          : '') +
      '</li>';
    }).join('');
  }

  function setupVocab() {
    $('btn-vocab-toggle-mask').addEventListener('click', function () {
      vocabMasked = !vocabMasked;
      if (vocabMasked) expandedWordId = null;
      renderVocab();
    });

    $('btn-vocab-prev').addEventListener('click', function () {
      vocabOffset -= 1;
      expandedWordId = null;
      renderVocab();
    });

    $('btn-vocab-next').addEventListener('click', function () {
      vocabOffset += 1;
      expandedWordId = null;
      renderVocab();
    });

    $('btn-vocab-today').addEventListener('click', function () {
      vocabOffset = 0;
      expandedWordId = null;
      renderVocab();
    });

    $('btn-vocab-reset').addEventListener('click', function () {
      var words = getCurrentVocabWords();
      var wordIdSet = Object.create(null);
      words.forEach(function (w) { wordIdSet[w.id] = true; });
      var now = Date.now();

      if (vocabOffset === 0) {
        var rec = getTodayCheckinRecord(false);
        if (rec) {
          rec.wordIds = [];
          rec.completed = false;
          rec.updatedAt = now;
        }
      }
      state.learnedWordIds = (state.learnedWordIds || []).filter(function (id) {
        return !wordIdSet[id];
      });
      saveState();
      renderVocab();
      showToast('已重置本组打卡');
    });

    $('vocab-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-vocab-action]');
      if (!btn) return;
      var li = btn.closest('[data-word-id]');
      if (!li) return;
      var wordId = li.getAttribute('data-word-id');
      var wordObj = vocabList.find(function (w) { return w.id === wordId; });
      if (!wordObj) return;

      var action = btn.getAttribute('data-vocab-action');
      if (action === 'speak') {
        speakEnglishWord(wordObj.word, btn);
      } else if (action === 'expand') {
        expandedWordId = expandedWordId === wordId ? null : wordId;
        renderVocab();
      } else if (action === 'toggle') {
        state.learnedWordIds = Array.isArray(state.learnedWordIds) ? state.learnedWordIds : [];
        var wasLearned = state.learnedWordIds.indexOf(wordId) !== -1;

        if (vocabOffset === 0) {
          var rec = getTodayCheckinRecord(true);
          var prevCompleted = Boolean(rec.completed);
          rec.wordIds = Array.isArray(rec.wordIds) ? rec.wordIds : [];
          var idx = rec.wordIds.indexOf(wordId);
          if (idx === -1) {
            rec.wordIds.push(wordId);
            if (!wasLearned) state.learnedWordIds.push(wordId);
          } else {
            rec.wordIds.splice(idx, 1);
            var lPos = state.learnedWordIds.indexOf(wordId);
            if (lPos !== -1) state.learnedWordIds.splice(lPos, 1);
          }
          var todayWords = getCurrentVocabWords();
          rec.completed = todayWords.length > 0 && todayWords.every(function (w) {
            return rec.wordIds.indexOf(w.id) !== -1;
          });
          rec.updatedAt = Date.now();
          saveState();
          renderVocab();
          if (rec.completed && !prevCompleted) {
            showToast('今日 10 词打卡完成，连签 ' + computeVocabStreak() + ' 天');
          }
        } else {
          if (wasLearned) {
            state.learnedWordIds = state.learnedWordIds.filter(function (id) { return id !== wordId; });
          } else {
            state.learnedWordIds.push(wordId);
          }
          saveState();
          renderVocab();
        }
      }
    });
  }

  /* 模块 4：重要记事 */
  function syncFormKindUI() {
    document.querySelectorAll('[data-kind-btn]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-kind-btn') === formKind);
    });
    var amtWrap = $('ledger-amount-wrap');
    var metaGrid = $('ledger-meta-grid');
    var isMemo = formKind === 'memo';

    amtWrap.classList.toggle('is-hidden', isMemo);
    metaGrid.className = isMemo ? 'form-grid-1' : 'form-grid-2';

    if (isMemo && formTag === '大额支出') {
      formTag = MEMO_DEFAULT_TAG;
      syncFormTagUI();
    } else if (!isMemo && (formTag === '关键备忘' || formTag === '重要安排')) {
      formTag = EXPENSE_DEFAULT_TAG;
      syncFormTagUI();
    }
  }

  function syncFormTagUI() {
    document.querySelectorAll('[data-tag]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-tag') === formTag);
    });
  }

  function openLedgerForm(entry) {
    var form = $('ledger-form');
    form.classList.remove('is-hidden');
    if (entry) {
      editingLedgerId = entry.id;
      formKind = entry.kind === 'expense' ? 'expense' : 'memo';
      formTag = entry.tag || (formKind === 'memo' ? MEMO_DEFAULT_TAG : EXPENSE_DEFAULT_TAG);
      $('ledger-title-input').value = entry.title || '';
      $('ledger-amount-input').value = entry.amount != null ? String(entry.amount) : '';
      $('ledger-date-input').value = entry.date || getLocalDateStr(0);
      $('ledger-note-input').value = entry.note || '';
      $('ledger-pin-input').checked = Boolean(entry.pinned);
      $('btn-save-ledger').textContent = '更新';
    } else {
      editingLedgerId = null;
      formKind = ledgerTab === 'expense' ? 'expense' : 'memo';
      formTag = formKind === 'memo' ? MEMO_DEFAULT_TAG : EXPENSE_DEFAULT_TAG;
      $('ledger-title-input').value = '';
      $('ledger-amount-input').value = '';
      $('ledger-date-input').value = getLocalDateStr(0);
      $('ledger-note-input').value = '';
      $('ledger-pin-input').checked = false;
      $('btn-save-ledger').textContent = '保存';
    }
    syncFormKindUI();
    syncFormTagUI();
    $('ledger-title-input').focus();
  }

  function closeLedgerForm() {
    editingLedgerId = null;
    $('ledger-form').classList.add('is-hidden');
  }

  function renderLedger() {
    document.querySelectorAll('[data-ledger-tab]').forEach(function (btn) {
      var active = btn.getAttribute('data-ledger-tab') === ledgerTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    var monthPrefix = getLocalMonthPrefix();
    var monthTotal = 0;
    var activeCount = 0;

    state.ledger.forEach(function (item) {
      if (item.deleted) return;
      activeCount += 1;
      if (item.kind !== 'expense') return;
      var amt = Number(item.amount || 0);
      if (!isFinite(amt)) return;
      if (String(item.date || '').slice(0, 7) === monthPrefix) {
        monthTotal += amt;
      }
    });

    var totalLabel = $('ledger-total-label');
    var totalNum = $('ledger-total');
    if (monthTotal > 0) {
      totalLabel.textContent = '本月支出';
      totalNum.textContent = formatMoney(monthTotal);
      totalNum.classList.remove('is-hidden');
    } else {
      totalLabel.textContent = '记录重要事项与支出';
      totalNum.classList.add('is-hidden');
    }

    $('ledger-count-meta').textContent = '共 ' + activeCount + ' 条';

    var filtered = state.ledger.filter(function (item) {
      if (item.deleted) return false;
      if (ledgerTab === 'all') return true;
      return item.kind === ledgerTab;
    });

    filtered.sort(function (a, b) {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      var dCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dCmp !== 0) return dCmp;
      return Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
    });

    var ul = $('ledger-list');
    if (filtered.length === 0) {
      ul.innerHTML = '<li class="empty-state">还没有记录，点右上角“+ 记一条”留存重要事项或支出</li>';
      return;
    }

    ul.innerHTML = filtered.map(function (item) {
      var isMemo = item.kind === 'memo';
      var rightValue = isMemo
        ? '<span class="ledger-amount is-memo">事项</span>'
        : '<span class="ledger-amount num">' + formatMoney(item.amount) + '</span>';

      return '<li class="ledger-item" data-ledger-id="' + escapeHtml(item.id) + '">' +
        '<div class="ledger-main">' +
          '<div class="ledger-title-line">' +
            (item.pinned ? '<span class="pin-badge">置顶</span>' : '') +
            '<span class="ledger-item-title">' + escapeHtml(item.title) + '</span>' +
          '</div>' +
          '<div class="ledger-meta-line">' +
            '<span class="num">' + escapeHtml(formatDisplayDate(item.date)) + '</span>' +
            '<span>·</span>' +
            '<span>' + escapeHtml(item.tag || (isMemo ? MEMO_DEFAULT_TAG : EXPENSE_DEFAULT_TAG)) + '</span>' +
          '</div>' +
          (item.note ? '<p class="ledger-note">' + escapeHtml(item.note) + '</p>' : '') +
        '</div>' +
        '<div class="ledger-right">' +
          rightValue +
          '<div class="row-actions">' +
            '<button type="button" class="row-icon-btn' + (item.pinned ? ' is-pinned' : '') + '" data-ledger-action="pin" title="' + (item.pinned ? '取消置顶' : '置顶') + '" aria-label="置顶">' + ICONS.pin + '</button>' +
            '<button type="button" class="row-icon-btn" data-ledger-action="edit" title="编辑" aria-label="编辑">' + ICONS.edit + '</button>' +
            '<button type="button" class="row-icon-btn" data-ledger-action="delete" title="删除" aria-label="删除">' + ICONS.trash + '</button>' +
          '</div>' +
        '</div>' +
      '</li>';
    }).join('');
  }

  function setupLedger() {
    document.querySelectorAll('[data-ledger-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        ledgerTab = btn.getAttribute('data-ledger-tab');
        renderLedger();
      });
    });

    $('btn-toggle-ledger-form').addEventListener('click', function () {
      var form = $('ledger-form');
      if (form.classList.contains('is-hidden') || editingLedgerId) {
        openLedgerForm(null);
      } else {
        closeLedgerForm();
      }
    });

    $('btn-cancel-ledger').addEventListener('click', closeLedgerForm);

    document.querySelectorAll('[data-kind-btn]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        formKind = btn.getAttribute('data-kind-btn');
        syncFormKindUI();
      });
    });

    $('ledger-tag-pills').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-tag]');
      if (!btn) return;
      formTag = btn.getAttribute('data-tag');
      syncFormTagUI();
    });

    $('ledger-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var title = $('ledger-title-input').value.trim();
      if (!title) {
        showToast('请填写事项标题');
        return;
      }

      var amountVal = null;
      if (formKind === 'expense') {
        var rawAmt = $('ledger-amount-input').value.trim();
        var parsedAmt = parseFloat(rawAmt);
        if (!rawAmt || !isFinite(parsedAmt) || parsedAmt < 0) {
          showToast('请填写有效金额');
          return;
        }
        amountVal = Math.round(parsedAmt * 100) / 100;
      }

      var dateVal = $('ledger-date-input').value || getLocalDateStr(0);
      var noteVal = $('ledger-note-input').value.trim();
      var pinnedVal = $('ledger-pin-input').checked;
      var now = Date.now();

      if (editingLedgerId) {
        var existing = state.ledger.find(function (x) { return x.id === editingLedgerId; });
        if (existing) {
          existing.kind = formKind;
          existing.title = title;
          existing.amount = amountVal;
          existing.date = dateVal;
          existing.tag = formTag;
          existing.note = noteVal;
          existing.pinned = pinnedVal;
          existing.updatedAt = now;
        }
        showToast('已更新记事');
      } else {
        state.ledger.push({
          id: makeId('l'),
          kind: formKind,
          title: title,
          amount: amountVal,
          date: dateVal,
          tag: formTag,
          note: noteVal,
          pinned: pinnedVal,
          createdAt: now,
          updatedAt: now
        });
        showToast('已保存记事');
      }

      saveState();
      closeLedgerForm();
      renderLedger();
    });

    $('ledger-list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-ledger-action]');
      if (!btn) return;
      var li = btn.closest('[data-ledger-id]');
      if (!li) return;
      var id = li.getAttribute('data-ledger-id');
      var entry = state.ledger.find(function (x) { return x.id === id; });
      if (!entry) return;

      var action = btn.getAttribute('data-ledger-action');
      if (action === 'pin') {
        entry.pinned = !entry.pinned;
        entry.updatedAt = Date.now();
        saveState();
        renderLedger();
      } else if (action === 'edit') {
        openLedgerForm(entry);
      } else if (action === 'delete') {
        entry.deleted = true;
        entry.updatedAt = Date.now();
        saveState();
        renderLedger();
        showToast('已删除记事');
      }
    });
  }

  /* 抽屉通用逻辑 */
  function openSheet(id) {
    var el = $(id);
    if (!el) return;
    el.classList.remove('is-hidden');
    el.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function clearExportCodeBox() {
    var box = $('export-code-box');
    var out = $('export-code-output');
    if (out) out.value = '';
    if (box) box.classList.add('is-hidden');
  }

  function closeSheet(id) {
    var el = $(id);
    if (!el) return;
    el.classList.add('is-hidden');
    el.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (id === 'sync-backdrop') {
      clearExportCodeBox();
    }
  }

  function setupSheets() {
    document.querySelectorAll('[data-close-sheet]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeSheet(btn.getAttribute('data-close-sheet'));
      });
    });

    document.querySelectorAll('.sheet-backdrop').forEach(function (backdrop) {
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) {
          closeSheet(backdrop.id);
        }
      });
    });
  }

  /* 云同步、备份与本机 Gemini 密钥设置 */
  function scheduleSync() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      runSync(true);
    }, SYNC_DEBOUNCE_MS);
  }

  function runSync(silent, overrideCfg) {
    if (!window.DailySync) return Promise.resolve();
    if (isSyncing) return Promise.resolve();

    var targetCfg = overrideCfg || window.DailySync.loadConfig();
    if (!targetCfg.token) {
      if (!silent) showToast('请先填入 GitHub 个人令牌');
      return Promise.resolve();
    }

    isSyncing = true;
    lastSyncError = '';
    renderSyncStatus();

    return window.DailySync.syncNow(state, overrideCfg)
      .then(function (res) {
        lastAutoSyncAt = Date.now();
        if (res.action !== 'noop') {
          state = res.state;
          saveState(true);
          renderTasks();
          renderBook();
          renderVocab();
          renderLedger();
        }
        $('sync-gist-input').value = res.config.gistId || '';
        if (!silent) {
          if (res.action === 'created') {
            showToast('已新建私有云库并完成同步');
          } else if (res.action === 'noop') {
            showToast('云端已是最新，数据一致');
          } else if (res.action === 'pulled') {
            showToast('已从云端拉取最新数据');
          } else {
            showToast('已与云端同步最新数据');
          }
        }
      })
      .catch(function (err) {
        lastSyncError = err && err.message ? err.message : '同步失败，请稍后重试';
        if (!silent) showToast(lastSyncError);
      })
      .finally(function () {
        isSyncing = false;
        renderSyncStatus();
      });
  }

  function syncGeminiKeyUI() {
    var key = window.DailySync ? window.DailySync.loadGeminiKey() : '';
    $('gemini-key-input').value = key;
    $('btn-clear-gemini-key').classList.toggle('is-hidden', !key);
  }

  function openSyncDrawer() {
    var cfg = window.DailySync.loadConfig();
    $('sync-token-input').value = cfg.token || '';
    $('sync-gist-input').value = cfg.gistId || '';
    syncGeminiKeyUI();
    renderSyncStatus();
    openSheet('sync-backdrop');
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  }

  function setupSyncDrawer() {
    $('btn-open-sync').addEventListener('click', openSyncDrawer);
    $('btn-footer-sync').addEventListener('click', openSyncDrawer);

    $('btn-sync-save').addEventListener('click', function () {
      var token = $('sync-token-input').value.trim();
      var gistId = $('sync-gist-input').value.trim();
      if (!token) {
        showToast('请先填写 GitHub 个人令牌');
        return;
      }
      runSync(false, { token: token, gistId: gistId });
    });

    $('btn-sync-now').addEventListener('click', function () {
      runSync(false);
    });

    $('btn-sync-disconnect').addEventListener('click', function () {
      window.DailySync.clearConfig();
      $('sync-token-input').value = '';
      $('sync-gist-input').value = '';
      lastSyncError = '';
      renderSyncStatus();
      showToast('已断开云端连接（本地数据保留）');
    });

    $('btn-copy-code').addEventListener('click', function () {
      try {
        var code = window.DailySync.encodePairingCode();
        var box = $('export-code-box');
        var out = $('export-code-output');
        out.value = code;
        box.classList.remove('is-hidden');
        copyText(code).then(function () {
          showToast('已复制换机配置码（仅限本人使用）');
        }).catch(function () {
          out.focus();
          out.select();
          showToast('请长按下方框内配置码手动复制');
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btn-select-export-code').addEventListener('click', function () {
      var out = $('export-code-output');
      out.focus();
      out.select();
      if (out.setSelectionRange) {
        out.setSelectionRange(0, out.value.length);
      }
      showToast('已全选配置码');
    });

    $('btn-hide-export-code').addEventListener('click', clearExportCodeBox);

    $('btn-toggle-import-code').addEventListener('click', function () {
      $('import-code-box').classList.toggle('is-hidden');
    });

    $('btn-apply-import-code').addEventListener('click', function () {
      var raw = $('import-code-input').value.trim();
      try {
        var decoded = window.DailySync.decodePairingCode(raw);
        $('sync-token-input').value = decoded.token;
        $('sync-gist-input').value = decoded.gistId;
        $('import-code-box').classList.add('is-hidden');
        $('import-code-input').value = '';
        runSync(false, decoded);
      } catch (err) {
        showToast(err.message || '配置码解析失败');
      }
    });

    $('btn-export-backup').addEventListener('click', function () {
      var payload = JSON.stringify(state, null, 2);
      var blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = '日课备份-' + getLocalDateStr(0) + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('已导出本地备份文件');
    });

    $('btn-import-backup').addEventListener('click', function () {
      $('backup-file-input').click();
    });

    $('backup-file-input').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var parsed = JSON.parse(String(reader.result || ''));
          state = window.DailySync.mergeState(state, parsed);
          saveState();
          renderTasks();
          renderBook();
          renderVocab();
          renderLedger();
          showToast('备份已合并恢复');
        } catch (err) {
          showToast('备份文件格式无效');
        } finally {
          e.target.value = '';
        }
      };
      reader.readAsText(file, 'utf-8');
    });

    $('btn-save-gemini-key').addEventListener('click', function () {
      var val = $('gemini-key-input').value.trim();
      window.DailySync.saveGeminiKey(val);
      syncGeminiKeyUI();
      showToast(val ? '已保存 AI 精读密钥（仅存本机）' : '已清空密钥');
    });

    $('btn-clear-gemini-key').addEventListener('click', function () {
      window.DailySync.clearGeminiKey();
      syncGeminiKeyUI();
      showToast('已清除本机 AI 精读密钥');
    });
  }

  /* 跨天检测（手机隔夜切回页面自动流转明日清单与推荐书籍） */
  function checkDateRollover() {
    var nowToday = getLocalDateStr(0);
    if (nowToday !== currentTodayStr) {
      currentTodayStr = nowToday;
      activeWebBook = null;
      bookOffset = 0;
      vocabOffset = 0;
      expandedWordId = null;
      renderHeader();
      renderTasks();
      renderBook();
      renderVocab();
      renderLedger();
      refreshNewsFromServer(true);
    }
  }

  function registerServiceWorker() {
    if (!window.navigator || !window.navigator.serviceWorker) return;
    var loc = window.location || {};
    var isSecure = loc.protocol === 'https:' || loc.hostname === 'localhost' || loc.hostname === '127.0.0.1';
    if (!isSecure) return;
    window.navigator.serviceWorker.register('./sw.js').catch(function () {
      /* 注册失败不影响正常使用 */
    });
  }

  function init() {
    renderHeader();
    renderTasks();
    renderNews();
    renderBook();
    renderVocab();
    renderLedger();

    setupAnchorNav();
    setupTasks();
    setupNews();
    setupBook();
    setupVocab();
    setupLedger();
    setupSheets();
    setupSyncDrawer();
    registerServiceWorker();
    refreshNewsFromServer(true);

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        checkDateRollover();
        if (window.DailySync && window.DailySync.isConfigured()) {
          runSync(true);
        }
      }
    });

    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', function () {
        checkDateRollover();
        if (window.DailySync && window.DailySync.isConfigured() && Date.now() - lastAutoSyncAt >= 15000) {
          runSync(true);
        }
      });
    }

    setInterval(checkDateRollover, 60000);
    setInterval(function () {
      if (!document.hidden && window.DailySync && window.DailySync.isConfigured()) {
        runSync(true);
      }
    }, 90000);

    if (window.DailySync && window.DailySync.isConfigured()) {
      runSync(true);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
