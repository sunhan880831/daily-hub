(function (global) {
  'use strict';

  var CONFIG_KEY = 'daily_hub_sync_config_v1';
  var GEMINI_KEY_STORAGE = 'daily_hub_gemini_key_v1';
  var GIST_FILENAME = 'daily-hub-data.json';
  var API_BASE = 'https://api.github.com';
  var CODE_PREFIX = 'DAILYHUB1:';
  var TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  function loadConfig() {
    try {
      var raw = global.localStorage.getItem(CONFIG_KEY);
      if (!raw) return { token: '', gistId: '', lastSyncAt: 0 };
      var parsed = JSON.parse(raw);
      return {
        token: typeof parsed.token === 'string' ? parsed.token.trim() : '',
        gistId: typeof parsed.gistId === 'string' ? parsed.gistId.trim() : '',
        lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : 0
      };
    } catch (e) {
      return { token: '', gistId: '', lastSyncAt: 0 };
    }
  }

  function saveConfig(cfg) {
    var next = {
      token: typeof cfg.token === 'string' ? cfg.token.trim() : '',
      gistId: typeof cfg.gistId === 'string' ? cfg.gistId.trim() : '',
      lastSyncAt: typeof cfg.lastSyncAt === 'number' ? cfg.lastSyncAt : 0
    };
    global.localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
    return next;
  }

  function clearConfig() {
    global.localStorage.removeItem(CONFIG_KEY);
  }

  function isConfigured() {
    return Boolean(loadConfig().token);
  }

  /* 仅存本机浏览器，绝不随 Gist 同步体或公共仓库上传 */
  function loadGeminiKey() {
    try {
      return String(global.localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
    } catch (e) {
      return '';
    }
  }

  function saveGeminiKey(key) {
    var trimmed = String(key || '').trim();
    if (trimmed) {
      global.localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    } else {
      global.localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
    return trimmed;
  }

  function clearGeminiKey() {
    global.localStorage.removeItem(GEMINI_KEY_STORAGE);
  }

  function mergeById(localArr, remoteArr, nowMs) {
    var map = Object.create(null);
    var cutoff = nowMs - TOMBSTONE_TTL_MS;

    function ingest(list) {
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item || typeof item !== 'object' || !item.id) continue;
        var key = String(item.id);
        var ts = Number(item.updatedAt || item.createdAt || 0);
        var prev = map[key];
        if (!prev) {
          map[key] = item;
        } else {
          var prevTs = Number(prev.updatedAt || prev.createdAt || 0);
          if (ts > prevTs) {
            map[key] = item;
          } else if (ts === prevTs && item.deleted && !prev.deleted) {
            map[key] = item;
          }
        }
      }
    }

    ingest(localArr);
    ingest(remoteArr);

    var result = [];
    var keys = Object.keys(map);
    for (var k = 0; k < keys.length; k++) {
      var entry = map[keys[k]];
      var entryTs = Number(entry.updatedAt || entry.createdAt || 0);
      if (entry.deleted && entryTs > 0 && entryTs < cutoff) {
        continue;
      }
      result.push(entry);
    }
    return result;
  }

  function sortByKey(list, keyName) {
    if (!Array.isArray(list)) return [];
    return list.slice().sort(function (a, b) {
      var ka = String((a && a[keyName]) || '');
      var kb = String((b && b[keyName]) || '');
      return ka.localeCompare(kb);
    });
  }

  function normalizeStringArray(list) {
    if (!Array.isArray(list)) return [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var val = String(list[i] || '').trim();
      if (val && !seen[val]) {
        seen[val] = true;
        out.push(val);
      }
    }
    out.sort();
    return out;
  }

  function canonicalPayload(st) {
    var s = st && typeof st === 'object' ? st : {};
    return JSON.stringify({
      tasks: sortByKey(s.tasks, 'id'),
      ledger: sortByKey(s.ledger, 'id'),
      customBooks: sortByKey(s.customBooks, 'id'),
      vocabCheckins: sortByKey(s.vocabCheckins, 'id'),
      readBookIds: normalizeStringArray(s.readBookIds),
      learnedWordIds: normalizeStringArray(s.learnedWordIds)
    });
  }

  function statesEqual(a, b) {
    return canonicalPayload(a) === canonicalPayload(b);
  }

  function mergeState(localState, remoteState) {
    var nowMs = Date.now();
    var loc = localState && typeof localState === 'object' ? localState : {};
    var rem = remoteState && typeof remoteState === 'object' ? remoteState : {};

    function mergeStringUnion(arrA, arrB) {
      var seen = Object.create(null);
      var out = [];
      var sources = [arrA, arrB];
      for (var s = 0; s < sources.length; s++) {
        var arr = sources[s];
        if (!Array.isArray(arr)) continue;
        for (var i = 0; i < arr.length; i++) {
          var val = String(arr[i] || '').trim();
          if (val && !seen[val]) {
            seen[val] = true;
            out.push(val);
          }
        }
      }
      return out;
    }

    var maxUpdatedAt = Math.max(Number(loc.updatedAt || 0), Number(rem.updatedAt || 0));
    return {
      version: 1,
      updatedAt: maxUpdatedAt > 0 ? maxUpdatedAt : nowMs,
      tasks: mergeById(loc.tasks, rem.tasks, nowMs),
      ledger: mergeById(loc.ledger, rem.ledger, nowMs),
      customBooks: mergeById(loc.customBooks, rem.customBooks, nowMs),
      vocabCheckins: mergeById(loc.vocabCheckins, rem.vocabCheckins, nowMs),
      readBookIds: mergeStringUnion(loc.readBookIds, rem.readBookIds),
      learnedWordIds: mergeStringUnion(loc.learnedWordIds, rem.learnedWordIds)
    };
  }

  function utf8ToBase64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return global.btoa(bin);
  }

  function base64ToUtf8(b64) {
    var bin = global.atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function encodePairingCode(cfg) {
    var target = cfg || loadConfig();
    if (!target.token) {
      throw new Error('请先填写 GitHub 个人令牌');
    }
    var payload = JSON.stringify({
      token: target.token,
      gistId: target.gistId || ''
    });
    return CODE_PREFIX + utf8ToBase64(payload);
  }

  function decodePairingCode(code) {
    var text = String(code || '').trim();
    if (text.indexOf(CODE_PREFIX) !== 0) {
      throw new Error('配置码格式不正确，应以 DAILYHUB1: 开头');
    }
    var b64 = text.slice(CODE_PREFIX.length).replace(/\s+/g, '');
    var jsonText = base64ToUtf8(b64);
    var parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token.trim()) {
      throw new Error('配置码中缺少有效令牌');
    }
    return {
      token: parsed.token.trim(),
      gistId: typeof parsed.gistId === 'string' ? parsed.gistId.trim() : ''
    };
  }

  function buildHeaders(token) {
    return {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
  }

  function githubRequest(path, options, token) {
    return global.fetch(API_BASE + path, {
      method: options.method || 'GET',
      headers: buildHeaders(token),
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store'
    }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (errBody) {
          var detail = errBody && errBody.message ? '：' + errBody.message : '';
          if (res.status === 401) {
            throw new Error('令牌无效或已过期，请检查 gist 权限' + detail);
          }
          if (res.status === 404) {
            var notFoundErr = new Error('未找到对应的私有 Gist' + detail);
            notFoundErr.status = 404;
            throw notFoundErr;
          }
          throw new Error('同步请求失败（' + res.status + '）' + detail);
        });
      }
      return res.json();
    });
  }

  function findExistingGist(token) {
    return githubRequest('/gists?per_page=30', { method: 'GET' }, token).then(function (list) {
      if (!Array.isArray(list)) return null;
      for (var i = 0; i < list.length; i++) {
        var g = list[i];
        if (g && g.files && Object.prototype.hasOwnProperty.call(g.files, GIST_FILENAME)) {
          return g;
        }
      }
      return null;
    });
  }

  function readGistContent(gistObj, token) {
    var fileObj = gistObj && gistObj.files ? gistObj.files[GIST_FILENAME] : null;
    if (!fileObj) return Promise.resolve(null);

    var contentPromise;
    if (fileObj.truncated && fileObj.raw_url) {
      contentPromise = global.fetch(fileObj.raw_url, {
        headers: { 'Authorization': 'Bearer ' + token },
        cache: 'no-store'
      }).then(function (res) {
        if (!res.ok) throw new Error('读取大文件失败（' + res.status + '）');
        return res.text();
      });
    } else {
      contentPromise = Promise.resolve(fileObj.content || '');
    }

    return contentPromise.then(function (text) {
      if (!text || !text.trim()) return null;
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error('云端数据格式损坏，请先使用本地备份覆盖');
      }
    });
  }

  function createGist(token, dataState) {
    var files = {};
    files[GIST_FILENAME] = { content: JSON.stringify(dataState, null, 2) };
    return githubRequest('/gists', {
      method: 'POST',
      body: {
        description: '日课 · 极简日常 个人云同步数据（请勿删除或设为公开）',
        public: false,
        files: files
      }
    }, token);
  }

  function updateGist(token, gistId, dataState) {
    var files = {};
    files[GIST_FILENAME] = { content: JSON.stringify(dataState, null, 2) };
    return githubRequest('/gists/' + encodeURIComponent(gistId), {
      method: 'PATCH',
      body: { files: files }
    }, token);
  }

  function syncNow(localState, overrideCfg) {
    var cfg = overrideCfg ? {
      token: String(overrideCfg.token || '').trim(),
      gistId: String(overrideCfg.gistId || '').trim(),
      lastSyncAt: loadConfig().lastSyncAt
    } : loadConfig();

    if (!cfg.token) {
      return Promise.reject(new Error('请先填入 GitHub 个人令牌'));
    }

    var token = cfg.token;
    var resolvedGistPromise;

    if (cfg.gistId) {
      resolvedGistPromise = githubRequest('/gists/' + encodeURIComponent(cfg.gistId), { method: 'GET' }, token);
    } else {
      resolvedGistPromise = findExistingGist(token);
    }

    return resolvedGistPromise.then(function (gistObj) {
      if (!gistObj) {
        var initialState = mergeState(localState, null);
        return createGist(token, initialState).then(function (created) {
          var saved = saveConfig({
            token: token,
            gistId: created.id,
            lastSyncAt: Date.now()
          });
          return { state: initialState, config: saved, action: 'created' };
        });
      }

      return readGistContent(gistObj, token).then(function (remoteState) {
        var merged = mergeState(localState, remoteState);
        var remoteSame = remoteState ? statesEqual(merged, remoteState) : false;
        var localSame = statesEqual(merged, localState);

        if (remoteSame) {
          var savedNoWrite = saveConfig({
            token: token,
            gistId: gistObj.id,
            lastSyncAt: Date.now()
          });
          return {
            state: merged,
            config: savedNoWrite,
            action: localSame ? 'noop' : 'pulled'
          };
        }

        return updateGist(token, gistObj.id, merged).then(function () {
          var saved = saveConfig({
            token: token,
            gistId: gistObj.id,
            lastSyncAt: Date.now()
          });
          return { state: merged, config: saved, action: 'pushed' };
        });
      });
    });
  }

  global.DailySync = {
    GIST_FILENAME: GIST_FILENAME,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    clearConfig: clearConfig,
    isConfigured: isConfigured,
    loadGeminiKey: loadGeminiKey,
    saveGeminiKey: saveGeminiKey,
    clearGeminiKey: clearGeminiKey,
    statesEqual: statesEqual,
    mergeState: mergeState,
    encodePairingCode: encodePairingCode,
    decodePairingCode: decodePairingCode,
    syncNow: syncNow
  };
})(window);
