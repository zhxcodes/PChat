// static/js/modal.js
// ========================================
// 统一拟态框（替代 alert/confirm/prompt）
// 打开/关闭由 .modal.active 类驱动 CSS 过渡动画（见 theme.css 第十轮）
// ========================================

// ===== 全局模态框开关助手（供全站复用） =====
window.showModal = function (modal) {
    if (!modal) return;
    modal.classList.add('active');
};

window.hideModal = function (modal) {
    if (!modal) return;
    modal.classList.remove('active');
};

// ===== 模态框顶部头像预览（src 为空时显示默认图标；加载失败回退图标） =====
window.setModalAvatar = function (previewEl, src, fallbackIcon = 'fa-user') {
    if (!previewEl) return;
    const path = normalizeAvatarPath(src);
    if (!path) {
        previewEl.innerHTML = `<i class="fas ${fallbackIcon}"></i>`;
        return;
    }
    previewEl.innerHTML = '';
    const img = document.createElement('img');
    img.src = path;
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = () => {
        previewEl.innerHTML = `<i class="fas ${fallbackIcon}"></i>`;
    };
    previewEl.appendChild(img);
};

// 头像路径归一化：相对路径统一转为根路径（管理页在 /admin/ 下也能正确加载）
function normalizeAvatarPath(src) {
    if (!src) return '';
    const s = String(src).trim();
    if (!s) return '';
    if (/^(https?:)?\/\//i.test(s) || s.startsWith('/') || s.startsWith('data:')) return s;
    return '/' + s;
}

// ===== 无障碍焦点管理（1.0.3） =====
// - 弹窗内 Tab / Shift+Tab 循环，不会跑到背后的页面上
// - Esc 等价于点关闭按钮（走各弹窗自己的关闭逻辑，Promise 也能正常 resolve）
// - 关闭后把焦点还给打开弹窗的元素
// - 容器带 role="dialog" + aria-modal="true" + aria-labelledby（取第一个标题）
// 注意：只在 CSS 里 .modal 可见（.active）时才拦截键盘，避免隐藏弹窗吃掉按键。
const MODAL_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let modalTitleSeq = 0;

function modalFocusable(container) {
    if (!container) return [];
    return Array.prototype.slice.call(container.querySelectorAll(MODAL_FOCUSABLE)).filter((el) => {
        if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
        // offsetParent 为 null 视为不可见（fixed 定位元素也返回 null，但弹窗内没有 fixed 控件）
        if (el.offsetParent === null && el !== document.activeElement) return false;
        return true;
    });
}

// 创建模态框 DOM
function createModal() {
    const overlay = document.createElement('div');
    overlay.className = 'modal';

    const container = document.createElement('div');
    container.className = 'modal-content';
    container.style.maxWidth = '420px';
    container.style.width = '90%';
    container.style.padding = '0';
    container.setAttribute('role', 'dialog');
    container.setAttribute('aria-modal', 'true');
    container.setAttribute('tabindex', '-1'); // 没有可聚焦控件时也能把焦点收进弹窗

    overlay.appendChild(container);
    document.body.appendChild(overlay);

    // 记录打开前的焦点，关闭后归还（键盘 / 读屏用户能回到触发位置）
    const opener = document.activeElement;
    overlay.__prevFocus = (opener && opener !== document.body && typeof opener.focus === 'function') ? opener : null;

    overlay.addEventListener('keydown', (e) => {
        if (!overlay.classList.contains('active')) return;
        if (e.key === 'Escape') {
            // 自己处理并阻止冒泡：否则 app.js 的全局 Esc 只做 hideModal，Promise 不会 resolve
            e.preventDefault();
            e.stopPropagation();
            const btn = container.querySelector('.close-btn');
            if (btn) btn.click();
            else closeModalElement(overlay);
            return;
        }
        if (e.key !== 'Tab') return;
        const items = modalFocusable(container);
        if (items.length === 0) {
            e.preventDefault();
            container.focus();
            return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        const inside = container.contains(active);
        if (e.shiftKey) {
            if (!inside || active === first || active === container) {
                e.preventDefault();
                last.focus();
            }
        } else if (!inside || active === last) {
            e.preventDefault();
            first.focus();
        }
    });

    // 下一帧加 active，触发淡入 + 弹出动画
    requestAnimationFrame(() => {
        overlay.classList.add('active');
        // 读屏标题：取弹窗内第一个 h2/h3，绑定为 aria-labelledby（调用方设了 aria-label 就不覆盖）
        if (!container.hasAttribute('aria-label') && !container.hasAttribute('aria-labelledby')) {
            const heading = container.querySelector('h2, h3');
            if (heading) {
                if (!heading.id) heading.id = 'modal-title-' + (++modalTitleSeq);
                container.setAttribute('aria-labelledby', heading.id);
            }
        }
        // 初始焦点：优先 data-autofocus → 主按钮 → 第一个可聚焦项 → 容器本身
        // 用 rAF 而不是同步，是为了让调用方先把 innerHTML 填好
        if (!container.contains(document.activeElement)) {
            const target = container.querySelector('[data-autofocus]') ||
                container.querySelector('.btn-accent, .btn-primary') ||
                modalFocusable(container)[0] || container;
            try { target.focus(); } catch (e) { /* 忽略 */ }
        }
    });
    return { overlay, container };
}

function closeModalElement(overlay) {
    if (!overlay) return;
    overlay.classList.remove('active');
    const prev = overlay.__prevFocus;
    setTimeout(() => {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        // 焦点归还：只有原元素还在文档里才恢复，避免把焦点丢给已删除的按钮
        if (prev && document.contains(prev)) {
            try { prev.focus(); } catch (e) { /* 忽略 */ }
        }
    }, 280);
}

// ===== Alert =====
window.showAlert = function(message, title = '提示') {
    return new Promise((resolve) => {
        const { overlay, container } = createModal();

        container.innerHTML = `
            <div class="modal-header">
                <h2>${escapeHtml(title)}</h2>
                <button type="button" class="close-btn" id="alert-close" aria-label="关闭">&times;</button>
            </div>
            <div class="modal-body">
                <p style="margin: 0; line-height: 1.6;">${escapeHtml(message)}</p>
                <div class="form-actions" style="margin-top: 20px;">
                    <button class="btn-accent block" id="alert-confirm">确定</button>
                </div>
            </div>
        `;

        const close = () => {
            closeModalElement(overlay);
            resolve(true);
        };

        container.querySelector('#alert-close').addEventListener('click', close);
        container.querySelector('#alert-confirm').addEventListener('click', close);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) close();
        });
    });
};

