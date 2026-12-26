// static/js/theme.js
// ========================================
// 主题初始化（默认明亮，优先本地存储）
// 说明（P2-11）：本文件只服务管理后台等「没有 app.js」的页面，内部函数改名为 applyTheme，
// 不再与 app.js 的全局 setTheme 同名 —— 同名函数靠加载顺序决定行为，是历史遗留的隐患。
// 如果当前页面已经有全局 setTheme（聊天页），优先复用它，保证两处行为一致。
// ========================================
document.addEventListener('DOMContentLoaded', () => {
    const themeBtns = document.querySelectorAll('.theme-btn');
    const html = document.documentElement;
    const savedTheme = localStorage.getItem('theme') || 'light';

    function applyTheme(theme) {
        // 聊天页的 setTheme 带过渡动画与图标切换，存在时直接复用
        if (typeof window.setTheme === 'function' && window.setTheme !== applyTheme) {
            try { window.setTheme(theme); return; } catch (e) { /* 回退到本地实现 */ }
        }
        if (theme === 'system') {
            html.removeAttribute('data-theme');
        } else {
            html.setAttribute('data-theme', theme);
        }
        localStorage.setItem('theme', theme);
        // 图标随主题切换
        if (window.updateFavicon) window.updateFavicon();
    }

    function updateActiveButton(theme) {
        themeBtns.forEach(btn => {
            if (btn.dataset.theme === theme) btn.classList.add('active');
            else btn.classList.remove('active');
        });
    }

    applyTheme(savedTheme);
    updateActiveButton(savedTheme);

    themeBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const theme = btn.dataset.theme;
            applyTheme(theme);
            updateActiveButton(theme);
        });
    });

    // 系统主题变化时自动同步（仅当选择 system）
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (localStorage.getItem('theme') === 'system') {
            html.removeAttribute('data-theme');
        }
    });
});
