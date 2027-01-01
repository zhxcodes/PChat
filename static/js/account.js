// static/js/account.js
// ============================================================
// 「账户与偏好」独立页面（/account，1.2.0）
// ------------------------------------------------------------
// 不引入 app.js（避免初始化聊天 DOM）；自行从 sessionStorage 取 token，
// 统一通过 window.SessionClient 发起带鉴权请求。
// 六个分区各自独立读取、独立保存、独立反馈，不做「一次性提交全部」。
// ============================================================
(function () {
    'use strict';

    var SC = window.SessionClient;
    if (!SC || !SC.ensureLogin()) return;

    function $(id) { return document.getElementById(id); }

    function esc(s) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(s);
        return String(s === null || s === undefined ? '' : s)
            .replace(/[&<>"]/g, function (m) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m] || m; });
    }

    function setStatus(el, msg, state) {
        if (typeof el === 'string') el = $(el);
        if (!el) return;
        el.textContent = msg || '';
        if (state) el.dataset.state = state;
        else delete el.dataset.state;
    }

    var currentUser = {};
    try { currentUser = JSON.parse(sessionStorage.getItem('user') || '{}') || {}; } catch (e) { currentUser = {}; }
    var userApiKeyFeatureEnabled = false;

    // ---------- 提示时间 / 登录日志文案（与聊天页保持一致） ----------
    function formatAccountTime(value) {
        if (!value) return '—';
        var s = String(value).trim();
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s = s.replace(' ', 'T') + 'Z';
        var d = new Date(s);
        if (isNaN(d.getTime())) return String(value);
        function pad(n) { return String(n).padStart(2, '0'); }
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    var LOGIN_LOG_REASONS = {
        wrong_password: '密码错误',
        user_not_found: '账号不存在',
        env_admin_protected: '环境管理员占位账号',
        bad_admin_password: '管理员密码错误',
        account_disabled: '账号已停用',
        account_banned: '账号已封禁',
        user_rate_limited: '账号失败次数过多'
    };

    function loginLogMeta(status, reason) {
        if (status === 'success') return { label: '登录成功', cls: 'login-log-ok', reason: reason === 'env_admin' ? '环境管理员' : '' };
        var reasonText = LOGIN_LOG_REASONS[reason] || reason || '';
        if (status === 'blocked') return { label: '已拦截', cls: 'login-log-block', reason: reasonText };
        return { label: '登录失败', cls: 'login-log-fail', reason: reasonText };
    }

    // ======================== 主题外观（顶部工具条） ========================
    function effectiveTheme() {
        var mode = localStorage.getItem('theme') || 'light';
        if (mode === 'system') {
            try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch (e) { return 'light'; }
        }
        return mode === 'dark' ? 'dark' : 'light';
    }

    function syncThemeButtons(mode) {
        var seg = $('accThemeSeg');
        if (!seg) return;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (b) {
            var active = b.dataset.theme === mode;
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    function initTheme() {
        var mode = localStorage.getItem('theme') || 'light';
        syncThemeButtons(mode);
        var seg = $('accThemeSeg');
        if (!seg) return;
        seg.addEventListener('click', function (e) {
            var btn = e.target.closest('button[data-theme]');
            if (!btn) return;
            var next = btn.dataset.theme;
            try { localStorage.setItem('theme', next); } catch (err) { /* 忽略 */ }
            if (next === 'system') document.documentElement.removeAttribute('data-theme');
            else document.documentElement.setAttribute('data-theme', next);
            syncThemeButtons(next);
            // 让自定义配色在明暗切换后同步（与 studio 保持一致）
            if (effectiveTheme() === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
        });
    }

    // ======================== 左侧导航：随滚动切换 + 动画 ========================
    function initNavSpy() {
        var nav = $('accountNav');
        if (!nav) return;
        var links = Array.prototype.slice.call(nav.querySelectorAll('a[href^="#"]'));
        if (!links.length) return;
        var sections = links.map(function (a) {
            return document.getElementById(a.getAttribute('href').slice(1));
        }).filter(Boolean);
        if (!sections.length) return;

        function setActive(id) {
            links.forEach(function (a) {
                var on = a.getAttribute('href') === '#' + id;
                a.classList.toggle('active', on);
                if (on) a.setAttribute('aria-current', 'true');
                else a.removeAttribute('aria-current');
            });
        }

        var ticking = false;
        function update() {
            ticking = false;
            var offset = Math.min(160, window.innerHeight * 0.22);
            var current = sections[0];
            for (var i = 0; i < sections.length; i++) {
                if (sections[i].getBoundingClientRect().top - offset <= 0) current = sections[i];
            }
            // 滚到页面底部时高亮最后一个分区
            if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
                current = sections[sections.length - 1];
            }
            setActive(current.id);
        }
        function requestUpdate() {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(update);
        }
        window.addEventListener('scroll', requestUpdate, { passive: true });
        window.addEventListener('resize', requestUpdate);
        links.forEach(function (a) {
            a.addEventListener('click', function () {
                setActive(a.getAttribute('href').slice(1));
                requestUpdate();
            });
        });
        update();
    }

    // ======================== 1. 个人资料 ========================
    function renderProfile() {
        var nameEl = $('acc-username');
        var avatarEl = $('acc-avatar');
        if (nameEl) nameEl.value = currentUser.username || '';
        if (avatarEl) avatarEl.value = currentUser.avatar || '';
        var preview = $('accAvatarPreview');
        if (preview) {
            var src = currentUser.avatar || '/images/default-avatar.svg';
            if (typeof window.setModalAvatar === 'function') window.setModalAvatar(preview, src, 'fa-user');
            else preview.innerHTML = '<i class="fas fa-user"></i>';
        }
        setStatus('profileStatus', '当前登录：' + (currentUser.username || '—'), '');
    }

    function initProfile() {
        renderProfile();
        var btn = $('save-account-profile');
        if (!btn) return;
        btn.addEventListener('click', function () {
            SC.runSave(btn, async function () {
                var currentPassword = ($('acc-current-password') || {}).value || '';
                if (!currentPassword) throw new Error('请输入当前密码用于验证');
                var username = (($('acc-username') || {}).value || '').trim();
                var avatar = (($('acc-avatar') || {}).value || '').trim();
                var newPassword = ($('acc-new-password') || {}).value || '';
                var payload = { current_password: currentPassword };
                if (username && username !== currentUser.username) payload.username = username;
                if (newPassword) payload.password = newPassword;
                if (avatar !== (currentUser.avatar || '')) payload.avatar = avatar;
                if (Object.keys(payload).length === 1) throw new Error('没有需要修改的内容');
                var res = await SC.fetchWithAuth('/api/auth/profile', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                var data = await res.json().catch(function () { return {}; });
                if (!res.ok) throw new Error(data.error || '保存失败');
                currentUser = Object.assign({}, currentUser, data.user || {});
                try { sessionStorage.setItem('user', JSON.stringify(currentUser)); } catch (e) { /* 忽略 */ }
                var pwdEl = $('acc-current-password');
                var newEl = $('acc-new-password');
                if (pwdEl) pwdEl.value = '';
                if (newEl) newEl.value = '';
                renderProfile();
                setStatus('profileStatus', '个人资料已保存', 'ok');
                return data;
            }, { loadingText: '保存中…', successText: '个人资料已保存' });
        });
    }

    // ======================== 2. API 地址与模型（多组配置） ========================
    var aiConfigs = [];
    var aiLegacyKey = false;
    var keyFeatureEnabled = true;

    function findConfig(id) {
        for (var i = 0; i < aiConfigs.length; i++) {
            if (aiConfigs[i].id === id) return aiConfigs[i];
        }
        return null;
    }

    function renderConfigList() {
        var box = $('accModelList');
        if (!box) return;
        if (!aiConfigs.length) {
            box.innerHTML = '<div class="ai-config-empty"><i class="fas fa-inbox" aria-hidden="true"></i> ' +
                '还没有保存的 API 地址。先填写下方表单保存第一个地址，才能在「我的 API Key」里绑定 Key。</div>';
            return;
        }
        var activeId = window.AIConfigs ? window.AIConfigs.getActiveId() : '';
        box.innerHTML = aiConfigs.map(function (c) {
            var active = c.id === activeId;
            return '<div class="ai-config-item' + (active ? ' is-active' : '') + '" data-config-id="' + esc(c.id) + '">' +
                '<div class="ai-config-main">' +
                    '<div class="ai-config-title"><strong>' + esc(c.name || '未命名配置') + '</strong>' +
                        (active ? '<span class="ai-config-badge is-current">当前使用</span>' : '') +
                        '<span class="ai-config-badge ' + (c.hasKey ? 'is-key' : 'is-nokey') + '">' +
                            (c.hasKey ? '<i class="fas fa-key" aria-hidden="true"></i> 已绑定 Key' : '未绑定 Key') + '</span>' +
                    '</div>' +
                    '<div class="ai-config-base" title="' + esc(c.apiBase) + '">' + esc(c.apiBase) + '</div>' +
                    '<div class="ai-config-meta">模型：' + esc(c.model || 'deepseek-flash') + '</div>' +
                '</div>' +
                '<div class="ai-config-actions">' +
                    (active ? '' : '<button type="button" class="studio-btn ai-config-use" data-use-id="' + esc(c.id) + '">设为当前</button>') +
                    '<button type="button" class="studio-btn danger ai-config-del" data-del-id="' + esc(c.id) + '"><i class="fas fa-trash-can" aria-hidden="true"></i> 删除</button>' +
                '</div>' +
            '</div>';
        }).join('');
    }

    function selectedKeyConfigId() {
        var sel = $('acc-key-config');
        return sel && sel.value ? sel.value : '';
    }

    function populateKeySelect() {
        var sel = $('acc-key-config');
        if (!sel) return;
        var prev = sel.value;
        sel.innerHTML = '';
        if (!aiConfigs.length) {
            var opt = document.createElement('option');
            opt.value = '';
            opt.textContent = '请先在上方保存 API 地址';
            sel.appendChild(opt);
            sel.disabled = true;
            sel.value = '';
            return;
        }
        aiConfigs.forEach(function (c) {
            var o = document.createElement('option');
            o.value = c.id;
            o.textContent = (c.name || '未命名配置') + ' · ' + c.apiBase + (c.hasKey ? '（已绑定 Key）' : '（未绑定 Key）');
            sel.appendChild(o);
        });
        sel.disabled = !keyFeatureEnabled;
        var want = prev && findConfig(prev) ? prev : (window.AIConfigs ? window.AIConfigs.getActiveId() : '');
        if (!want || !findConfig(want)) want = aiConfigs[0].id;
        sel.value = want;
    }

    function renderKeyState() {
        var statusEl = $('accApiKeyStatus');
        var input = $('acc-api-key');
        var saveBtn = $('save-account-api-key');
        var delBtn = $('delete-account-api-key');
        var hint = $('accKeyTargetHint');
        var legacyBox = $('accLegacyKeyBox');
        var legacyDel = $('delete-legacy-api-key');
        var cfg = findConfig(selectedKeyConfigId());

        if (hint) {
            hint.textContent = cfg
                ? 'Key 将绑定到：' + (cfg.name || '未命名配置') + ' · ' + cfg.apiBase
                : '需要先在上方「API 地址与模型」里保存一个地址，才能绑定 Key。';
        }
        if (legacyBox) legacyBox.hidden = !aiLegacyKey;
        if (legacyDel) {
            legacyDel.hidden = !aiLegacyKey;
            legacyDel.disabled = !aiLegacyKey;
        }

        if (!keyFeatureEnabled) {
            setStatus(statusEl, '管理员已关闭自定义 API Key，当前统一使用系统 Key', 'warn');
        } else if (!cfg) {
            setStatus(statusEl, '还没有可绑定的 API 地址，请先在上方保存地址', '');
        } else if (cfg.hasKey) {
            setStatus(statusEl, '该地址已绑定 API Key（服务端加密保存，不回显）', 'ok');
        } else {
            setStatus(statusEl, '该地址尚未绑定 API Key', '');
        }
        if (input) input.disabled = !keyFeatureEnabled || !cfg;
        if (saveBtn) saveBtn.disabled = !keyFeatureEnabled || !cfg;
        if (delBtn) delBtn.disabled = !keyFeatureEnabled || !cfg || !cfg.hasKey;
        var adoptBtn = $('accAdoptLegacyKey');
        if (adoptBtn) adoptBtn.disabled = !cfg || cfg.hasKey || !aiLegacyKey;
    }

    async function refreshConfigs() {
        var data = await window.AIConfigs.refresh();
        aiConfigs = data.configs || [];
        aiLegacyKey = !!data.legacyKeyConfigured;
        renderConfigList();
        populateKeySelect();
        renderKeyState();
    }

    async function checkKeyFeature() {
        try {
            var res = await SC.fetchWithAuth('/api/user/api-key');
            if (res.status === 403) {
                keyFeatureEnabled = false;
                return;
            }
            keyFeatureEnabled = res.ok;
        } catch (e) { keyFeatureEnabled = true; }
    }

    function initModel() {
        var list = $('accModelList');
        if (list) {
            list.addEventListener('click', async function (e) {
                var useBtn = e.target.closest('[data-use-id]');
                if (useBtn) {
                    if (window.AIConfigs.setActive(useBtn.dataset.useId)) {
                        renderConfigList();
                        populateKeySelect();
                        renderKeyState();
                        setStatus('modelStatus', '已切换当前使用的 API 地址', 'ok');
                    }
                    return;
                }
                var delBtn = e.target.closest('[data-del-id]');
                if (!delBtn) return;
                var id = delBtn.dataset.delId;
                var cfg = findConfig(id);
                var ok = true;
                if (typeof window.showConfirm === 'function') {
                    ok = await window.showConfirm(
                        '删除配置「' + ((cfg && cfg.name) || id) + '」？该地址绑定的 API Key 会一并删除。',
                        '删除 API 配置', '删除', '取消'
                    );
                }
                if (!ok) return;
                await SC.runSave(delBtn, async function () {
                    await window.AIConfigs.remove(id);
                    await refreshConfigs();
                    return true;
                }, { loadingText: '删除中…', successText: 'API 配置已删除', onError: function (err) { setStatus('modelStatus', err.message, 'error'); } });
            });
        }

        var btn = $('save-account-model');
        if (btn) {
            btn.addEventListener('click', function () {
                SC.runSave(btn, async function () {
                    var name = (($('acc-config-name') || {}).value || '').trim();
                    var apiBase = (($('acc-api-base') || {}).value || '').trim();
                    var model = (($('acc-model') || {}).value || '').trim() || 'deepseek-flash';
                    if (!apiBase) throw new Error('请先填写 API 地址（Key 需要绑定到具体地址）');
                    if (!/^https?:\/\/[^\s]+$/i.test(apiBase)) throw new Error('API 地址需以 http:// 或 https:// 开头');
                    await window.AIConfigs.create({ name: name, apiBase: apiBase, model: model });
                    if ($('acc-config-name')) $('acc-config-name').value = '';
                    await refreshConfigs();
                    setStatus('modelStatus', 'API 地址已保存并设为当前使用', 'ok');
                    return true;
                }, { loadingText: '保存中…', successText: 'API 地址已保存' });
            });
        }

        checkKeyFeature().then(function () {
            return refreshConfigs();
        }).catch(function (err) {
            if (err.message === '未授权' || err.message === '未登录') return;
            var box = $('accModelList');
            if (box) box.innerHTML = '<div class="ai-config-empty">读取失败：' + esc(err.message) + '</div>';
            setStatus('modelStatus', '读取 API 配置失败：' + err.message, 'error');
            renderKeyState();
        });
    }

    // ======================== 3. 我的 API Key（绑定到所选地址） ========================
    function initApiKey() {
        var sel = $('acc-key-config');
        if (sel) {
            sel.addEventListener('change', function () { renderKeyState(); });
        }
        var input = $('acc-api-key');
        var saveBtn = $('save-account-api-key');
        var delBtn = $('delete-account-api-key');
        if (saveBtn) {
            saveBtn.addEventListener('click', function () {
                if (!keyFeatureEnabled) return;
                SC.runSave(saveBtn, async function () {
                    var id = selectedKeyConfigId();
                    if (!id) throw new Error('请先保存并选择一个 API 地址');
                    var key = (input ? input.value : '').trim();
                    if (!key) throw new Error('请输入 API Key');
                    if (key.length < 8) throw new Error('API Key 长度至少 8 个字符');
                    await window.AIConfigs.saveKey(id, key);
                    if (input) input.value = '';
                    await refreshConfigs();
                    return true;
                }, { loadingText: '保存中…', successText: 'API Key 已加密保存并绑定到该地址', onError: function (err) { setStatus('accApiKeyStatus', err.message, 'error'); } });
            });
        }
        if (delBtn) {
            delBtn.addEventListener('click', async function () {
                if (!keyFeatureEnabled) return;
                var id = selectedKeyConfigId();
                var cfg = findConfig(id);
                if (!cfg) return;
                var ok = true;
                if (typeof window.showConfirm === 'function') {
                    ok = await window.showConfirm('删除「' + (cfg.name || cfg.apiBase) + '」绑定的 API Key？删除后该地址不再使用自备 Key。', '删除 API Key', '删除', '取消');
                }
                if (!ok) return;
                await SC.runSave(delBtn, async function () {
                    await window.AIConfigs.clearKey(id);
                    await refreshConfigs();
                    return true;
                }, { loadingText: '删除中…', successText: '该地址的 API Key 已删除', onError: function (err) { setStatus('accApiKeyStatus', err.message, 'error'); } });
                // runSave 的 finally 会把按钮恢复为可用；删除后按最新状态重新同步一次
                renderKeyState();
            });
        }
        var adoptBtn = $('accAdoptLegacyKey');
        if (adoptBtn) {
            adoptBtn.addEventListener('click', function () {
                var id = selectedKeyConfigId();
                if (!id) return;
                SC.runSave(adoptBtn, async function () {
                    await window.AIConfigs.adoptLegacyKey(id);
                    await refreshConfigs();
                    return true;
                }, { loadingText: '绑定中…', successText: '旧版 Key 已绑定到所选地址', onError: function (err) { setStatus('accApiKeyStatus', err.message, 'error'); } }).then(function () {
                    // runSave 的 finally 会恢复按钮，旧 Key 已迁走时按最新状态重新同步禁用态
                    renderKeyState();
                });
            });
        }
        var legacyDel = $('delete-legacy-api-key');
        if (legacyDel) {
            legacyDel.addEventListener('click', async function () {
                // 没有旧版未绑定 Key 时按钮应隐藏且不可触发
                if (!aiLegacyKey) return;
                var ok = true;
                if (typeof window.showConfirm === 'function') {
                    ok = await window.showConfirm('删除旧版未绑定地址的 API Key？已绑定到具体地址的 Key 不受影响。', '删除旧版 Key', '删除', '取消');
                }
                if (!ok) return;
                await SC.runSave(legacyDel, async function () {
                    var res = await SC.fetchWithAuth('/api/user/api-key', { method: 'DELETE' });
                    var data = await res.json().catch(function () { return {}; });
                    if (!res.ok) throw new Error(data.error || '删除失败');
                    await refreshConfigs();
                    return true;
                }, { loadingText: '删除中…', successText: '旧版 API Key 已删除', onError: function (err) { setStatus('accApiKeyStatus', err.message, 'error'); } });
                // 删除成功后旧版 Key 已不存在，重新同步隐藏与禁用态（runSave finally 会先恢复按钮）
                renderKeyState();
            });
        }
        if (input) {
            input.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && saveBtn) saveBtn.click();
            });
        }
    }

    // ======================== 4. 消息接收模式 ========================
    var MODE_LABELS = { sse: 'SSE 实时推送', short: '短轮询', long: '长轮询' };

    function syncReceiveMode() {
        var mode = localStorage.getItem('receiveMode') || 'sse';
        if (MODE_LABELS[mode] === undefined) mode = 'sse';
        var seg = $('accReceiveSeg');
        if (seg) {
            Array.prototype.forEach.call(seg.querySelectorAll('button[data-mode]'), function (b) {
                var active = b.dataset.mode === mode;
                b.classList.toggle('active', active);
                b.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        }
        var label = $('accReceiveLabel');
        if (label) label.textContent = MODE_LABELS[mode];
    }

    function initReceiveMode() {
        syncReceiveMode();
        var seg = $('accReceiveSeg');
        if (!seg) return;
        seg.addEventListener('click', function (e) {
            var btn = e.target.closest('button[data-mode]');
            if (!btn) return;
            var mode = btn.dataset.mode;
            if (MODE_LABELS[mode] === undefined) return;
            try { localStorage.setItem('receiveMode', mode); } catch (err) { /* 忽略 */ }
            syncReceiveMode();
            setStatus('accReceiveStatus', '已切换为「' + MODE_LABELS[mode] + '」，返回聊天页或刷新后生效', 'ok');
        });
    }

    // ======================== 5. 偏好与安全词 ========================
    async function loadPrefs() {
        try {
            var results = await Promise.all([
                SC.fetchWithAuth('/api/user/preference'),
                SC.fetchWithAuth('/api/user/safeword'),
            ]);
            if (results[0].ok) {
                var d1 = await results[0].json();
                var pref = $('acc-preference');
                if (pref) pref.value = d1.preference || '';
                updatePrefCount();
            }
            if (results[1].ok) {
                var d2 = await results[1].json();
                var safe = $('acc-safeword');
                if (safe) safe.value = d2.safeword || '';
            }
        } catch (err) {
            if (err.message !== '未授权' && err.message !== '未登录') {
                setStatus('prefStatus', '读取偏好失败：' + err.message, 'error');
            }
        }
    }

    function updatePrefCount() {
        var pref = $('acc-preference');
        var counter = $('accPrefCount');
        if (pref && counter) counter.textContent = String(pref.value.length);
    }

    function initPrefs() {
        var pref = $('acc-preference');
        if (pref) pref.addEventListener('input', updatePrefCount);
        loadPrefs();

        var savePref = $('save-account-preference');
        if (savePref) {
            savePref.addEventListener('click', function () {
                SC.runSave(savePref, async function () {
                    var text = pref ? pref.value : '';
                    if (text.length > 1000) throw new Error('用户偏好不能超过 1000 字');
                    var res = await SC.fetchWithAuth('/api/user/preference', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ preference: text }),
                    });
                    var data = await res.json().catch(function () { return {}; });
                    if (!res.ok) throw new Error(data.error || '保存失败');
                    updatePrefCount();
                    setStatus('prefStatus', '已保存', 'ok');
                    return data;
                }, { loadingText: '保存中…', successText: '偏好已保存' });
            });
        }

        var saveSafe = $('save-account-safeword');
        if (saveSafe) {
            saveSafe.addEventListener('click', function () {
                SC.runSave(saveSafe, async function () {
                    var text = (($('acc-safeword') || {}).value || '').trim();
                    if (text.length > 200) throw new Error('安全词不能超过 200 字');
                    var res = await SC.fetchWithAuth('/api/user/safeword', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ safeword: text }),
                    });
                    var data = await res.json().catch(function () { return {}; });
                    if (!res.ok) throw new Error(data.error || '保存失败');
                    setStatus('safewordStatus', '已保存', 'ok');
                    return data;
                }, { loadingText: '保存中…', successText: '安全词已保存' });
            });
        }
    }

    // ======================== 6. 登录日志与关于 ========================
    async function loadLogs() {
        var box = $('accLogsList');
        if (!box) return;
        setStatus('logsStatus', '加载中…', '');
        box.innerHTML = '<div class="login-log-empty"><i class="fas fa-spinner fa-spin"></i> 加载中…</div>';
        try {
            var res = await SC.fetchWithAuth('/api/user/login-logs?limit=20');
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) throw new Error(data.error || '读取登录日志失败');
            var logs = Array.isArray(data.logs) ? data.logs : [];
            if (logs.length === 0) {
                box.innerHTML = '<div class="login-log-empty">暂无登录记录</div>';
                setStatus('logsStatus', '暂无记录', '');
                return;
            }
            box.innerHTML = logs.map(function (log) {
                var meta = loginLogMeta(log.status, log.reason);
                return '<div class="login-log-item">' +
                    '<div class="login-log-main">' +
                        '<span class="' + meta.cls + '">' + esc(meta.label) + '</span>' +
                        (meta.reason ? '<span class="login-log-sub">· ' + esc(meta.reason) + '</span>' : '') +
                        '<div class="login-log-sub">' + esc(log.ip || '未知 IP') + '</div>' +
                    '</div>' +
                    '<div class="login-log-time">' + esc(formatAccountTime(log.created_at)) + '</div>' +
                '</div>';
            }).join('');
            setStatus('logsStatus', '共 ' + logs.length + ' 条', 'ok');
        } catch (err) {
            if (err.message === '未授权' || err.message === '未登录') return;
            box.innerHTML = '<div class="login-log-empty">读取失败：' + esc(err.message) + '</div>';
            setStatus('logsStatus', '读取失败', 'error');
        }
    }

    function initAbout() {
        var ver = window.APP_VERSION || '';
        document.querySelectorAll('[data-app-version]').forEach(function (el) {
            el.textContent = 'v' + ver;
        });
        // 更新日志：站内弹窗渲染 Markdown（与聊天页 / 外观中心一致），不再直接跳原始 .md 文件
        var changelogBtn = $('accChangelogBtn');
        if (changelogBtn) {
            changelogBtn.addEventListener('click', function () {
                if (window.PChatChangelog && typeof window.PChatChangelog.open === 'function') {
                    window.PChatChangelog.open();
                } else {
                    window.open('/CHANGELOG.md', '_blank', 'noopener');
                }
            });
        }
        var btn = $('accLoadLogs');
        if (btn) btn.addEventListener('click', loadLogs);
        loadLogs();
    }

    // 初始化
    initNavSpy();
    initTheme();
    initProfile();
    initModel();
    initApiKey();
    initReceiveMode();
    initPrefs();
    initAbout();
})();