// ===== Confirm =====
window.showConfirm = function(message, title = '确认', confirmText = '确定', cancelText = '取消') {
    return new Promise((resolve) => {
        const { overlay, container } = createModal();

        container.innerHTML = `
            <div class="modal-header">
                <h2>${escapeHtml(title)}</h2>
                <button type="button" class="close-btn" id="confirm-close" aria-label="关闭">&times;</button>
            </div>
            <div class="modal-body">
                <p style="margin: 0; line-height: 1.6;">${escapeHtml(message)}</p>
                <div class="form-actions" style="margin-top: 20px;">
                    <button class="btn-secondary" id="confirm-cancel">${escapeHtml(cancelText)}</button>
                    <button class="btn-accent" id="confirm-ok">${escapeHtml(confirmText)}</button>
                </div>
            </div>
        `;

        const close = (result) => {
            closeModalElement(overlay);
            resolve(result);
        };

        container.querySelector('#confirm-close').addEventListener('click', () => close(false));
        container.querySelector('#confirm-cancel').addEventListener('click', () => close(false));
        container.querySelector('#confirm-ok').addEventListener('click', () => close(true));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) close(false);
        });
    });
};

// ===== Prompt =====
window.showPrompt = function(message, defaultValue = '', title = '输入') {
    return new Promise((resolve) => {
        const { overlay, container } = createModal();

        container.innerHTML = `
            <div class="modal-header">
                <h2>${escapeHtml(title)}</h2>
                <button type="button" class="close-btn" id="prompt-close" aria-label="关闭">&times;</button>
            </div>
            <div class="modal-body">
                <p style="margin: 0 0 12px 0; line-height: 1.6;">${escapeHtml(message)}</p>
                <input type="text" id="prompt-input" data-autofocus value="${escapeHtml(defaultValue)}" style="width:100%; padding:10px 14px; background:var(--card-bg); border:1px solid var(--border-color); border-radius:20px; color:var(--text-primary); font-size:0.95rem; outline:none; box-sizing:border-box;">
                <div class="form-actions" style="margin-top: 16px;">
                    <button class="btn-secondary" id="prompt-cancel">取消</button>
                    <button class="btn-accent" id="prompt-ok">确定</button>
                </div>
            </div>
        `;

        const input = container.querySelector('#prompt-input');
        const close = (result) => {
            closeModalElement(overlay);
            resolve(result);
        };

        container.querySelector('#prompt-close').addEventListener('click', () => close(null));
        container.querySelector('#prompt-cancel').addEventListener('click', () => close(null));
        container.querySelector('#prompt-ok').addEventListener('click', () => close(input.value.trim()));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) close(null);
        });
        input.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') close(input.value.trim());
        });

        setTimeout(() => input.focus(), 180);
    });
};

// ===== 工具函数 =====
function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"]/g, function(m) {
        const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
        return map[m] || m;
    });
}

// ===== 全局替换（可选） =====
// 取消注释以下代码可全局替换原生 alert/confirm/prompt
// window.alert = window.showAlert;
// window.confirm = window.showConfirm;
// window.prompt = window.showPrompt;
