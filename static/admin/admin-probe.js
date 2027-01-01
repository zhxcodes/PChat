// static/admin/admin-probe.js
// ============================================================
// 1.2.1 管理后台「一键检测」：运行环境绑定探测 + 全量功能开关就绪度
// ------------------------------------------------------------
// 数据来自 GET /api/admin/system?probe=1（functions/api/admin/system.js）：
//   bindings：D1 / KV×2 / Vectorize / Workers AI / Analytics Engine 逐项探测；
//   features：全部功能开关的 开/关 + 运行时就绪度（就绪 = 打开后真正能用）。
// 本文件只负责请求与渲染；中文名与描述沿用 admin.js 的 SETTING_LABELS（key 对应）。
// 对外：window.AdminProbe.run(adminFetch) / window.AdminProbe.render(data, labels)
// ============================================================
(function () {
    'use strict';

    function esc(s) {
        return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (m) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[m]));
    }

    function pill(level, text) {
        return '<span class="status-pill ' + level + '">' + esc(text) + '</span>';
    }

    function row(label, pills, note) {
        return '<div class="status-item probe-row"><span class="probe-label">' + esc(label)
            + '<span class="probe-pills">' + pills.join('') + '</span></span>'
            + (note ? '<span class="probe-note">' + esc(note) + '</span>' : '<span class="probe-note"></span>')
            + '</div>';
    }

    // 绑定探测结果的展示判定
    function bindingView(b) {
        if (b.bound && b.ok) return { level: 'ok', text: '可用' };
        if (b.bound && !b.ok) return { level: 'bad', text: '绑定但不可用' };
        if (!b.bound && b.optional) return { level: 'warn', text: '未绑定（可降级）' };
        return { level: 'bad', text: '未绑定' };
    }

    // 功能开关结果的展示判定
    function featureView(f) {
        if (!f.enabled) return { level: 'off', text: '已关闭' };
        return f.ready ? { level: 'ok', text: '已开启 · 就绪' } : { level: 'bad', text: '已开启 · 未就绪' };
    }

    const BINDING_LABELS = {
        d1: 'D1 数据库（DB）',
        kv_chat_history: 'KV 命名空间 CHAT_HISTORY',
        kv_prompts: 'KV 命名空间 PROMPTS_KV',
        vectorize: 'Vectorize 索引（VECTORIZE）',
        workers_ai: 'Workers AI（AI）',
        analytics_engine: 'Analytics Engine（AE）',
    };

    function render(data, labels) {
        const box = document.getElementById('probeResult');
        if (!box) return;
        if (!data || (!data.bindings && !data.features)) {
            box.innerHTML = '<div class="empty">探测结果为空（后端未返回 bindings / features）</div>';
            return;
        }
        const L = labels || {};
        const parts = [];

        // 1) 运行环境绑定
        let bindRows = '';
        for (const key of Object.keys(BINDING_LABELS)) {
            const b = data.bindings && data.bindings[key];
            if (!b) continue;
            const v = bindingView(b);
            bindRows += row(BINDING_LABELS[key], [pill(v.level, v.text)], b.detail || '');
        }
        parts.push('<div class="probe-section"><div class="probe-title">运行环境绑定（实时探测）</div>' + bindRows + '</div>');

        // 2) 功能开关就绪度
        const feats = Array.isArray(data.features) ? data.features : [];
        let okCount = 0, offCount = 0, badList = [];
        let featRows = '';
        for (const f of feats) {
            const label = L[f.key] ? L[f.key].name : f.key;
            const v = featureView(f);
            if (v.level === 'ok') okCount += 1;
            if (v.level === 'off') offCount += 1;
            if (v.level === 'bad') badList.push(label);
            const note = f.note || (L[f.key] ? L[f.key].desc : '');
            featRows += row(label, [pill(v.level, v.text)], note);
        }
        const summary = feats.length
            ? '开启且就绪 ' + okCount + ' 项 · 已关闭 ' + offCount + ' 项' + (badList.length ? ' · <strong>未就绪 ' + badList.length + ' 项</strong>' : '')
            : '';
        parts.push('<div class="probe-section"><div class="probe-title">功能开关就绪度'
            + (summary ? '<span class="probe-summary">' + summary + '</span>' : '')
            + '</div>' + featRows + '</div>');

        const at = data.probe_at ? new Date(data.probe_at) : null;
        const atText = at && !isNaN(at.getTime())
            ? '检测时间：' + at.toLocaleTimeString('zh-CN', { hour12: false })
            : '';
        parts.push('<div class="probe-at">' + esc(atText) + '（探测包含 KV 临时键写入与一次嵌入调用，约数百毫秒）</div>');

        box.innerHTML = parts.join('');
    }

    async function run(adminFetch) {
        const box = document.getElementById('probeResult');
        if (box) box.innerHTML = '<div class="empty">正在检测（D1 / KV / Vectorize / Workers AI / Analytics Engine 与全部功能开关）…</div>';
        const res = await adminFetch('/api/admin/system?probe=1');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '运行环境检测失败（HTTP ' + res.status + '）');
        // 线上 functions 还是旧版时不会带 probe 字段：当作失败抛出（由 admin.js 弹窗说明），避免静默无反应
        if (!data.bindings || !Array.isArray(data.features)) {
            throw new Error('后端未返回检测数据：线上 functions 还是旧版本（没有 probe 接口）。请确认 functions/ 已随本次发布部署（GitHub Actions 部署会自动带上），稍后重试');
        }
        return data;
    }

    window.AdminProbe = { run, render };
})();
