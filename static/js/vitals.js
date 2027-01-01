// static/js/vitals.js
// ============================================================
// 前端核心性能指标采集（1.1.0，无第三方依赖）
// ------------------------------------------------------------
// 采集 TTFB / FCP / LCP / CLS / INP，页面隐藏或卸载时用 sendBeacon 上报一次到
// POST /api/vitals（服务端写 Analytics Engine，见 functions/api/vitals.js）。
//
// 约定：
//   - 不依赖任何外部库（原生的 PerformanceObserver + PerformanceNavigationTiming）；
//   - 只上报「数字 + 页面分类枚举」，不带 URL / query / 账号信息；
//   - 任何异常都静默吞掉，绝不影响页面功能；
//   - 本地开发（localhost / 127.0.0.1）不发送，避免刷脏数据；加 ?vitals=1 可在控制台看结果。
// ============================================================
(function () {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (!('PerformanceObserver' in window) || typeof performance === 'undefined') return;

    function pageKind() {
        try {
            var p = location.pathname;
            if (p.indexOf('/docs') === 0) return 'docs';
            if (p.indexOf('/admin') === 0) return 'admin';
            if (p === '/studio' || p === '/studio.html') return 'studio';
            if (p === '/account' || p === '/account.html') return 'account';
            if (p === '/role' || p === '/role.html') return 'role';
            if (p === '/' || p === '/index.html') return 'chat';
            return 'other';
        } catch (e) { return 'other'; }
    }

    var isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname || '');
    var debug = isLocal && /[?&]vitals=1\b/.test(location.search || '');
    var metrics = {};
    var sent = false;

    function put(name, value) {
        if (!isFinite(value) || value < 0) return;
        // 同一指标取最后一次观测值（LCP / INP 只会变大；CLS 需要累加，单独处理）
        if (name === 'cls') {
            // P2-2：CLS 必须保留浮点累加（原先每次取整会把 0.02 这类小偏移抹成 0），上报前再四舍五入到 3 位
            metrics.cls = (metrics.cls || 0) + value;
            return;
        }
        metrics[name] = value;
    }

    function observe(type, cb) {
        try {
            var po = new PerformanceObserver(function (list) {
                try { cb(list.getEntries()); } catch (e) { /* 忽略 */ }
            });
            var opts = { type: type, buffered: true };
            po.observe(opts);
            return po;
        } catch (e) {
            return null;
        }
    }

    // TTFB：导航计时（同源页面均可取）
    try {
        var nav = performance.getEntriesByType('navigation')[0];
        if (nav && typeof nav.responseStart === 'number' && nav.responseStart > 0) {
            put('ttfb', Math.round(nav.responseStart));
        }
    } catch (e) { /* 忽略 */ }

    // FCP / LCP
    observe('paint', function (entries) {
        for (var i = 0; i < entries.length; i++) {
            if (entries[i].name === 'first-contentful-paint') put('fcp', Math.round(entries[i].startTime));
        }
    });
    observe('largest-contentful-paint', function (entries) {
        var last = entries[entries.length - 1];
        if (last) put('lcp', Math.round(last.startTime));
    });

    // CLS：累计 layout-shift（排除用户输入后的偏移，与 web-vitals 口径一致）
    observe('layout-shift', function (entries) {
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (!e.hadRecentInput) put('cls', e.value || 0);
        }
    });

    // INP 口径（P2-2）：优先取事件处理时长（processingDuration），其次 presentationTime - startTime；
    // 老浏览器没这些字段时才回退 event.duration（它包含排队等交互延迟，数值偏高且与标准口径不一致）。
    function interactionMs(e) {
        if (!e) return null;
        if (typeof e.processingDuration === 'number' && isFinite(e.processingDuration)) return e.processingDuration;
        if (typeof e.presentationTime === 'number' && typeof e.startTime === 'number') {
            return e.presentationTime - e.startTime;
        }
        return typeof e.duration === 'number' ? e.duration : null;
    }

    // INP 近似：取本次页面生命周期内最慢的一次交互（first-input / event）
    observe('first-input', function (entries) {
        var ms = interactionMs(entries[0]);
        if (ms !== null) put('inp', Math.round(ms));
    });
    observe('event', function (entries) {
        // 只统计用户激活相关的交互事件，避免把鼠标移动算进来
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (e.interactionId) {
                var ms = interactionMs(e);
                if (ms !== null && ms > (metrics.inp || 0)) put('inp', Math.round(ms));
            }
        }
    });

    function snapshot() {
        var out = {};
        for (var k in metrics) {
            if (Object.prototype.hasOwnProperty.call(metrics, k)) out[k] = metrics[k];
        }
        // 上报时再对 CLS 取 3 位小数（与服务端 sanitizeVitals 口径一致）
        if (typeof out.cls === 'number') out.cls = Math.round(out.cls * 1000) / 1000;
        return out;
    }

    function send() {
        if (sent) return;
        sent = true;
        var payload = { page: pageKind(), metrics: snapshot() };
        if (Object.keys(payload.metrics).length === 0) return;
        if (debug) {
            try { console.log('[vitals]', JSON.stringify(payload)); } catch (e) { /* 忽略 */ }
        }
        if (isLocal) return; // 本地开发不上报
        var version = (window.APP_VERSION || '').slice(0, 16);
        payload.ver = version;
        try {
            var body = JSON.stringify(payload);
            if (navigator.sendBeacon) {
                var blob = new Blob([body], { type: 'application/json' });
                if (navigator.sendBeacon('/api/vitals', blob)) return;
            }
            // sendBeacon 不可用（或队列满）：keepalive fetch 兜底
            fetch('/api/vitals', {
                method: 'POST',
                keepalive: true,
                headers: { 'Content-Type': 'application/json' },
                body: body,
            }).catch(function () { /* 忽略 */ });
        } catch (e) { /* 忽略 */ }
    }

    // 页面隐藏（切标签 / 关闭）时上报；pagehide 兜底 bfcache 场景
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') send();
    });
    window.addEventListener('pagehide', send);
})();
