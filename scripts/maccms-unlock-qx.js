/*
[rewrite_local]
^https?:\/\/([^\/]+\.)?thdh\.(cc|net)\/ url script-response-body https://raw.githubusercontent.com/maple1314who/owner/main/scripts/maccms-unlock-qx.js

[mitm]
hostname = thdh.cc, *.thdh.cc, thdh.net, *.thdh.net
*/

let body = $response.body;

if (body) {
  const headers = $response.headers || {};
  const ct = headers['Content-Type'] || headers['content-type'] || '';

  if (ct.includes('text/html') || /<html/i.test(body)) {
    const injectScript = `<script>
(function () {
  'use strict';

  const TAG = '[maccms-unlock]';
  const log = (...a) => console.log(TAG, ...a);
  const warn = (...a) => console.warn(TAG, ...a);

  const GATE_TEXT = '您没有权限访问';
  const ORIGIN = location.origin;
  const CACHE_PREFIX = 'mmu:m3u8:';
  const COVER_PREFIX = 'mmu:cover:';
  const HOSTS_KEY = 'mmu:hosts';

  /* ============ 1. 拆掉 3 秒自动跳转 ============ */

  function freezeJump() {
    const wait = document.getElementById('wait');
    if (!wait) return false;
    if (/^\\s*\\d+\\s*$/.test(wait.textContent)) wait.textContent = '999999';
    const href = document.getElementById('href');
    if (href) href.setAttribute('href', 'javascript:void(0)');
    return true;
  }

  const jumpGuard = setInterval(() => {
    if (freezeJump()) clearInterval(jumpGuard);
  }, 30);
  document.addEventListener('DOMContentLoaded', freezeJump, { once: true });
  window.addEventListener('load', freezeJump, { once: true });

  /* ============ 2. 工具 ============ */

  const abs = (u, base) => {
    try { return new URL(u, base || location.href).href; } catch (e) { return u; }
  };
  const uniq = (arr) => [...new Set(arr.filter(Boolean))];

  function pageKind() {
    const p = location.pathname;
    if (/\\/vod\\/play\\//.test(p)) return 'play';
    if (/\\/vod\\/detail\\//.test(p)) return 'detail';
    return 'list';
  }

  function postId() {
    const m = location.pathname.match(/\\/vod\\/(?:play|detail)\\/id\\/(\\d+)/);
    return m ? m[1] : null;
  }

  function isGatedPage() {
    return !!document.querySelector('.mx-mac_msg_jump') ||
      (document.body && document.body.textContent.indexOf(GATE_TEXT) !== -1);
  }

  /* ============ 3. 封面与镜像主机采集 ============ */

  const IMG_ATTRS = ['data-original', 'data-src', 'data-echo', 'src'];
  const LOCAL_ASSET = /\\/(upload|mxtheme|static|wp-content)\\//i;
  const IS_IMAGE = /\\.(jpe?g|png|webp|avif)(\\?|$)/i;

  const POSTER_SELECTORS = [
    '.module-info-poster img',
    '.module-poster-bg img',
    '.module-info .module-item-pic img',
    '.module-poster .module-item-pic img'
  ];

  function imgUrl(img, baseUrl) {
    if (!img) return null;
    for (const a of IMG_ATTRS) {
      const v = img.getAttribute(a);
      if (!v || !/^https?:\\/\\//i.test(v)) continue;
      if (LOCAL_ASSET.test(v) || !IS_IMAGE.test(v)) continue;
      return abs(v, baseUrl);
    }
    return null;
  }

  function pickPoster(doc, baseUrl) {
    for (const sel of POSTER_SELECTORS) {
      for (const img of doc.querySelectorAll(sel)) {
        const u = imgUrl(img, baseUrl);
        if (u) return { cover: u, selector: sel };
      }
    }
    return null;
  }

  function pickHosts(doc, baseUrl) {
    const hosts = [];
    doc.querySelectorAll('img').forEach((img) => {
      const u = imgUrl(img, baseUrl);
      if (u) {
        try { hosts.push(new URL(u).host); } catch (e) {}
      }
    });
    return uniq(hosts);
  }

  function splitCover(cover) {
    const u = new URL(cover);
    const path = u.pathname.replace(/[^/]*$/, '');
    return { host: u.host, scheme: u.protocol, path };
  }

  /* ---- 列表页缓存封面 & 镜像主机 ---- */

  function saveHosts(newHosts) {
    if (!newHosts || !newHosts.length) return;
    try {
      const old = JSON.parse(localStorage.getItem(HOSTS_KEY) || '[]');
      const merged = uniq([...newHosts, ...old]).slice(0, 30);
      localStorage.setItem(HOSTS_KEY, JSON.stringify(merged));
    } catch (e) {}
  }

  function loadSavedHosts() {
    try {
      return JSON.parse(localStorage.getItem(HOSTS_KEY) || '[]');
    } catch (e) { return []; }
  }

  function saveCover(id, cover, title) {
    if (!id || !cover) return;
    try {
      localStorage.setItem(COVER_PREFIX + id, JSON.stringify({ cover, title: title || '' }));
    } catch (e) {}
  }

  function loadSavedCover(id) {
    try {
      const raw = localStorage.getItem(COVER_PREFIX + id);
      if (!raw) return null;
      const o = JSON.parse(raw);
      return o && o.cover ? o : null;
    } catch (e) { return null; }
  }

  function harvestListCovers() {
    const hosts = pickHosts(document, location.href);
    saveHosts(hosts);

    const links = document.querySelectorAll('a[href*="/vod/"]');
    links.forEach((a) => {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\\/vod\\/(?:play|detail)\\/id\\/(\\d+)/);
      if (!m) return;
      const id = m[1];
      let img = a.querySelector('img');
      if (!img) {
        const card = a.closest('.module-item, .module-card-item, .vodlist_item, li, .item');
        if (card) img = card.querySelector('img');
      }
      const cover = imgUrl(img, location.href);
      if (!cover) return;
      const title = (a.getAttribute('title') || (img && img.getAttribute('alt')) || a.textContent || '').trim();
      saveCover(id, cover, title);
    });
  }

  /* ============ 4. 解析 m3u8 ============ */

  const M3U8_ENTRIES = ['index.m3u8', '1.m3u8', 'playlist.m3u8', 'index.m3u8?t=1'];
  const M3U8_SUBDIR = ['1000kb/hls/index.m3u8', '2000kb/hls/index.m3u8',
    '3000kb/hls/index.m3u8', '4000kb/hls/index.m3u8', 'hls/index.m3u8'];

  async function probeM3u8(url) {
    try {
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) return null;
      const text = await res.text();
      if (text.indexOf('#EXTM3U') === 0) return { url, text };
    } catch (e) {}
    return null;
  }

  async function m3u8InDir(scheme, host, dir, entries, tried) {
    for (const e of entries) {
      const url = scheme + '//' + host + dir + e;
      if (tried) tried.push(url);
      const hit = await probeM3u8(url);
      if (hit) return hit;
    }
    return null;
  }

  async function resolveMedia(scheme, dir, hosts, onStep) {
    const step = (s) => { if (typeof onStep === 'function') onStep(s); };
    const tried = [];
    const list = hosts.length ? hosts : [];

    step('镜像探测 ' + list.length + ' 个主机…');
    for (const h of list) {
      const hit = await m3u8InDir(scheme, h, dir, M3U8_ENTRIES, tried);
      if (hit) return { ...hit, tried };
    }
    step('试子码率路径…');
    for (const h of list) {
      const hit = await m3u8InDir(scheme, h, dir, M3U8_SUBDIR, tried);
      if (hit) return { ...hit, tried };
    }
    return { error: '所有镜像主机都没有 m3u8', tried };
  }

  async function coversFromDetail(id) {
    const url = ORIGIN + '/index.php/vod/detail/id/' + id + '.html';
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('详情页 ' + res.status);
    const html = await res.text();
    if (html.indexOf(GATE_TEXT) !== -1) throw new Error('详情页也被拦了');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const h1 = doc.querySelector('.module-info-heading h1') || doc.querySelector('h1');
    return {
      url,
      title: h1 ? h1.textContent.trim() : (doc.title || '').trim(),
      poster: pickPoster(doc, url),
      hosts: pickHosts(doc, url),
      doc
    };
  }

  async function fromApi(id) {
    try {
      const res = await fetch(ORIGIN + '/api.php/provide/vod/?ac=detail&ids=' + id, { credentials: 'include' });
      const text = (await res.text()).trim();
      if (text.charAt(0) !== '{') return null;
      const json = JSON.parse(text);
      const v = (json.list || [])[0];
      if (!v) return null;
      const m3u8 = [];
      String(v.vod_play_url || '').split('#').forEach((seg) => {
        const u = seg.split('$')[1];
        if (u && /^https?:\\/\\//i.test(u.trim())) m3u8.push(u.trim());
      });
      return { m3u8: uniq(m3u8), title: v.vod_name || null };
    } catch (e) {
      return null;
    }
  }

  function cacheGet(id) {
    try {
      const raw = sessionStorage.getItem(CACHE_PREFIX + id);
      if (!raw) return null;
      const o = JSON.parse(raw);
      return o && o.url ? o : null;
    } catch (e) { return null; }
  }

  function cacheSet(id, value) {
    try { sessionStorage.setItem(CACHE_PREFIX + id, JSON.stringify(value)); } catch (e) {}
  }

  async function resolve(id, onStep) {
    const step = (s) => { if (typeof onStep === 'function') onStep(s); };

    const cached = cacheGet(id);
    if (cached) {
      step('使用缓存地址');
      return { ...cached, via: cached.via + '（缓存）' };
    }

    step('尝试标准接口…');
    const api = await fromApi(id);
    if (api && api.m3u8.length) {
      const r = { url: api.m3u8[0], via: '接口 vod_play_url', title: api.title };
      cacheSet(id, r);
      return r;
    }

    let coverUrl = null;
    let title = '';
    let extraHosts = loadSavedHosts();
    let detailUrl = ORIGIN + '/index.php/vod/detail/id/' + id + '.html';
    let sourceTag = '主封面';

    const saved = loadSavedCover(id);
    if (saved && saved.cover) {
      coverUrl = saved.cover;
      title = saved.title || '';
      sourceTag = '列表页缓存封面';
      step('命中列表页缓存封面，跳过详情页…');
    } else {
      step('读取详情页…');
      try {
        const detail = await coversFromDetail(id);
        if (detail.poster) {
          coverUrl = detail.poster.cover;
          title = detail.title;
          extraHosts = uniq([...detail.hosts, ...extraHosts]);
          saveHosts(detail.hosts);
        } else {
          return {
            error: '详情页没找到主贴封面（请先从首页/列表页点进来）',
            detail: detailUrl
          };
        }
      } catch (e) {
        warn(e.message);
        return {
          error: e.message + '（请先退回首页/分类列表页刷新一下，再点进本视频）',
          detail: detailUrl
        };
      }
    }

    const { host, scheme, path } = splitCover(coverUrl);
    const hosts = uniq([host, ...extraHosts]);
    step(sourceTag + ' ' + host + path + '，镜像主机 ' + hosts.length + ' 个');

    const hit = await resolveMedia(scheme, path, hosts, step);
    if (hit.error) {
      return {
        error: '目录「' + path + '」在 ' + hosts.length + ' 个主机上都没找到 m3u8',
        tried: hit.tried,
        detail: detailUrl,
        cover: coverUrl
      };
    }

    const r = {
      url: hit.url,
      via: sourceTag + ' ' + host + path + ' → 镜像 ' + new URL(hit.url).host,
      title: title,
      cover: coverUrl,
      master: hit.text
    };
    cacheSet(id, r);
    return r;
  }

  /* ============ 5. hls.js ============ */

  const HLS_SRC = [
    'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js',
    'https://unpkg.com/hls.js@1.5.17/dist/hls.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.17/hls.min.js'
  ];

  let hlsPromise = null;

  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsPromise) return hlsPromise;
    hlsPromise = new Promise((res, rej) => {
      let i = 0;
      const next = () => {
        if (window.Hls) return res(window.Hls);
        if (i >= HLS_SRC.length) return rej(new Error('hls.js 三个 CDN 都拉不到'));
        const s = document.createElement('script');
        s.src = HLS_SRC[i++];
        s.async = true;
        s.onload = () => (window.Hls ? res(window.Hls) : next());
        s.onerror = () => next();
        (document.head || document.documentElement).appendChild(s);
      };
      next();
    });
    return hlsPromise;
  }

  async function attachSource(video, url) {
    try {
      const Hls = await loadHls();
      if (Hls && Hls.isSupported()) {
        const hls = new Hls({ enableWorker: true, backBufferLength: 120, maxBufferLength: 60 });
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); });
        hls.on(Hls.Events.ERROR, (_e, d) => {
          if (d && d.fatal) warn('HLS fatal:', d.type, d.details);
        });
        return { mode: 'hls.js', instance: hls };
      }
    } catch (e) {
      warn(e.message);
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
      video.play().catch(() => {});
      return { mode: 'native', instance: null };
    }
    throw new Error('浏览器既没有 hls.js 也不支持原生 HLS');
  }

  /* ============ 6. UI ============ */

  function injectStyle() {
    if (document.getElementById('mmu-style')) return;
    const el = document.createElement('style');
    el.id = 'mmu-style';
    el.textContent =
      '.mmu-wrap{margin:0 auto;max-width:1020px;font-size:14px;color:#e8e8e8}' +
      '.mmu-stage{position:relative;background:#000;border-radius:10px;overflow:hidden;aspect-ratio:16/9}' +
      '.mmu-video{display:block;width:100%;height:100%;background:#000}' +
      '.mmu-mask{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;background:rgba(0,0,0,.66);text-align:center;padding:20px;pointer-events:none}' +
      '.mmu-mask.hide{display:none}' +
      '.mmu-spin{width:26px;height:26px;border:3px solid rgba(255,255,255,.22);border-top-color:#e5484d;border-radius:50%;animation:mmu-spin .8s linear infinite}' +
      '@keyframes mmu-spin{to{transform:rotate(360deg)}}' +
      '.mmu-bar{margin-top:10px}' +
      '.mmu-line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
      '.mmu-title{font-size:15px;font-weight:600;line-height:1.45;flex:1 1 260px;word-break:break-all}' +
      '.mmu-actions{display:flex;gap:8px;flex-wrap:wrap}' +
      '.mmu-btn{appearance:none;border:1px solid #3a3f4b;background:#1d2129;color:#dfe3ea;padding:6px 12px;border-radius:7px;font-size:13px;cursor:pointer;text-decoration:none;line-height:1.4}' +
      '.mmu-btn:hover{border-color:#e5484d;color:#fff}' +
      '.mmu-meta{margin-top:6px;font-size:12px;color:#9aa3b2;word-break:break-all;line-height:1.65;white-space:pre-line}' +
      '.mmu-meta.err{color:#ff9b9b}' +
      '.mmu-float{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.84);display:flex;align-items:center;justify-content:center;padding:20px}' +
      '.mmu-float-box{width:min(1020px,100%);max-height:100%;overflow:auto;background:#12151b;border:1px solid #2a2f3a;border-radius:12px;padding:14px}' +
      '.mmu-float-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:13px;color:#9aa3b2;gap:12px}';
    (document.head || document.documentElement).appendChild(el);
  }

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function buildPlayer(host, id) {
    injectStyle();
    const wrap = document.createElement('div');
    wrap.className = 'mmu-wrap';
    wrap.innerHTML =
      '<div class="mmu-stage">' +
        '<video class="mmu-video" controls playsinline preload="metadata"></video>' +
        '<div class="mmu-mask"><div class="mmu-spin"></div><div class="mmu-mask-text">正在解析资源…</div></div>' +
      '</div>' +
      '<div class="mmu-bar">' +
        '<div class="mmu-line">' +
          '<div class="mmu-title">资源 #' + esc(id) + '</div>' +
          '<div class="mmu-actions">' +
            '<button class="mmu-btn" type="button" data-mmu="copy">复制直链</button>' +
            '<a class="mmu-btn" data-mmu="open" target="_blank" rel="noreferrer noopener">打开直链</a>' +
            '<button class="mmu-btn" type="button" data-mmu="retry">重新解析</button>' +
          '</div>' +
        '</div>' +
        '<div class="mmu-meta">解析中…</div>' +
      '</div>';
    host.innerHTML = '';
    host.appendChild(wrap);
    return wrap;
  }

  function mountOverlay(id) {
    if (document.querySelector('.mmu-float')) {
      return document.querySelector('.mmu-float .mmu-float-host');
    }
    injectStyle();
    const el = document.createElement('div');
    el.className = 'mmu-float';
    el.innerHTML =
      '<div class="mmu-float-box">' +
        '<div class="mmu-float-head"><span>直连播放 · #' + esc(id) + '</span>' +
        '<button class="mmu-btn" type="button" data-mmu="close">关闭</button></div>' +
        '<div class="mmu-float-host"></div>' +
      '</div>';
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      const t = e.target;
      if (t.getAttribute && t.getAttribute('data-mmu') === 'close') el.remove();
      else if (t === el) el.remove();
    });
    return el.querySelector('.mmu-float-host');
  }

  async function wire(wrap, id) {
    const video = wrap.querySelector('.mmu-video');
    const mask = wrap.querySelector('.mmu-mask');
    const maskText = wrap.querySelector('.mmu-mask-text');
    const titleEl = wrap.querySelector('.mmu-title');
    const metaEl = wrap.querySelector('.mmu-meta');
    const copyBtn = wrap.querySelector('[data-mmu="copy"]');
    const openBtn = wrap.querySelector('[data-mmu="open"]');
    const retryBtn = wrap.querySelector('[data-mmu="retry"]');

    let currentUrl = null;
    let hlsInstance = null;

    const setMask = (text) => {
      if (!mask || !maskText) return;
      if (text == null) { mask.classList.add('hide'); return; }
      mask.classList.remove('hide');
      maskText.textContent = text;
    };
    const setMeta = (text, isErr) => {
      metaEl.textContent = text;
      metaEl.classList.toggle('err', !!isErr);
    };

    copyBtn.addEventListener('click', () => {
      if (!currentUrl) return;
      const done = () => {
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = '复制直链'; }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(currentUrl).then(done).catch(done);
      } else {
        const ta = document.createElement('textarea');
        ta.value = currentUrl;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) {}
        ta.remove();
      }
    });

    retryBtn.addEventListener('click', () => {
      try { sessionStorage.removeItem(CACHE_PREFIX + id); } catch (e) {}
      if (hlsInstance) { try { hlsInstance.destroy(); } catch (e) {} hlsInstance = null; }
      video.removeAttribute('src');
      video.load();
      setMask('正在重新解析…');
      run();
    });

    async function run() {
      setMask('正在解析资源…');
      setMeta('开始解析…');
      const result = await resolve(id, (s) => setMeta(s));

      if (!result || result.error) {
        currentUrl = null;
        setMask('没找到可播地址');
        const lines = [result ? result.error : '解析失败'];
        if (result && result.tried && result.tried.length) {
          lines.push('已试 ' + result.tried.length + ' 个地址，例：');
          lines.push(result.tried.slice(0, 4).join('\\n'));
        }
        setMeta(lines.join('\\n'), true);
        return;
      }

      currentUrl = result.url;
      openBtn.href = result.url;
      if (result.title) titleEl.textContent = result.title;
      setMeta(result.via + '\\n' + result.url);
      setMask('正在加载播放列表…');

      video.addEventListener('loadedmetadata', () => {
        setMask(null);
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        const d = isFinite(video.duration) && video.duration > 0
          ? Math.floor(video.duration / 60) + ':' + String(Math.floor(video.duration % 60)).padStart(2, '0')
          : '未知时长';
        const bits = [];
        if (w && h) bits.push(w + '×' + h);
        bits.push(d);
        setMeta(result.via + ' · ' + bits.join(' · ') + '\\n' + result.url);
      }, { once: true });

      video.addEventListener('error', () => {
        setMask('播放失败');
        setMeta('播放器报错，直链仍可直接下载：\\n' + result.url, true);
      }, { once: true });

      try {
        const info = await attachSource(video, result.url);
        hlsInstance = info.instance;
        setMeta(result.via + ' · 解码 ' + info.mode + '\\n' + result.url);
      } catch (e) {
        setMask('解码失败');
        setMeta(e.message + '\\n直链：' + result.url, true);
      }
    }

    await run();
  }

  /* ============ 7. 注入 ============ */

  async function onGatedPlayOrDetail() {
    if (!isGatedPage()) return false;
    freezeJump();
    const id = postId();
    if (!id) return true;
    const jump = document.querySelector('.mx-mac_msg_jump');
    const host = (jump && jump.closest('.content')) ||
      document.querySelector('.main .content') ||
      document.querySelector('.main') ||
      document.querySelector('body > div');
    if (!host) return true;
    const wrap = buildPlayer(host, id);
    await wire(wrap, id);
    return true;
  }

  function onDetailPage() {
    const id = postId();
    if (!id) return;
    const bar = document.querySelector('.module-info-play') ||
      document.querySelector('.module-info-footer');
    if (!bar || bar.querySelector('[data-mmu="inline"]')) return;
    injectStyle();
    const btn = document.createElement('a');
    btn.className = 'mmu-btn';
    btn.setAttribute('data-mmu', 'inline');
    btn.href = 'javascript:void(0)';
    btn.textContent = '直连播放';
    btn.style.cssText = 'margin-left:8px;background:#e5484d;border-color:#e5484d;color:#fff';
    btn.addEventListener('click', async () => {
      const host = mountOverlay(id);
      if (!host) return;
      const wrap = buildPlayer(host, id);
      await wire(wrap, id);
    });
    bar.appendChild(btn);
  }

  async function boot() {
    const kind = pageKind();
    harvestListCovers();
    if (kind === 'play') {
      await onGatedPlayOrDetail();
    } else if (kind === 'detail') {
      const handled = await onGatedPlayOrDetail();
      if (!handled) onDetailPage();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
</script>`;

    if (/<\/head>/i.test(body)) {
      body = body.replace(/<\/head>/i, () => injectScript + '\n</head>');
    } else if (/<\/body>/i.test(body)) {
      body = body.replace(/<\/body>/i, () => injectScript + '\n</body>');
    } else {
      body = injectScript + body;
    }
  }
}

$done({ body });