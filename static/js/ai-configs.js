// static/js/ai-configs.js
// ============================================================
// 多组 AI API 配置客户端（1.2.0，window.AIConfigs）
// ------------------------------------------------------------
// 数据流：
//   - 服务端 user_ai_configs 保存「名称 + API 地址 + 模型 + 绑定该地址的加密 Key」，
//     接口 /api/user/ai-configs（列表/新建）与 /api/user/ai-configs/:id（更新/删除）；
//   - 浏览器 localStorage 缓存列表（ai_configs_cache，不含任何 Key）与当前选中项
//     （ai_configs_active），并同步写入旧的 ai_provider（{apiBase,model,configId,name}），
//     聊天页 / 角色页原有读取逻辑无需改动即可拿到当前配置；
//   - 旧版只有本地 ai_provider、服务端没有配置时，首次刷新会自动把该地址导入为第一条配置。
// 对外方法：
//   refresh() / create({name,apiBase,model}) / update(id,patch) / remove(id)
//   setActive(id) / getActive() / getList() / getProviderPayload()
//   saveKey(id,key) / clearKey(id) / adoptLegacyKey(id)
// ============================================================
(function () {
    'use strict';

    var LIST_KEY = 'ai_configs_cache';
    var ACTIVE_KEY = 'ai_configs_active';
    var LEGACY_FLAG = 'ai_configs_imported';
    var PROVIDER_KEY = 'ai_provider';
    var DEFAULTS = { apiBase: '', model: 'deepseek-flash' };

    function readProviderLocal() {
        try {
            var raw = localStorage.getItem(PROVIDER_KEY);
            if (raw) {
                var p = JSON.parse(raw);
                if (p && typeof p === 'object') {
                    delete p.apiKey;
                    return {
                        apiBase: String(p.apiBase || ''),
                        model: String(p.model || DEFAULTS.model),
                        name: String(p.name || ''),
                        configId: String(p.configId || ''),
                    };
                }
            }
        } catch (e) { /* 忽略 */ }
        return { apiBase: '', model: DEFAULTS.model, name: '', configId: '' };
    }

    function writeProviderLocal(cfg) {
        try {
            localStorage.setItem(PROVIDER_KEY, JSON.stringify({
                apiBase: (cfg && cfg.apiBase) || '',
                model: (cfg && cfg.model) || DEFAULTS.model,
                configId: (cfg && cfg.id) || '',
                name: (cfg && cfg.name) || '',
            }));
        } catch (e) { /* 忽略 */ }
    }

    function getList() {
        try {
            var raw = localStorage.getItem(LIST_KEY);
            var arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
    }

    function setList(list) {
        try { localStorage.setItem(LIST_KEY, JSON.stringify(Array.isArray(list) ? list : [])); } catch (e) { /* 忽略 */ }
    }

    function getActiveId() {
        try { return localStorage.getItem(ACTIVE_KEY) || ''; } catch (e) { return ''; }
    }

    function setActiveId(id) {
        try {
            if (id) localStorage.setItem(ACTIVE_KEY, id);
            else localStorage.removeItem(ACTIVE_KEY);
        } catch (e) { /* 忽略 */ }
    }

    // 从列表里解析当前配置：优先 activeId，其次第一条；同步 ai_provider
    function resolveActive(list) {
        var items = list || getList();
        var id = getActiveId();
        var hit = null;
        for (var i = 0; i < items.length; i++) {
            if (items[i] && items[i].id === id) { hit = items[i]; break; }
        }
        if (!hit && items.length) { hit = items[0]; setActiveId(hit.id); }
        if (!hit) setActiveId('');
        if (hit) writeProviderLocal(hit);
        return hit;
    }

    function getActive() {
        var hit = resolveActive(getList());
        if (hit) return hit;
        var local = readProviderLocal();
        return {
            id: '',
            name: local.name || '本地配置',
            apiBase: isValidApiBase(local.apiBase) ? local.apiBase : '',
            model: local.model,
            hasKey: false,
        };
    }

    function getProviderPayload() {
        var active = getActive();
        var payload = { model: active.model || DEFAULTS.model };
        if (active.id) payload.configId = active.id;
        // 无效地址（如旧版遗留的 "hhh"）不上送，避免服务端校验报错
        if (active.apiBase && isValidApiBase(active.apiBase)) payload.apiBase = active.apiBase;
        return payload;
    }

    async function apiFetch(url, options) {
        if (window.SessionClient && typeof window.SessionClient.fetchWithAuth === 'function') {
            return window.SessionClient.fetchWithAuth(url, options);
        }
        var opt = options || {};
        return fetch(url, opt);
    }

    async function readJson(res) {
        try { return await res.json(); } catch (e) { return {}; }
    }

    async function refresh() {
        var res = await apiFetch('/api/user/ai-configs');
        var data = await readJson(res);
        if (!res.ok) throw new Error(data.error || '读取 API 配置失败');
        var list = Array.isArray(data.configs) ? data.configs : [];
        var local = readProviderLocal();
        // 旧版本地单一配置导入（仅服务端为空且本地有「合法」地址时执行一次；无效地址导入必失败，重试无意义）
        if (!list.length && local.apiBase && isValidApiBase(local.apiBase) && !localStorage.getItem(LEGACY_FLAG)) {
            try {
                var cRes = await apiFetch('/api/user/ai-configs', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ apiBase: local.apiBase, model: local.model, name: local.name || '' }),
                });
                var cData = await readJson(cRes);
                if (cRes.ok && cData.config) {
                    list = [cData.config];
                    setActiveId(cData.config.id);
                    localStorage.setItem(LEGACY_FLAG, '1');
                }
            } catch (e) { /* 导入失败不影响读取 */ }
        }
        setList(list);
        resolveActive(list);
        return { configs: list, legacyKeyConfigured: !!data.legacyKeyConfigured };
    }

    async function create(payload) {
        var res = await apiFetch('/api/user/ai-configs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload || {}),
        });
        var data = await readJson(res);
        if (!res.ok) throw new Error(data.error || '保存 API 地址失败');
        await refresh();
        if (data.config && data.config.id) setActive(data.config.id);
        return data.config;
    }

    async function update(id, patch) {
        var res = await apiFetch('/api/user/ai-configs/' + encodeURIComponent(id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch || {}),
        });
        var data = await readJson(res);
        if (!res.ok) throw new Error(data.error || '更新配置失败');
        await refresh();
        return data.config;
    }

    async function remove(id) {
        var res = await apiFetch('/api/user/ai-configs/' + encodeURIComponent(id), { method: 'DELETE' });
        var data = await readJson(res);
        if (!res.ok) throw new Error(data.error || '删除配置失败');
        if (getActiveId() === id) setActiveId('');
        await refresh();
        return data;
    }

    // 与服务端 validateApiBase（functions/_ai-configs.js）同规则的本地校验：
    // http/https、无账号密码、无查询参数或锚点。用于识别旧版遗留的无效本地地址（如只填了 "hhh"）。
    function isValidApiBase(s) {
        var v = String(s || '').trim();
        if (!v) return false;
        try {
            var u = new URL(v);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
            if (u.username || u.password) return false;
            if (u.search || u.hash) return false;
            return true;
        } catch (e) { return false; }
    }

    function fillOptions(sel) {
        var list = getList();
        var active = resolveActive(list);
        var local = readProviderLocal();
        sel.innerHTML = '';
        if (!list.length) {
            var o = document.createElement('option');
            o.value = '';
            if (local.apiBase && isValidApiBase(local.apiBase)) {
                // 浏览器本地遗留配置（旧版「模型与接口」存在 localStorage 里，未上传服务器）
                o.textContent = '本地配置（仅存于本浏览器）· ' + local.model + ' · ' + local.apiBase;
            } else {
                o.textContent = '尚未保存 API 地址（请到「账户与偏好」添加）';
            }
            sel.appendChild(o);
            sel.disabled = true;
            return;
        }
        list.forEach(function (c) {
            var opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = (c.name || '未命名配置') + ' · ' + (c.model || 'deepseek-flash') + (c.hasKey ? '' : '（未绑定 Key）');
            sel.appendChild(opt);
        });
        sel.disabled = false;
        sel.value = (active && active.id) || list[0].id;
    }

    function updateHint(sel, hintEl) {
        if (!hintEl) return;
        var list = getList();
        var hit = null;
        for (var i = 0; i < list.length; i++) if (sel && list[i].id === sel.value) hit = list[i];
        if (hit) {
            hintEl.textContent = '地址：' + hit.apiBase + ' · 模型：' + hit.model + ' · Key：' + (hit.hasKey ? '已绑定' : '未绑定（未绑定时使用系统 Key）');
        } else {
            var local = readProviderLocal();
            if (local.apiBase && isValidApiBase(local.apiBase)) {
                hintEl.textContent = '本地配置（仅存于本浏览器，未上传服务器）：' + local.apiBase + ' · 模型：' + local.model;
            } else if (local.apiBase) {
                hintEl.textContent = '检测到浏览器里有无效的旧 API 地址（需以 http:// 或 https:// 开头），已忽略；如需使用请在「账户与偏好」重新保存。';
            } else {
                hintEl.textContent = '尚未保存 API 地址，请先到「账户与偏好」添加。';
            }
        }
    }

    // 供 /role 等页面使用：填充下拉、同步说明文字，切换即写入当前配置
    function bindSelect(sel, hintEl, onChange) {
        if (!sel) return;
        fillOptions(sel);
        updateHint(sel, hintEl);
        if (sel.__aiConfigBound) return;
        sel.__aiConfigBound = true;
        sel.addEventListener('change', function () {
            if (sel.value && setActive(sel.value)) {
                updateHint(sel, hintEl);
                if (typeof onChange === 'function') onChange(getActive());
            }
        });
    }

    function setActive(id) {
        var list = getList();
        var hit = null;
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].id === id) { hit = list[i]; break; }
        }
        if (!hit) return false;
        setActiveId(id);
        writeProviderLocal(hit);
        return true;
    }

    window.AIConfigs = {
        refresh: refresh,
        create: create,
        update: update,
        remove: remove,
        setActive: setActive,
        getActive: getActive,
        getActiveId: getActiveId,
        getList: getList,
        getProviderPayload: getProviderPayload,
        saveKey: function (id, key) { return update(id, { api_key: key }); },
        clearKey: function (id) { return update(id, { clear_key: true }); },
        adoptLegacyKey: function (id) { return update(id, { adopt_legacy_key: true }); },
        bindSelect: bindSelect,
    };
})();
