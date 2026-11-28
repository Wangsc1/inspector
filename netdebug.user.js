// ==UserScript==
// @name         开发者工具 (Eruda)
// @namespace    openbear.netdebug
// @version      2.9.5
// @description  Safari 轻量开发者工具（不等同 Chrome DevTools）：Cookies / Console / Elements / Network / Resources / Sources / Info / Snippets
// @match        *://*/*
// @run-at       document-start
// @inject-into  content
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

// 注：Scripting 的 Safari 扩展运行时中，@resource 拉取与 GM.cookie 均受 @connect 约束，故保留 @connect *。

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

  function toast(t) {
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:50%;top:60px;transform:translateX(-50%);background:#000c;color:#fff;padding:8px 14px;border-radius:8px;z-index:2147483647;font:13px -apple-system;max-width:90vw;word-break:break-all';
    d.textContent = t;
    (document.body || de).appendChild(d);
    setTimeout(function () { d.remove(); }, 3500);
  }

  // 在页面主世界执行代码（Eruda 需要钩住页面自己的 fetch/XHR/console）
  function inPage(code) {
    var s = document.createElement('script');
    s.textContent = code;
    (document.head || de).appendChild(s);
    s.remove();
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

  var src;
  try {
    src = await GM.getResourceText('eruda');
    if (!src || src.length < 10000) throw new Error('Eruda 资源为空(' + (src ? src.length : 0) + ')，请删除脚本后重新安装以拉取 @resource');
  } catch (e) {
    var fail = function () { toast('开发者工具加载失败: ' + (e && e.message || e)); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fail, { once: true }); else fail();
    return;
  }

  inPage(zhSrc(src));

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

    var cur = [];
    function copy(t, done) {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;font-size:16px';
      shadow.appendChild(ta);
      var stopCopyEvent = function (ev) { ev.stopImmediatePropagation(); };
      window.addEventListener('copy', stopCopyEvent, true);
      var ok = false;
      try {
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, t.length);
        ok = document.execCommand('copy');
      } catch (e) {}
      window.removeEventListener('copy', stopCopyEvent, true);
      ta.remove();
      if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(function () { done(true); }, function () { done(false); });
        return;
      }
      done(ok);
    }

    function mk(tag, css, txt) {
      var d = document.createElement(tag);
      if (css) d.style.cssText = css;
      if (txt != null) d.textContent = txt;
      return d;
    }
    function btn(txt, fn) {
      var b = mk('button', 'background:var(--nd-darker-bg,#e8e8e8);color:var(--nd-fg,#222);border:1px solid var(--nd-btn-border,#bbb);border-radius:6px;padding:6px 10px;margin:2px 4px 2px 0;font-size:13px', txt);
      b.addEventListener('click', function (ev) {
        if (ev && ev.isTrusted === false) return;
        fn();
      });
      return b;
    }

    var msg = mk('div', 'color:var(--nd-fg-muted,#666);margin:4px 0;word-break:break-all');
    var tools = mk('div', 'margin-bottom:6px');
    var list = mk('div');
    function flash(t) { msg.textContent = t; }
    function doCopy(t) {
      if (!t) { flash('没有可复制的 Cookie'); return; }
      copy(t, function (ok) {
        flash(ok ? '已复制 (' + t.length + ' 字符)' : '复制失败：浏览器未允许写入剪贴板');
      });
    }

    function draw(res) {
      list.innerHTML = '';
      var cs = res.cookies || [];
      if (res.ok) flash('共 ' + cs.length + ' 条：GM.cookie ' + res.gm + ' 条' + (res.extra ? ' + document.cookie 补充 ' + res.extra + ' 条' : ''));
      else flash('主查询失败：' + res.error + '；已显示补查及网页可见结果，共 ' + cs.length + ' 条');
      var cfMsg = res.cfFound
        ? 'cf_clearance：已读取，可使用下方按钮复制'
        : (res.cfErrors && res.cfErrors.length
          ? 'cf_clearance：未读到，部分查询失败。不能据此判断 Cookie 是否存在。'
          : 'cf_clearance：已完成名称、网址、域名及当前存储补查，仍未读到。可能未生成或接口未暴露，不能由脚本生成。');
      list.appendChild(mk('div', 'margin:6px 0;padding:8px;border:1px solid var(--nd-btn-border,#bbb);border-radius:6px;word-break:break-all', cfMsg));
      cur = cs;
      if (!cs.length) {
        list.appendChild(mk('div', 'color:var(--nd-fg-empty,#999);padding:12px 0', '(无 Cookie)'));
        return;
      }
      cs.forEach(function (c) {
        var box = mk('div', 'border:1px solid var(--nd-border,#ccc);border-radius:6px;padding:8px;margin:6px 0;background:var(--nd-bg,#fff)');
        box.appendChild(mk('div', 'font-weight:600;word-break:break-all', c.name));
        box.appendChild(mk('div', 'font-family:Menlo,monospace;word-break:break-all;margin:4px 0;color:var(--nd-link,#0a58ca)', String(c.value)));
        var attrs = [];
        Object.keys(c).forEach(function (k) {
          if (k === 'name' || k === 'value') return;
          var v = c[k];
          if (v === true) attrs.push(k);
          else if (v === false || v == null || v === '') return;
          else attrs.push(k + '=' + v);
        });
        if (attrs.length) box.appendChild(mk('div', 'color:var(--nd-fg-subtle,#777);font-size:12px;word-break:break-all', attrs.join(' | ')));
        box.appendChild(btn('复制 name=value', function () { doCopy(c.name + '=' + c.value); }));
        box.appendChild(btn('仅复制值', function () { doCopy(String(c.value)); }));
        list.appendChild(box);
      });
    }

    var loading = false;
    var latestReqId = 0;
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

    tools.appendChild(btn('刷新', function () { load(true); }));
    tools.appendChild(btn('复制全部(请求头)', function () { doCopy(buildCookieHeader(cur)); }));
    tools.appendChild(btn('复制JSON', function () { doCopy(JSON.stringify(cur, null, 2)); }));
    shadow.appendChild(tools);
    shadow.appendChild(msg);
    shadow.appendChild(list);

    mount.addEventListener('nd-cookie-show', function () { load(false); });
    mount.addEventListener('nd-cookie-destroy', function () {
      latestReqId++;
      loading = false;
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

  var inited = false;
  function initEruda() {
    if (inited) return;
    if (document.getElementById('eruda')) { inited = true; return; }
    de.removeAttribute('data-nd-err');
    inPage('(' + bootErudaInPage.toString() + ')(' + cookieShellPlugin.toString() + ');');
    var err = de.getAttribute('data-nd-err');
    if (err) {
      de.removeAttribute('data-nd-err');
      toast('开发者工具启动失败: ' + err);
      return;
    }
    if (!document.getElementById('eruda')) {
      toast('开发者工具未能显示（页面 CSP 可能拦截了内联脚本）');
    } else {
      inited = true;
      mountCookiePanel();
      watchZh();
      enableTextCopy();
    }
  }

  // Eruda 的容器使用 documentElement，资源准备好后即可初始化
  initEruda();

  // Safari 扩展菜单：直接打开完整开发者工具面板
  function show() {
    initEruda();
    inPage('try{window.eruda.show();}catch(e){}');
  }
  try {
    GM.registerMenuCommand('打开开发者工具', show);
    GM.registerMenuCommand('关闭开发者工具面板', function () { inPage('try{window.eruda.hide();}catch(e){}'); });
  } catch (e) {}
})();
