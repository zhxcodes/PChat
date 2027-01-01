// static/js/changelog.js
// ============================================================
// 站内「更新日志」弹窗（1.2.2 起统一入口）
// ------------------------------------------------------------
// 聊天页（登录页 / 设置 → 关于项目 / 命令面板）、/studio、/account 共用：
//   1. 按 window.APP_VERSION 读取 /update_log/<major>.X/<major>.<minor>.md；
//   2. 取不到回退 /CHANGELOG.md；
//   3. marked 解析（未加载时退回 <pre> 纯文本）+ DOMPurify 清洗；
//   4. 第一个 h2（最新版本）保持展开，其余版本折叠进 <details>。
// 依赖：modal.js 的 createModal()；页面需先加载 marked.min.js / purify.min.js。
// 注意：本文件不依赖 features.js / app.js，独立页面（账户、外观中心）也能直接用。
// ============================================================
(function () {
    'use strict';

    function escapeText(value) {
        return String(value === null || value === undefined ? '' : value).replace(/[&<>]/g, function (m) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m] || m;
        });
    }

    // 读取更新日志 Markdown。日志结构是「大版本文件夹 / 小版本文件」：
    //   1.0.1 → /update_log/1.X/1.0.md
    // 版本号取自 window.APP_VERSION，取不到再退回根入口 /CHANGELOG.md，
    // 因此发新小版本（1.1）或新大版本（2.0）都不需要改这里。
    async function fetchMarkdown() {
        var parts = String(window.APP_VERSION || '').split('.');
        var urls = [];
        if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
            urls.push('/update_log/' + parts[0] + '.X/' + parts[0] + '.' + parts[1] + '.md');
        }
        urls.push('/CHANGELOG.md');

        var lastErr = null;
        for (var i = 0; i < urls.length; i++) {
            try {
                var res = await fetch(urls[i], { cache: 'no-cache' });
                if (res.ok) return await res.text();
                lastErr = new Error('HTTP ' + res.status);
            } catch (e) {
                lastErr = e;
            }
        }
        throw lastErr || new Error('更新日志不可用');
    }

    // 更新日志折叠：保留第一个版本（第一个 h2 及其后内容），其余收进 <details>
    // 只搬运已 sanitize 过的节点，不拼接 HTML 字符串
    function collapseOldVersions(root) {
        var versions = root.querySelectorAll('h2');
        if (versions.length < 2) return;

        var details = document.createElement('details');
        details.className = 'changelog-archive';
        var summary = document.createElement('summary');
        summary.textContent = '查看历史版本';
        details.appendChild(summary);

        // 从第二个版本标题开始，后面所有节点整体移入折叠面板
        var moved = [];
        var node = versions[1];
        while (node) {
            moved.push(node);
            node = node.nextSibling;
        }
        for (var i = 0; i < moved.length; i++) details.appendChild(moved[i]);
        root.appendChild(details);
    }

    function renderInto(content, md) {
        var html;
        if (window.marked && typeof window.marked.parse === 'function') {
            html = window.marked.parse(md);
        } else {
            html = '<pre>' + escapeText(md) + '</pre>';
        }
        if (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function') {
            html = window.DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
        }
        content.innerHTML = html;
        collapseOldVersions(content);
    }

    async function open() {
        if (typeof createModal !== 'function' || typeof closeModalElement !== 'function') {
            window.open('/CHANGELOG.md', '_blank', 'noopener');
            return null;
        }
        var modal = createModal();
        var overlay = modal.overlay;
        var container = modal.container;
        container.style.maxWidth = '640px';
        container.style.width = '92%';
        container.innerHTML = [
            '<div class="modal-header">',
            '<h2><i class="fas fa-book" aria-hidden="true"></i> 更新日志</h2>',
            '<button type="button" class="close-btn" data-changelog-close aria-label="关闭">&times;</button>',
            '</div>',
            '<div class="modal-body">',
            '<div class="changelog-content">',
            '<div class="changelog-empty"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> 加载中…</div>',
            '</div>',
            '</div>',
            '<div class="changelog-footer">',
            '<a class="btn-secondary" href="https://bypc.us.ci/docs/" target="_blank" rel="noopener">',
            '<i class="fas fa-book-open" aria-hidden="true"></i> 使用手册',
            '</a>',
            '</div>'
        ].join('');

        var content = container.querySelector('.changelog-content');
        var close = function () { closeModalElement(overlay); };
        container.querySelector('[data-changelog-close]').addEventListener('click', close);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });

        try {
            var md = await fetchMarkdown();
            renderInto(content, md);
        } catch (e) {
            content.innerHTML = '<div class="changelog-empty">暂无更新日志</div>';
        }
        return overlay;
    }

    window.PChatChangelog = {
        open: open,
        fetchMarkdown: fetchMarkdown,
        renderInto: renderInto,
        collapseOldVersions: collapseOldVersions
    };
})();
