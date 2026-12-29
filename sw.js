'use strict';

var CACHE_NAME = 'daily-hub-v3';
var PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './css/style.css',
  './js/sync.js',
  './js/app.js',
  './data/books.js',
  './data/vocab.js',
  './data/news.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(PRECACHE_URLS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key.indexOf('daily-hub-') === 0 && key !== CACHE_NAME) {
            return caches.delete(key);
          }
          return null;
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function isNewsRequest(pathname) {
  return pathname.indexOf('/data/news.json') !== -1 || pathname.indexOf('/data/news.js') !== -1;
}

function fetchWithTimeout(request, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        reject(new Error('network-timeout'));
      }
    }, timeoutMs);

    fetch(request).then(function (res) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(res);
      }
    }).catch(function (err) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

function networkFirstWithCache(request, timeoutMs) {
  return fetchWithTimeout(request, timeoutMs).then(function (response) {
    if (response && response.ok) {
      var clone = response.clone();
      caches.open(CACHE_NAME).then(function (cache) {
        cache.put(request, clone);
      });
    }
    return response;
  }).catch(function () {
    return caches.match(request, { ignoreSearch: true });
  });
}

function staleWhileRevalidate(request) {
  return caches.match(request).then(function (cached) {
    var networkPromise = fetch(request).then(function (response) {
      if (response && response.ok) {
        var clone = response.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(request, clone);
        });
      }
      return response;
    }).catch(function () {
      return null;
    });

    if (cached) {
      return cached;
    }

    return networkPromise.then(function (res) {
      if (res) return res;
      if (request.mode === 'navigate') {
        return caches.match('./index.html');
      }
      return new Response('Offline', { status: 503, statusText: 'Offline' });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (!request || request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }

  /* 仅拦截同源 GET 请求，绝不拦截 GitHub API、Apple Books、Wiki 等跨域接口 */
  if (url.origin !== self.location.origin) return;

  if (isNewsRequest(url.pathname)) {
    event.respondWith(networkFirstWithCache(request, 4000));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});
