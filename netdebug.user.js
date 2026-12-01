// ==UserScript==
// @name         开发者工具 (Eruda)
// @namespace    openbear.netdebug
// @version      2.10.0
// @description  Safari 轻量开发者工具（不等同 Chrome DevTools）：Cookies / Console / Elements / Network / Resources / Sources / Info / Snippets
// @match        *://*/*
// @run-at       document-start
// @noframes
// @homepageURL   https://github.com/Wangsc1/inspector
// @updateURL     https://raw.githubusercontent.com/Wangsc1/inspector/main/netdebug.user.js
// @downloadURL   https://raw.githubusercontent.com/Wangsc1/inspector/main/netdebug.user.js
// @resource     eruda https://cdn.jsdelivr.net/npm/eruda@3.4.3/eruda.js
// @grant        GM.getResourceText
// @grant        GM.registerMenuCommand
// @grant        GM.cookie
// @connect      *
// ==/UserScript==

(async function () {
  'use strict';
  if (window.__ndLoaded) return;
  window.__ndLoaded = true;

  var rawAttachShadow = Element.prototype.attachShadow;

  if (!document.documentElement) await new Promise(function (resolve) {
    var wait = new MutationObserver(function () {
      if (document.documentElement) { wait.disconnect(); resolve(); }
    });
    wait.observe(document, { childList: true });
  });
  var de = document.documentElement;

  function setStyle(el, styles) {
    if (!styles) return el;
    Object.keys(styles).forEach(function (k) { el.style[k] = styles[k]; });
    return el;
  }

  function mk(tag, styles, txt) {
    var d = document.createElement(tag);
    if (typeof styles === 'string') d.style.cssText = styles;
    else if (styles) setStyle(d, styles);
    if (txt != null) d.textContent = txt;
    return d;
  }

  function toast(t) {
    var d = mk('div', {
      position: 'fixed', left: '50%', top: '60px', transform: 'translateX(-50%)',
      backgroundColor: 'rgba(0,0,0,0.82)', color: '#fff', padding: '8px 14px',
      borderRadius: '8px', zIndex: '2147483647', fontSize: '13px',
      fontFamily: '-apple-system,BlinkMacSystemFont,sans-serif',
      maxWidth: '90vw', wordBreak: 'break-all'
    }, t);
    (document.body || de).appendChild(d);
    setTimeout(function () { d.remove(); }, 3500);
  }

  // 在页面主世界执行代码（Eruda 需要钩住页面自己的 fetch/XHR/console）
  // 严格 CSP / Trusted Types 页面会拦截 script 赋值或执行，返回 false 供外层自动降级。
  function inPage(code) {
    var s = null;
    try {
      s = document.createElement('script');
      s.textContent = code;
      (document.head || de).appendChild(s);
      return true;
    } catch (e) {
      return false;
    } finally {
      if (s && s.parentNode) s.remove();
    }
  }

  // ===== Cookie 读取（仅在扩展内容世界内部运行，绝不通过 DOM 事件或公开节点向页面主世界暴露明文）=====
  async function fetchSiteCookies() {
    var out = { ok: false, cookies: [], gm: 0, extra: 0, error: '', cfErrors: [], cfFound: false };
    var gm = [];
    function query(args) {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () { reject(new Error('Cookie 查询超时')); }, 2000);
        Promise.resolve().then(function () { return GM.cookie.list(args); }).then(function (list) {
          clearTimeout(timer);
          if (!Array.isArray(list)) { reject(new Error('Cookie 返回格式异常')); return; }
          resolve(list);
        }, function (err) { clearTimeout(timer); reject(err); });
      });
    }
    try { gm = await query({ url: location.href }); out.ok = true; }
    catch (e) { out.error = String(e && e.message || e); }

    // 定向补查当前站点适用的 cf_clearance；不发起无域名限制的全量查询，不写 Cookie，不发网络请求。
    var host = location.hostname.toLowerCase(), parts = host.split('.');
    var rawQueries = [
      { url: location.href, name: 'cf_clearance' },
      { url: location.origin + '/', name: 'cf_clearance' }
    ];
    // 只使用当前标签页查询返回的真实 storeId，不尝试其他标签页或猜测的存储。
    var stores = Array.from(new Set(gm.map(function (c) { return c.storeId; }).filter(Boolean)));
    stores.forEach(function (storeId) {
      rawQueries.push(
        { url: location.href, name: 'cf_clearance', storeId: storeId },
        { url: location.origin + '/', name: 'cf_clearance', storeId: storeId }
      );
    });
    if (host && host.indexOf(':') < 0 && !/^\d+(\.\d+){3}$/.test(host)) {
      for (var j = 0; j < Math.max(1, parts.length - 1); j++) {
        var domain = parts.slice(j).join('.');
        rawQueries.push({ domain: domain, name: 'cf_clearance' }, { domain: '.' + domain, name: 'cf_clearance' });
        stores.forEach(function (storeId) {
          rawQueries.push(
            { domain: domain, name: 'cf_clearance', storeId: storeId },
            { domain: '.' + domain, name: 'cf_clearance', storeId: storeId }
          );
        });
      }
    }
    var qSeen = Object.create(null), queries = [];
    rawQueries.forEach(function (q) {
      var k = JSON.stringify(q);
      if (!qSeen[k]) { qSeen[k] = true; queries.push(q); }
    });

    function applicable(c) {
      if (c.name !== 'cf_clearance') return false;
      var domain = String(c.domain || '').replace(/^\./, '').toLowerCase();
      if (!domain || (c.hostOnly ? host !== domain : !(host === domain || host.endsWith('.' + domain)))) return false;
      var path = c.path || '/', current = location.pathname || '/';
      if (!(current === path || (current.indexOf(path) === 0 && (path.endsWith('/') || current.charAt(path.length) === '/')))) return false;
      if (c.secure && location.protocol !== 'https:') return false;
      if (typeof c.expirationDate === 'number' && c.expirationDate > 0 && c.expirationDate * 1000 <= Date.now()) return false;
      return true;
    }

    await Promise.all(queries.map(async function (args) {
      try {
        var list = await query(args);
        list.filter(applicable).forEach(function (c) {
          gm.push(Object.assign({}, c, { source: 'GM.cookie（cf_clearance 定向补查）' }));
        });
      } catch (e) { out.cfErrors.push(String(e && e.message || e)); }
    }));

    // 保留 GM 返回的不同 domain/path 的同名 Cookie。document.cookie 没有属性，不能凭名称覆盖它们。
    var unique = [], seen = Object.create(null);
    gm.forEach(function (c) {
      var k = JSON.stringify([c.name, c.domain || '', c.path || '/', c.storeId || '', c.partitionKey || null]);
      if (!seen[k]) { seen[k] = true; unique.push(c); }
    });
    function decoded(v) { try { return decodeURIComponent(v); } catch (_) { return v; } }
    var extra = [], rawDocCookie = '';
    try { rawDocCookie = document.cookie || ''; } catch (e) {}
    (rawDocCookie ? rawDocCookie.split(/;\s*/) : []).forEach(function (x) {
      var i = x.indexOf('='); if (i < 0) return;
      var n = x.slice(0, i), v = x.slice(i + 1);
      var matches = unique.filter(function (c) { return c.name === n && (c.value === v || decoded(c.value) === decoded(v)); });
      if (matches.length) {
        // 网页可见值才是 document.cookie 的原文；不要盲目解码所有 Cookie
        if (matches.length === 1 && !matches[0].httpOnly) {
          Object.assign(matches[0], { value: v, source: 'GM.cookie + document.cookie' });
        }
        return;
      }
      extra.push({ name: n, value: v, source: 'document.cookie（域名/路径属性未知）' });
    });
    out.gm = unique.length;
    out.extra = extra.length;
    out.cookies = unique.concat(extra);
    out.cfFound = out.cookies.some(function (c) { return c.name === 'cf_clearance'; });
    return out;
  }

  // 按 RFC 6265 §5.4 构造请求头：路径更具体的排在前面；同一 name+domain+path 因多 storeId 重复时只保留首条
  function buildCookieHeader(cs) {
    var seenKey = Object.create(null);
    return cs.map(function (c, idx) { return { c: c, idx: idx }; })
      .filter(function (item) {
        var c = item.c;
        var k = c.domain ? JSON.stringify([c.name, c.domain, c.path || '/']) : null;
        if (k) {
          if (seenKey[k]) return false;
          seenKey[k] = true;
        }
        return true;
      })
      .sort(function (a, b) {
        var pa = a.c.path ? String(a.c.path).length : 0;
        var pb = b.c.path ? String(b.c.path).length : 0;
        return pb !== pa ? pb - pa : a.idx - b.idx;
      })
      .map(function (item) { return item.c.name + '=' + item.c.value; })
      .join('; ');
  }

  function copyInShadow(shadow, text, done) {
    var ta = mk('textarea', {
      position: 'fixed', left: '0', top: '0', width: '1px', height: '1px',
      opacity: '0', fontSize: '16px'
    });
    ta.value = text;
    ta.setAttribute('readonly', '');
    shadow.appendChild(ta);
    var stopCopyEvent = function (ev) { ev.stopImmediatePropagation(); };
    window.addEventListener('copy', stopCopyEvent, true);
    var ok = false;
    try {
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand('copy');
    } catch (e) {}
    window.removeEventListener('copy', stopCopyEvent, true);
    ta.remove();
    if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      return;
    }
    done(ok);
  }

  function makeTrustedButton(txt, fn, styleObj) {
    var b = mk('button', Object.assign({
      borderRadius: '6px', padding: '6px 10px', margin: '2px 4px 2px 0',
      fontSize: '13px', cursor: 'pointer',
      webkitUserSelect: 'none', userSelect: 'none'
    }, styleObj || {}), txt);
    b.type = 'button';
    b.addEventListener('click', function (ev) {
      if (ev && ev.isTrusted === false) return;
      fn();
    });
    return b;
  }

  // 共享 Cookies 视图（正常模式 Eruda 与 CSP 降级模式共用；全程零 innerHTML）
  function createCookieView(shadow, container, getTheme) {
    var cur = [];
    var lastRes = null;
    var loading = false;
    var latestReqId = 0;

    function palette() {
      return getTheme ? getTheme() : {
        fg: 'var(--nd-fg,#333)', muted: 'var(--nd-fg-muted,#666)',
        subtle: 'var(--nd-fg-subtle,#777)', empty: 'var(--nd-fg-empty,#999)',
        bg: 'var(--nd-bg,#fff)', btnBg: 'var(--nd-darker-bg,#e8e8e8)',
        border: 'var(--nd-border,#ccc)', btnBorder: 'var(--nd-btn-border,#bbb)',
        link: 'var(--nd-link,#0a58ca)'
      };
    }

    function btnStyle() {
      var p = palette();
      return { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder };
    }

    var tools = mk('div', { marginBottom: '6px' });
    var msg = mk('div', { color: palette().muted, margin: '4px 0', wordBreak: 'break-all' });
    var list = mk('div');
    var topButtons = [];

    function flash(t) { msg.textContent = t; }
    function doCopy(t) {
      if (!t) { flash('没有可复制的 Cookie'); return; }
      copyInShadow(shadow, t, function (ok) {
        flash(ok ? '已复制 (' + t.length + ' 字符)' : '复制失败：浏览器未允许写入剪贴板');
      });
    }

    function applyTheme() {
      var p = palette();
      msg.style.color = p.muted;
      topButtons.forEach(function (b) { setStyle(b, btnStyle()); });
      if (lastRes) draw(lastRes);
    }

    function draw(res) {
      lastRes = res;
      var p = palette();
      list.textContent = '';
      var cs = res.cookies || [];
      if (res.ok) flash('共 ' + cs.length + ' 条：GM.cookie ' + res.gm + ' 条' + (res.extra ? ' + document.cookie 补充 ' + res.extra + ' 条' : ''));
      else flash('主查询失败：' + res.error + '；已显示补查及网页可见结果，共 ' + cs.length + ' 条');
      var cfMsg = res.cfFound
        ? 'cf_clearance：已读取，可使用下方按钮复制'
        : (res.cfErrors && res.cfErrors.length
          ? 'cf_clearance：未读到，部分查询失败。不能据此判断 Cookie 是否存在。'
          : 'cf_clearance：已完成名称、网址、域名及当前存储补查，仍未读到。可能未生成或接口未暴露，不能由脚本生成。');
      list.appendChild(mk('div', {
        margin: '6px 0', padding: '8px', border: '1px solid ' + p.btnBorder,
        borderRadius: '6px', wordBreak: 'break-all', color: p.fg,
        webkitUserSelect: 'text', userSelect: 'text'
      }, cfMsg));
      cur = cs;
      if (!cs.length) {
        list.appendChild(mk('div', { color: p.empty, padding: '12px 0' }, '(无 Cookie)'));
        return;
      }
      cs.forEach(function (c) {
        var box = mk('div', {
          border: '1px solid ' + p.border, borderRadius: '6px', padding: '8px',
          margin: '6px 0', backgroundColor: p.bg, color: p.fg
        });
        box.appendChild(mk('div', { fontWeight: '600', wordBreak: 'break-all', webkitUserSelect: 'text', userSelect: 'text' }, c.name));
        box.appendChild(mk('div', {
          fontFamily: 'Menlo,monospace', wordBreak: 'break-all', margin: '4px 0',
          color: p.link, webkitUserSelect: 'text', userSelect: 'text'
        }, String(c.value)));
        var attrs = [];
        Object.keys(c).forEach(function (k) {
          if (k === 'name' || k === 'value') return;
          var v = c[k];
          if (v === true) attrs.push(k);
          else if (v === false || v == null || v === '') return;
          else attrs.push(k + '=' + v);
        });
        if (attrs.length) {
          box.appendChild(mk('div', {
            color: p.subtle, fontSize: '12px', wordBreak: 'break-all',
            webkitUserSelect: 'text', userSelect: 'text'
          }, attrs.join(' | ')));
        }
        box.appendChild(makeTrustedButton('复制 name=value', function () { doCopy(c.name + '=' + c.value); }, btnStyle()));
        box.appendChild(makeTrustedButton('仅复制值', function () { doCopy(String(c.value)); }, btnStyle()));
        list.appendChild(box);
      });
    }

    function load(force) {
      if (loading && !force) return;
      loading = true;
      var reqId = ++latestReqId;
      flash('读取中…');
      var timer = setTimeout(function () {
        if (reqId !== latestReqId) return;
        latestReqId++;
        loading = false;
        flash('读取超时：GM.cookie 接口未在限定时间内返回');
      }, 7000);
      fetchSiteCookies().then(function (res) {
        if (reqId !== latestReqId) return;
        clearTimeout(timer);
        loading = false;
        draw(res);
      }, function (err) {
        if (reqId !== latestReqId) return;
        clearTimeout(timer);
        loading = false;
        flash('读取失败：' + String(err && err.message || err));
      });
    }

    topButtons.push(
      makeTrustedButton('刷新', function () { load(true); }, btnStyle()),
      makeTrustedButton('复制全部(请求头)', function () { doCopy(buildCookieHeader(cur)); }, btnStyle()),
      makeTrustedButton('复制JSON', function () { doCopy(JSON.stringify(cur, null, 2)); }, btnStyle())
    );
    topButtons.forEach(function (b) { tools.appendChild(b); });
    container.appendChild(tools);
    container.appendChild(msg);
    container.appendChild(list);

    return {
      load: load,
      applyTheme: applyTheme,
      destroy: function () { latestReqId++; loading = false; }
    };
  }

  // ===== CSP 兼容降级面板（纯扩展内容世界闭合 Shadow DOM，零 eval / 零 innerHTML / 免疫严格 CSP 与 Trusted Types）=====
  var fallbackCtrl = null;
  function initFallbackPanel(reason) {
    if (fallbackCtrl) return fallbackCtrl;
    var host = document.createElement('div');
    host.setAttribute('data-nd-fallback', '1');
    setStyle(host, {
      position: 'fixed', left: '0', top: '0', width: '0', height: '0',
      zIndex: '2147483647', pointerEvents: 'none'
    });
    var shadow;
    try { shadow = rawAttachShadow.call(host, { mode: 'closed' }); }
    catch (e) { toast('开发者工具未能显示：无法创建兼容面板'); return null; }

    var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    function getPalette() {
      var dark = !!(mq && mq.matches);
      return dark ? {
        fg: '#e5e5e5', muted: '#b5b5b5', subtle: '#9e9e9e', empty: '#888',
        bg: '#1c1c1e', surface: '#2c2c2e', btnBg: '#3a3a3c',
        border: '#48484a', btnBorder: '#5a5a5e', link: '#8ab4f8',
        accent: '#0a84ff', tabBg: '#252528', entryBg: 'rgba(28,28,30,0.9)', entryFg: '#fff'
      } : {
        fg: '#222', muted: '#555', subtle: '#777', empty: '#888',
        bg: '#f7f7f8', surface: '#fff', btnBg: '#e8e8eb',
        border: '#d1d1d6', btnBorder: '#bbb', link: '#0a58ca',
        accent: '#0a58ca', tabBg: '#ececef', entryBg: 'rgba(30,30,34,0.86)', entryFg: '#fff'
      };
    }

    shadow.addEventListener('contextmenu', function (ev) {
      var t = ev.target;
      if (t && t.closest && t.closest('button,input')) return;
      ev.stopPropagation();
    }, true);

    // 悬浮按钮（默认左下角，支持拖拽）
    var BTN_SIZE = 40;
    var btnPos = { x: 12, y: Math.max(0, window.innerHeight - BTN_SIZE - 12) };
    var userDragged = false;
    try {
      var saved = JSON.parse(localStorage.getItem('eruda-entry-button') || 'null');
      if (saved && saved.rememberPos !== false && saved.pos && typeof saved.pos.x === 'number' && typeof saved.pos.y === 'number') {
        btnPos = { x: saved.pos.x, y: saved.pos.y };
        userDragged = true;
      }
    } catch (e) {}

    var entryBtn = mk('button', {
      position: 'fixed', width: BTN_SIZE + 'px', height: BTN_SIZE + 'px',
      borderRadius: '10px', border: '1px solid rgba(255,255,255,0.22)',
      fontSize: '20px', lineHeight: '38px', textAlign: 'center', padding: '0',
      cursor: 'pointer', pointerEvents: 'auto', touchAction: 'none',
      boxShadow: '0 2px 10px rgba(0,0,0,0.3)', zIndex: '2147483647',
      webkitUserSelect: 'none', userSelect: 'none',
      fontFamily: '-apple-system,BlinkMacSystemFont,sans-serif'
    }, '⚙');
    entryBtn.type = 'button';
    entryBtn.title = '开发者工具（CSP 兼容模式）';

    function clampPos(p) {
      var maxX = Math.max(0, window.innerWidth - BTN_SIZE);
      var maxY = Math.max(0, window.innerHeight - BTN_SIZE);
      return {
        x: Math.min(maxX, Math.max(0, p.x)),
        y: Math.min(maxY, Math.max(0, p.y))
      };
    }
    function applyBtnPos() {
      btnPos = clampPos(btnPos);
      entryBtn.style.left = btnPos.x + 'px';
      entryBtn.style.top = btnPos.y + 'px';
    }
    function syncDefaultBtnPos() {
      if (!userDragged) btnPos = { x: 12, y: Math.max(0, window.innerHeight - BTN_SIZE - 12) };
      applyBtnPos();
    }
    applyBtnPos();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncDefaultBtnPos, { once: true });
    window.addEventListener('load', syncDefaultBtnPos, { once: true });
    window.addEventListener('resize', syncDefaultBtnPos);

    // 拖拽与点击判定（屏蔽触摸后浏览器合成的 mousedown/mouseup，避免移动端轻点双触发）
    var drag = null;
    var lastTouchAt = 0;
    function getPt(ev) {
      var t = ev.touches && ev.touches[0] || ev.changedTouches && ev.changedTouches[0] || ev;
      return { x: t.clientX, y: t.clientY };
    }
    function startDrag(ev, isTouch) {
      if (ev.isTrusted === false) return;
      if (isTouch) lastTouchAt = Date.now();
      else if (Date.now() - lastTouchAt < 700) return;
      var pt = getPt(ev);
      drag = { sx: pt.x, sy: pt.y, bx: btnPos.x, by: btnPos.y, moved: false, isTouch: isTouch };
    }
    function moveDrag(ev, isTouch) {
      if (!drag || drag.isTouch !== isTouch) return;
      var pt = getPt(ev);
      var dx = pt.x - drag.sx, dy = pt.y - drag.sy;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        drag.moved = true;
        userDragged = true;
        btnPos = { x: drag.bx + dx, y: drag.by + dy };
        applyBtnPos();
      }
    }
    function endDrag(isTouch) {
      if (!drag || drag.isTouch !== isTouch) return;
      if (isTouch) lastTouchAt = Date.now();
      var wasMoved = drag.moved;
      drag = null;
      if (wasMoved) {
        try {
          var prev = JSON.parse(localStorage.getItem('eruda-entry-button') || '{}');
          prev.rememberPos = prev.rememberPos !== false;
          prev.pos = { x: btnPos.x, y: btnPos.y };
          localStorage.setItem('eruda-entry-button', JSON.stringify(prev));
        } catch (e) {}
      } else {
        togglePanel();
      }
    }
    entryBtn.addEventListener('touchstart', function (ev) { startDrag(ev, true); }, { passive: true });
    window.addEventListener('touchmove', function (ev) { moveDrag(ev, true); }, { passive: true });
    window.addEventListener('touchend', function () { endDrag(true); }, { passive: true });
    window.addEventListener('touchcancel', function () { drag = null; }, { passive: true });
    entryBtn.addEventListener('mousedown', function (ev) { startDrag(ev, false); });
    window.addEventListener('mousemove', function (ev) { moveDrag(ev, false); });
    window.addEventListener('mouseup', function () { endDrag(false); });

    // 面板主体
    var panel = mk('div', {
      position: 'fixed', left: '0', right: '0', bottom: '0', height: '56vh',
      maxHeight: '85vh', minHeight: '220px', display: 'none', flexDirection: 'column',
      pointerEvents: 'auto', zIndex: '2147483647',
      boxShadow: '0 -4px 18px rgba(0,0,0,0.28)',
      fontFamily: '-apple-system,BlinkMacSystemFont,sans-serif', fontSize: '13px',
      paddingBottom: 'env(safe-area-inset-bottom, 0px)'
    });

    var header = mk('div', {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '0 6px', height: '38px', flexShrink: '0',
      webkitUserSelect: 'none', userSelect: 'none'
    });
    var tabBar = mk('div', { display: 'flex', alignItems: 'center', gap: '4px', overflowX: 'auto' });
    var closeBtn = makeTrustedButton('✕', function () { hidePanel(); }, {
      padding: '4px 10px', margin: '0', fontSize: '14px', fontWeight: '600'
    });
    header.appendChild(tabBar);
    header.appendChild(closeBtn);

    var banner = mk('div', {
      padding: '5px 10px', fontSize: '12px', flexShrink: '0', wordBreak: 'break-all',
      webkitUserSelect: 'text', userSelect: 'text'
    }, 'CSP 兼容模式：当前网页策略拦截了主世界脚本，已启用独立内容面板（Cookies / Storage / Elements / Info 可用；主世界 Console / Network 不可接管）');

    var body = mk('div', {
      flex: '1', overflow: 'auto', padding: '8px',
      webkitOverflowScrolling: 'touch'
    });

    panel.appendChild(header);
    panel.appendChild(banner);
    panel.appendChild(body);

    var panes = {
      cookies: mk('div'),
      storage: mk('div', { display: 'none' }),
      elements: mk('div', { display: 'none' }),
      info: mk('div', { display: 'none' })
    };
    Object.keys(panes).forEach(function (k) { body.appendChild(panes[k]); });

    // 1) Cookies 页签（完整复用共享视图）
    var cookieView = createCookieView(shadow, panes.cookies, getPalette);

    // 2) Storage 页签
    function renderStorage() {
      var p = getPalette();
      panes.storage.textContent = '';
      var sMsg = mk('div', { color: p.muted, margin: '4px 0', wordBreak: 'break-all' });
      var sTools = mk('div', { marginBottom: '6px' });
      var allData = { localStorage: {}, sessionStorage: {} };
      function readStore(kind) {
        var items = [];
        try {
          var st = kind === 'localStorage' ? window.localStorage : window.sessionStorage;
          for (var i = 0; i < st.length; i++) {
            var k = st.key(i);
            var v = st.getItem(k);
            items.push({ k: k, v: v });
            allData[kind][k] = v;
          }
          return { ok: true, items: items };
        } catch (e) {
          return { ok: false, err: String(e && e.message || e), items: [] };
        }
      }
      var lRes = readStore('localStorage');
      var sRes = readStore('sessionStorage');
      sTools.appendChild(makeTrustedButton('刷新', renderStorage, { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder }));
      sTools.appendChild(makeTrustedButton('复制全部 JSON', function () {
        var txt = JSON.stringify(allData, null, 2);
        copyInShadow(shadow, txt, function (ok) { sMsg.textContent = ok ? '已复制 (' + txt.length + ' 字符)' : '复制失败'; });
      }, { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder }));
      panes.storage.appendChild(sTools);
      panes.storage.appendChild(sMsg);

      [['localStorage', lRes], ['sessionStorage', sRes]].forEach(function (entry) {
        var name = entry[0], r = entry[1];
        panes.storage.appendChild(mk('div', { fontWeight: '600', margin: '8px 0 4px', color: p.fg }, name + (r.ok ? ' (' + r.items.length + ')' : ' (不可访问)')));
        if (!r.ok) {
          panes.storage.appendChild(mk('div', { color: p.subtle, fontSize: '12px', wordBreak: 'break-all' }, r.err));
          return;
        }
        if (!r.items.length) {
          panes.storage.appendChild(mk('div', { color: p.empty, fontSize: '12px' }, '(空)'));
          return;
        }
        r.items.forEach(function (it) {
          var card = mk('div', {
            border: '1px solid ' + p.border, borderRadius: '6px', padding: '6px 8px',
            margin: '4px 0', backgroundColor: p.surface, color: p.fg
          });
          card.appendChild(mk('div', { fontWeight: '600', wordBreak: 'break-all', webkitUserSelect: 'text', userSelect: 'text' }, it.k));
          card.appendChild(mk('div', {
            fontFamily: 'Menlo,monospace', fontSize: '12px', color: p.link,
            wordBreak: 'break-all', margin: '3px 0', webkitUserSelect: 'text', userSelect: 'text'
          }, String(it.v)));
          card.appendChild(makeTrustedButton('复制值', function () {
            copyInShadow(shadow, String(it.v), function (ok) { sMsg.textContent = ok ? '已复制 ' + it.k : '复制失败'; });
          }, { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder, padding: '4px 8px', fontSize: '12px' }));
          panes.storage.appendChild(card);
        });
      });
    }

    // 3) Elements 页签（CSS 选择器查询 + 快捷节点检查）
    var elemSelector = 'meta, title';
    function renderElements(sel) {
      if (typeof sel === 'string') elemSelector = sel;
      var p = getPalette();
      panes.elements.textContent = '';
      var row = mk('div', { display: 'flex', gap: '4px', marginBottom: '6px' });
      var inp = mk('input', {
        flex: '1', padding: '6px 8px', borderRadius: '6px', fontSize: '13px',
        border: '1px solid ' + p.btnBorder, backgroundColor: p.surface, color: p.fg,
        webkitUserSelect: 'text', userSelect: 'text'
      });
      inp.type = 'text';
      inp.value = elemSelector;
      inp.placeholder = '输入 CSS 选择器，例如 meta / script / a[href]';
      var runQuery = function () { renderElements(inp.value.trim() || '*'); };
      inp.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') runQuery(); });
      row.appendChild(inp);
      row.appendChild(makeTrustedButton('查询', runQuery, { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder, margin: '0' }));
      panes.elements.appendChild(row);

      var quick = mk('div', { marginBottom: '6px' });
      ['meta', 'script', 'a[href]', 'form', 'h1,h2'].forEach(function (q) {
        quick.appendChild(makeTrustedButton(q, function () { renderElements(q); }, {
          backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder, padding: '3px 8px', fontSize: '12px'
        }));
      });
      panes.elements.appendChild(quick);

      var nodes;
      try { nodes = Array.prototype.slice.call(document.querySelectorAll(elemSelector), 0, 60); }
      catch (e) {
        panes.elements.appendChild(mk('div', { color: p.muted, wordBreak: 'break-all' }, '选择器无效：' + String(e && e.message || e)));
        return;
      }
      panes.elements.appendChild(mk('div', { color: p.muted, fontSize: '12px', marginBottom: '6px' }, '匹配节点：显示前 ' + nodes.length + ' 个'));
      nodes.forEach(function (el) {
        if (el === host) return;
        var card = mk('div', {
          border: '1px solid ' + p.border, borderRadius: '6px', padding: '6px 8px',
          margin: '4px 0', backgroundColor: p.surface, color: p.fg, fontFamily: 'Menlo,monospace', fontSize: '12px'
        });
        var tagLine = '<' + el.tagName.toLowerCase();
        if (el.id) tagLine += ' id="' + el.id + '"';
        if (el.className && typeof el.className === 'string' && el.className.trim()) tagLine += ' class="' + el.className.trim() + '"';
        Array.prototype.slice.call(el.attributes || []).forEach(function (a) {
          if (a.name === 'id' || a.name === 'class') return;
          var val = a.value.length > 100 ? a.value.slice(0, 100) + '…' : a.value;
          tagLine += ' ' + a.name + '="' + val + '"';
        });
        tagLine += '>';
        card.appendChild(mk('div', { color: p.link, wordBreak: 'break-all', webkitUserSelect: 'text', userSelect: 'text' }, tagLine));
        var txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (txt) {
          card.appendChild(mk('div', { color: p.subtle, marginTop: '3px', wordBreak: 'break-all', webkitUserSelect: 'text', userSelect: 'text' }, txt.length > 180 ? txt.slice(0, 180) + '…' : txt));
        }
        panes.elements.appendChild(card);
      });
    }

    // 4) Info 页签
    function renderInfo() {
      var p = getPalette();
      panes.info.textContent = '';
      var iMsg = mk('div', { color: p.muted, margin: '4px 0' });
      var rows = [
        ['模式', 'CSP 兼容降级模式（' + (reason || '页面 CSP 拦截主世界脚本') + '）'],
        ['网址', location.href],
        ['标题', document.title || '(无)'],
        ['User-Agent', navigator.userAgent],
        ['视口 / DPR', window.innerWidth + ' × ' + window.innerHeight + ' @ ' + (window.devicePixelRatio || 1) + 'x'],
        ['文档状态', document.readyState],
        ['Referrer', document.referrer || '(空)']
      ];
      panes.info.appendChild(makeTrustedButton('复制 User-Agent', function () {
        copyInShadow(shadow, navigator.userAgent, function (ok) { iMsg.textContent = ok ? '已复制 User-Agent' : '复制失败'; });
      }, { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder }));
      panes.info.appendChild(iMsg);
      rows.forEach(function (r) {
        var card = mk('div', {
          border: '1px solid ' + p.border, borderRadius: '6px', padding: '6px 8px',
          margin: '4px 0', backgroundColor: p.surface, color: p.fg
        });
        card.appendChild(mk('div', { fontWeight: '600', fontSize: '12px', color: p.subtle }, r[0]));
        card.appendChild(mk('div', { wordBreak: 'break-all', marginTop: '2px', fontFamily: 'Menlo,monospace', fontSize: '12px', webkitUserSelect: 'text', userSelect: 'text' }, r[1]));
        panes.info.appendChild(card);
      });
    }

    var activeTab = 'cookies';
    var tabButtons = {};
    var tabDefs = [
      ['cookies', 'Cookies'],
      ['storage', 'Storage'],
      ['elements', 'Elements'],
      ['info', 'Info']
    ];

    function refreshTabStyles() {
      var p = getPalette();
      setStyle(entryBtn, { backgroundColor: p.entryBg, color: p.entryFg });
      setStyle(panel, { backgroundColor: p.bg, color: p.fg, borderTop: '1px solid ' + p.border });
      setStyle(header, { backgroundColor: p.tabBg, borderBottom: '1px solid ' + p.border });
      setStyle(closeBtn, { backgroundColor: p.btnBg, color: p.fg, border: '1px solid ' + p.btnBorder });
      setStyle(banner, { backgroundColor: p.surface, color: p.muted, borderBottom: '1px solid ' + p.border });
      tabDefs.forEach(function (def) {
        var id = def[0], tb = tabButtons[id];
        var active = id === activeTab;
        setStyle(tb, {
          backgroundColor: active ? p.surface : 'transparent',
          color: active ? p.accent : p.fg,
          border: active ? '1px solid ' + p.border : '1px solid transparent',
          fontWeight: active ? '600' : '400'
        });
      });
      cookieView.applyTheme();
    }

    function switchTab(id) {
      activeTab = id;
      Object.keys(panes).forEach(function (k) { panes[k].style.display = k === id ? 'block' : 'none'; });
      refreshTabStyles();
      if (id === 'cookies') cookieView.load(false);
      else if (id === 'storage') renderStorage();
      else if (id === 'elements') renderElements();
      else if (id === 'info') renderInfo();
    }

    tabDefs.forEach(function (def) {
      var id = def[0], label = def[1];
      var tb = makeTrustedButton(label, function () { switchTab(id); }, {
        padding: '5px 10px', margin: '0', fontSize: '13px', borderRadius: '6px'
      });
      tabButtons[id] = tb;
      tabBar.appendChild(tb);
    });

    var opened = false;
    function showPanel() {
      opened = true;
      panel.style.display = 'flex';
      switchTab(activeTab);
    }
    function hidePanel() {
      opened = false;
      panel.style.display = 'none';
    }
    function togglePanel() {
      if (opened) hidePanel();
      else showPanel();
    }

    if (mq && mq.addEventListener) mq.addEventListener('change', refreshTabStyles);
    refreshTabStyles();

    shadow.appendChild(entryBtn);
    shadow.appendChild(panel);
    de.appendChild(host);

    fallbackCtrl = { show: showPanel, hide: hidePanel };
    return fallbackCtrl;
  }

  // ===== 设置页汉化：Eruda 3.4.3 没有语言选项，文案是源码字面量，加载前按精确上下文替换（替换不到则跳过，不影响功能）=====
  var ZH = [
    [',"rememberPos","Remember Entry Button Position")', ',"rememberPos","记住入口按钮位置")'],
    ['.range(n,"transparency","Transparency"', '.range(n,"transparency","透明度"'],
    ['.range(n,"displaySize","Display Size"', '.range(n,"displaySize","显示大小"'],
    ['e.button("Restore defaults and reload"', 'e.button("恢复默认设置并重新加载"'],
    ['.select(n,"theme","Theme"', '.select(n,"theme","主题"'],
    ['.switch(n,"asyncRender","Asynchronous Rendering")', '.switch(n,"asyncRender","异步渲染")'],
    ['.switch(n,"jsExecution","Enable JavaScript Execution")', '.switch(n,"jsExecution","允许执行 JavaScript")'],
    ['.switch(n,"catchGlobalErr","Catch Global Errors")', '.switch(n,"catchGlobalErr","捕获全局错误")'],
    ['.switch(n,"overrideConsole","Override Console")', '.switch(n,"overrideConsole","接管 Console")'],
    ['.switch(n,"displayIfErr","Auto Display If Error Occurs")', '.switch(n,"displayIfErr","出错时自动显示面板")'],
    ['.switch(n,"displayExtraInfo","Display Extra Information")', '.switch(n,"displayExtraInfo","显示额外信息")'],
    ['.switch(n,"displayUnenumerable","Display Unenumerable Properties")', '.switch(n,"displayUnenumerable","显示不可枚举属性")'],
    ['.switch(n,"displayGetterVal","Access Getter Value")', '.switch(n,"displayGetterVal","读取 Getter 的值")'],
    ['.switch(n,"lazyEvaluation","Lazy Evaluation")', '.switch(n,"lazyEvaluation","延迟求值")'],
    ['.select(n,"maxLogNum","Max Log Number"', '.select(n,"maxLogNum","最大日志条数"'],
    ['.text("Elements").switch(t,"overrideEventTarget","Catch Event Listeners")', '.text("Elements").switch(t,"overrideEventTarget","捕获事件监听器")'],
    ['.switch(t,"observeElement","Auto Refresh Elements")', '.switch(t,"observeElement","自动刷新元素")'],
    ['.switch(t,"hideErudaSetting","Hide Eruda Setting")', '.switch(t,"hideErudaSetting","隐藏 Eruda 自身设置")'],
    ['.switch(t,"showLineNum","Show Line Numbers")', '.switch(t,"showLineNum","显示行号")'],
    // 修复 Eruda 3.4.3 safeStorage 在沙箱页面读取 window.localStorage getter 时未进入 try 块即抛 SecurityError 的问题
    ['switch(e=e||"local"){case"local":t=window.localStorage;break;case"session":t=window.sessionStorage}try{', 'try{switch(e=e||"local"){case"local":t=window.localStorage;break;case"session":t=window.sessionStorage}'],
    ['switch(be()(t)&&(t=!0),e){case"local":n=window.localStorage;break;case"session":n=window.sessionStorage}try{', 'try{switch(be()(t)&&(t=!0),e){case"local":n=window.localStorage;break;case"session":n=window.sessionStorage}']
  ];
  function zhSrc(code) {
    ZH.forEach(function (p) {
      if (code.indexOf(p[0]) >= 0) code = code.split(p[0]).join(p[1]);
    });
    // 主题默认值 "System preference" 既是选项文案也是配置值，不动它，下面单独在运行时汉化显示
    return code;
  }

  // 页面主世界仅注册无数据的 Cookies 页签挂载壳，真实内容渲染在内容世界的 closed ShadowRoot 中
  function cookieShellPlugin() {
    window.eruda.add(function (eruda) {
      var Tool = eruda.Tool;
      function Cookies() {
        Tool.call(this);
        this.name = 'cookies';
      }
      Cookies.prototype = Object.create(Tool.prototype);
      Cookies.prototype.constructor = Cookies;
      Cookies.prototype.init = function ($el) {
        Tool.prototype.init.call(this, $el);
        var root = $el.get(0);
        root.style.cssText = 'padding:0;overflow:auto';
        var mount = document.createElement('div');
        mount.setAttribute('data-nd-cookie-mount', '1');
        root.appendChild(mount);
        this._mount = mount;
      };
      Cookies.prototype.show = function () {
        Tool.prototype.show.call(this);
        if (this._mount) this._mount.dispatchEvent(new CustomEvent('nd-cookie-show'));
        return this;
      };
      Cookies.prototype.hide = function () { Tool.prototype.hide.call(this); return this; };
      Cookies.prototype.destroy = function () {
        if (this._mount) this._mount.dispatchEvent(new CustomEvent('nd-cookie-destroy'));
        Tool.prototype.destroy.call(this);
      };
      return new Cookies();
    });
  }

  function bootErudaInPage(cookieShell) {
    try {
      var nd_first = true;
      try { nd_first = !localStorage.getItem('eruda-entry-button'); } catch (e) {}
      window.eruda.init({ autoScale: true });
      cookieShell();
      var nd_h = document.getElementById('eruda');
      var nd_r = nd_h && (nd_h.shadowRoot || nd_h);
      if (nd_r) {
        var nd_c = nd_r.querySelector('.luna-tab-item[data-id=cookies]');
        var nd_k = nd_r.querySelector('.luna-tab-item[data-id=console]');
        if (nd_c && nd_k && nd_k.parentNode) nd_k.parentNode.insertBefore(nd_c, nd_k);
      }
      var nd_eb = window.eruda.get('entryBtn');
      if (nd_eb) {
        nd_eb._isOutOfRange = function (p) {
          p = p || this.config.get('pos');
          var el = this._$el && this._$el.get(0);
          var w = (el && el.offsetWidth) || 40;
          return p.x > window.innerWidth - w || p.x < 0 || p.y < 0 || p.y > window.innerHeight - w;
        };
        nd_eb._getDefPos = function () {
          var el = this._$el && this._$el.get(0);
          var w = (el && el.offsetWidth) || 40;
          return { x: 12, y: Math.max(0, window.innerHeight - w - 12) };
        };
        if (nd_first) {
          var nd_moved = false;
          var nd_el = nd_eb._$el && nd_eb._$el.get(0);
          if (nd_el) {
            var markMoved = function () { nd_moved = true; };
            nd_el.addEventListener('touchstart', markMoved, { once: true, passive: true });
            nd_el.addEventListener('mousedown', markMoved, { once: true, passive: true });
          }
          var syncDefPos = function () {
            if (!nd_moved && nd_eb.config) nd_eb.setPos(nd_eb._getDefPos());
          };
          syncDefPos();
          if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', syncDefPos, { once: true });
          }
          window.addEventListener('load', syncDefPos, { once: true });
        }
      }
    } catch (e) {
      document.documentElement.setAttribute('data-nd-err', String(e));
    }
  }

  // 在内容世界将 Cookies UI 挂载到 closed Shadow DOM，隔离页面脚本访问
  function mountCookiePanel() {
    var host = document.getElementById('eruda');
    var erudaRoot = host && (host.shadowRoot || host);
    if (!erudaRoot) return;
    var mount = erudaRoot.querySelector('[data-nd-cookie-mount]');
    if (!mount || mount.shadowRoot) return;
    var shadow;
    try { shadow = rawAttachShadow.call(mount, { mode: 'closed' }); }
    catch (e) { return; }

    var themeStyle = document.createElement('style');
    themeStyle.textContent =
      '.eruda-container{--nd-fg:#333;--nd-fg-muted:#666;--nd-fg-subtle:#777;--nd-fg-empty:#999;--nd-bg:#fff;--nd-darker-bg:#e8e8e8;--nd-border:#ccc;--nd-btn-border:#bbb;--nd-link:#0a58ca}' +
      '.eruda-container.eruda-dark{--nd-fg:#e5e5e5;--nd-fg-muted:#e5e5e5;--nd-fg-subtle:#aaa;--nd-fg-empty:#999;--nd-bg:#242424;--nd-darker-bg:#333;--nd-border:#555;--nd-btn-border:#555;--nd-link:#8ab4f8}';
    erudaRoot.appendChild(themeStyle);

    var panelStyle = document.createElement('style');
    panelStyle.textContent =
      ':host{display:block;padding:8px;font-size:13px;color:var(--nd-fg,#333)}' +
      ':host,:host *{-webkit-user-select:text!important;user-select:text!important;-webkit-touch-callout:default!important}' +
      'button,button *{-webkit-user-select:none!important;user-select:none!important}';
    shadow.appendChild(panelStyle);

    shadow.addEventListener('contextmenu', function (ev) {
      var t = ev.target;
      if (t && t.closest && t.closest('button')) return;
      ev.stopPropagation();
    }, true);

    var view = createCookieView(shadow, shadow, null);
    mount.addEventListener('nd-cookie-show', function () { view.load(false); });
    mount.addEventListener('nd-cookie-destroy', function () {
      view.destroy();
      themeStyle.remove();
    });
  }

  // 设置页里分区标题 / 下拉选项是“配置值”，不能改源码字符串；渲染后只改显示文字（textContent），不碰 value
  var ZH_TEXT = {
    'Console': '控制台', 'Elements': '元素', 'Resources': '资源', 'Sources': '源码',
    'System preference': '跟随系统', 'Light': '浅色', 'Dark': '深色', 'infinite': '不限制'
  };
  function zhRuntime() {
    var host = document.getElementById('eruda');
    var root = host && (host.shadowRoot || host);
    if (!root) return;
    // 设置页由 luna-setting 组件渲染；只在其内部、且只改文字与映射表完全相等的叶子节点，不碰日志和页面内容
    root.querySelectorAll('.luna-setting').forEach(function (scope) {
      scope.querySelectorAll('*').forEach(function (n) {
        if (n.children.length !== 0) return;
        var t = (n.textContent || '').trim();
        if (ZH_TEXT.hasOwnProperty(t)) {
          // option 未显式指定 value 时，改文字会连带改配置值；先固定原值
          if (n.tagName === 'OPTION') n.value = n.value;
          n.textContent = ZH_TEXT[t];
        }
      });
    });
  }
  function watchZh() {
    var host = document.getElementById('eruda');
    var root = host && (host.shadowRoot || host);
    if (!root) return;
    // 仅监听设置面板容器，避免高频 console/network 更新引发无谓全树扫描
    var target = root.querySelector('.eruda-settings') || root;
    var busy = false;
    new MutationObserver(function () {
      if (busy) return;
      busy = true;
      setTimeout(function () { busy = false; try { zhRuntime(); } catch (e) {} }, 60);
    }).observe(target, { childList: true, subtree: true });
    zhRuntime();
  }

  function enableTextCopy() {
    var host = document.getElementById('eruda');
    var root = host && (host.shadowRoot || host);
    if (!root || root.querySelector('[data-nd-text-copy]')) return;
    var style = document.createElement('style');
    style.setAttribute('data-nd-text-copy', '1');
    style.textContent =
      '.eruda-container .eruda-dev-tools,.eruda-container .eruda-dev-tools *{-webkit-user-select:text!important;user-select:text!important;-webkit-touch-callout:default!important}' +
      '.eruda-container .eruda-tab,.eruda-container .eruda-tab *,.eruda-container .eruda-dev-tools button,.eruda-container .eruda-dev-tools button *,.eruda-container .eruda-dev-tools select,.eruda-container .eruda-dev-tools input[type=range],.eruda-container .eruda-dev-tools input[type=checkbox],.eruda-container .eruda-dev-tools input[type=radio],.eruda-container .eruda-dev-tools [role=button],.eruda-container .eruda-dev-tools [role=button] *,.eruda-container .eruda-dev-tools [role=slider],.eruda-container .eruda-dev-tools [class*=eruda-icon],.eruda-container .eruda-dev-tools [class*=luna-][class*=icon],.eruda-container .eruda-resizer{-webkit-user-select:none!important;user-select:none!important}';
    root.appendChild(style);
    // Eruda 拦截 contextmenu 会阻止 iOS 原生复制菜单；只在面板的非控件文字区阻断该拦截，不 preventDefault。
    root.addEventListener('contextmenu', function (ev) {
      var t = ev.target;
      if (!t || !t.closest || !t.closest('.eruda-dev-tools')) return;
      if (t.closest('[data-nd-cookie-mount],button,input,textarea,select,[contenteditable=true],[role=button],[role=slider],.eruda-tab,.eruda-resizer')) return;
      ev.stopPropagation();
    }, true);
  }

  var src = '';
  var srcErr = '';
  try {
    src = await GM.getResourceText('eruda');
    if (!src || src.length < 10000) {
      srcErr = 'Eruda 资源为空(' + (src ? src.length : 0) + ')';
      src = '';
    }
  } catch (e) {
    srcErr = String(e && e.message || e);
  }

  var inited = false;
  var usingFallback = false;
  function initEruda() {
    if (inited) return;
    if (document.getElementById('eruda')) { inited = true; return; }
    if (!src) {
      usingFallback = true;
      inited = true;
      initFallbackPanel('Eruda 资源加载失败：' + srcErr);
      return;
    }
    de.removeAttribute('data-nd-err');
    var injected = inPage(zhSrc(src)) && inPage('(' + bootErudaInPage.toString() + ')(' + cookieShellPlugin.toString() + ');');
    var err = de.getAttribute('data-nd-err');
    if (err) de.removeAttribute('data-nd-err');
    if (injected && !err && document.getElementById('eruda')) {
      inited = true;
      mountCookiePanel();
      watchZh();
      enableTextCopy();
    } else {
      usingFallback = true;
      inited = true;
      initFallbackPanel(err ? ('主世界初始化受限：' + err) : '页面 CSP / Trusted Types 拦截了内联脚本');
    }
  }

  // Eruda 的容器使用 documentElement，资源准备好后即可初始化
  initEruda();

  // Safari 扩展菜单：直接打开或关闭开发者工具面板（自动适配完整模式与 CSP 降级模式）
  function show() {
    initEruda();
    if (usingFallback && fallbackCtrl) fallbackCtrl.show();
    else inPage('try{window.eruda.show();}catch(e){}');
  }
  function hide() {
    if (usingFallback && fallbackCtrl) fallbackCtrl.hide();
    else inPage('try{window.eruda.hide();}catch(e){}');
  }
  try {
    GM.registerMenuCommand('打开开发者工具', show);
    GM.registerMenuCommand('关闭开发者工具面板', hide);
  } catch (e) {}
})();
