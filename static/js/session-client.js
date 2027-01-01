// static/js/session-client.js
// ============================================================
// 公共会话客户端（1.2.0）
// ------------------------------------------------------------
// 把「从 sessionStorage 读取 token + 带鉴权请求 + 401 清理会话跳登录页」
// 抽成公共模块，供聊天页 app.js 与 /account、/role 两个独立页面共用。
//
// 对外接口（挂在 window.SessionClient）：
//   getToken()                 读取当前 token
//   fetchWithAuth(url, opts)   自动附带 Authorization: Bearer；401 统一清理会话并跳登录页
//   ensureLogin()              新独立页入口守卫：无 token 时直接回登录页
//   toast(message, type)       轻量提示（成功 / 失败 / 信息）
//   runSave(button, task, opts) 表单保存反馈：按钮 loading 态 + 成功/失败提示 + 恢复按钮
//
// 兼容：聊天页原有全局函数 getAuthToken / fetchWithAuth 仍保留（内部转调本模块），
// 不改变 app.js 现有对外函数名与行为。
// ============================================================
(function () {
    'use strict';

    function getToken() {
        try { return sessionStorage.getItem('token') || ''; } catch (e) { return ''; }
    }

    function clearSession() {
        try { sessionStorage.clear(); } catch (e) { /* 忽略 */ }
    }

    function isChatPage() {
        try {
            var p = location.pathname || '/';
            return p === '/' || p === '/index.html';
        } catch (e) { return false; }
    }

    async function handleAuthFailure(message, code) {
        clearSession();
        // 聊天页保持原行为：弹提示后刷新回登录；独立页直接回登录页
        if (isChatPage() && typeof window.showAlert === 'function') {
            try { await window.showAlert(message); } catch (e) { /* 忽略 */ }
            try { window.location.reload(); } catch (e) { /* 忽略 */ }
        } else {
            try { window.location.replace('/'); } catch (e) { /* 忽略 */ }
        }
        throw new Error(code || '未授权');
    }

    async function fetchWithAuth(url, options) {
        var opt = options || {};
        var token = getToken();
        if (!token) {
            return handleAuthFailure('登录已过期，请重新登录', '未登录');
        }
        var res = await fetch(url, {
            ...opt,
            headers: {
                ...(opt.headers || {}),
                'Authorization': 'Bearer ' + token,
            },
        });
        if (res.status === 401) {
            return handleAuthFailure('登录已过期，请重新登录', '未授权');
        }
        return res;
    }

    // 独立页入口守卫：未登录直接回首页（首页会渲染登录界面）
    function ensureLogin() {
        if (getToken()) return true;
        try { window.location.replace('/'); } catch (e) { /* 忽略 */ }
        return false;
    }

    var toastTimer = null;
    function toast(msg, type) {
        var old = document.querySelector('.toast');
        if (old) old.remove();
        var t = document.createElement('div');
        t.className = 'toast ' + (type || 'info');
        t.textContent = String(msg === null || msg === undefined ? '' : msg);
        document.body.appendChild(t);
        requestAnimationFrame(function () { t.classList.add('show'); });
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            t.classList.remove('show');
            setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 420);
        }, 2600);
    }

    // 表单保存 helper：统一按钮 loading 态、成功 / 失败提示与恢复
    // task 为 async 函数；opts: { loadingText, successText, errorPrefix, onSuccess, onError, toastFn }
    async function runSave(button, task, opts) {
        var o = opts || {};
        var original = null;
        if (button) {
            original = button.innerHTML;
            button.disabled = true;
            button.setAttribute('aria-busy', 'true');
            button.innerHTML = '<i class="fas fa-spinner fa-spin"></i> ' + (o.loadingText || '保存中…');
        }
        try {
            var result = await task();
            if (o.onSuccess) o.onSuccess(result);
            if (o.successText) toast(o.successText, 'success');
            return result;
        } catch (err) {
            if (err && (err.message === '未授权' || err.message === '未登录')) return null;
            var msg = (err && err.message) ? err.message : '操作失败';
            if (o.errorPrefix) msg = o.errorPrefix + msg;
            if (o.onError) o.onError(msg, err);
            else toast(msg, 'error');
            return null;
        } finally {
            if (button) {
                button.disabled = false;
                button.removeAttribute('aria-busy');
                if (original !== null) button.innerHTML = original;
            }
        }
    }

    window.SessionClient = {
        getToken: getToken,
        clearSession: clearSession,
        fetchWithAuth: fetchWithAuth,
        ensureLogin: ensureLogin,
        toast: toast,
        runSave: runSave,
    };
})();
