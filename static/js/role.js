// static/js/role.js
// ============================================================
// 「角色工作台」独立页面（/role?contact=xxx，1.2.0）
// ------------------------------------------------------------
// 不引入 app.js / echarts；通过 SessionClient 自行鉴权请求。
// 三个分区：
//   1. 基础与参数：名称 / 头像 / 全局模型 / 7 个参数滑杆（PUT /api/contacts/:id）
//   2. 人设与安全：角色提示词 / meta / 账号安全词（沿用现有 KV 接口）
//   3. 记忆星云：/api/memory/overview 只读聚合 + 详情读写（/api/memory/:id）
// 所有用户可控文本一律 esc 后写入 innerHTML；Canvas 交互由 memory-nebula.js 负责。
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
    var LEVEL_LABELS = { fresh: '鲜活', fading: '衰减中', critical: '濒临遗忘', forgotten: '已遗忘' };
    var MODE_EMPTY = '<div class="memory-detail-empty">点击星点或下方列表查看记忆详情</div>';
    function setStatus(elOrId, msg, state) {
        var el = typeof elOrId === 'string' ? $(elOrId) : elOrId; if (!el) return;
        el.textContent = msg || '';
        if (state) el.dataset.state = state; else delete el.dataset.state;
    }
    function fmtTime(value) {
        if (!value) return '—';
        var s = String(value).trim();
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s = s.replace(' ', 'T') + 'Z';
        var d = new Date(s);
        if (isNaN(d.getTime())) return String(value).slice(0, 16);
        function pad(n) { return String(n).padStart(2, '0'); }
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }
    function pct(v) {
        var n = Number(v);
        if (!isFinite(n)) return '—';
        return Math.round(Math.min(1, Math.max(0, n)) * 100) + '%';
    }
    function num2(v) {
        var n = Number(v);
        return isFinite(n) ? n.toFixed(2) : '—';
    }
    function avatarUrl(src) {
        var s = String(src || '').trim();
        if (!s) return '';
        if (/^(https?:)?\/\//i.test(s) || s.charAt(0) === '/' || s.indexOf('data:') === 0) return s;
        return '/' + s;
    }
    function fillModelSelect() {
        var sel = $('roleModelInput');
        if (sel && window.AIConfigs) window.AIConfigs.bindSelect(sel, $('roleModelHint'), function () {
            setStatus('roleBasicsStatus', '已切换当前 API 配置，聊天立即生效', 'ok');
        });
    }
    var state = {
        contacts: [],
        contact: null,
        overview: null,
        memories: [],
        selectedId: null,
        detail: null,
        edits: [],
        sort: 'importance',
        nebula: null,
    };
    // ======================== 顶部角色条 ========================
    function renderRoleAvatar(src) {
        var boxes = [$('roleAvatar'), $('roleAvatarPreview')].filter(Boolean);
        if (!boxes.length) return;
        var url = avatarUrl(src);
        boxes.forEach(function (box) {
            box.innerHTML = '';
            if (!url) {
                box.innerHTML = '<i class="fas fa-robot" aria-hidden="true"></i>';
                return;
            }
            var img = document.createElement('img');
            img.src = url;
            img.alt = '';
            img.onerror = function () { box.innerHTML = '<i class="fas fa-robot" aria-hidden="true"></i>'; };
            box.appendChild(img);
        });
    }
    function renderTopBar() {
        var c = state.contact;
        if (!c) return;
        var select = $('roleSelect');
        if (select) {
            select.innerHTML = '';
            state.contacts.forEach(function (item) {
                var opt = document.createElement('option');
                opt.value = item.contact_id;
                opt.textContent = (item.display_name || item.contact_id) + (item.archived ? '（已归档）' : '');
                select.appendChild(opt);
            });
            select.value = c.contact_id;
            select.disabled = state.contacts.length <= 1;
        }
        var title = $('roleTitle'); if (title) title.textContent = c.display_name || c.contact_id;
        renderRoleAvatar(c.avatar);
        var info = state.overview && state.overview.contact;
        var mood = (info && info.mood) || c.mood || '';
        var intimacy = info && info.intimacy !== undefined && info.intimacy !== null ? info.intimacy : c.intimacy;
        setText('roleMood', '心情：' + (mood || '—'));
        setText('roleIntimacy', '亲密度：' + (intimacy === undefined || intimacy === null ? '—' : Math.round(Number(intimacy) || 0) + ' / 100'));
        setText('roleStage', '关系：' + ((info && info.intimacy_stage) || '—'));
    }
    function setText(id, text) {
        var el = $(id); if (el) el.textContent = text;
    }
    function syncUrl(contact) {
        try {
            var url = new URL(window.location.href);
            url.searchParams.set('contact', contact.contact_id);
            window.history.replaceState(null, '', url.pathname + url.search);
        } catch (e) { /* 忽略 */ }
    }
    // ======================== 分区一：基础与参数 ========================
    var SLIDERS = [
        ['temp', 'temperature', 2],
        ['topp', 'top_p', 2],
        ['max-tokens', 'max_tokens', 0],
        ['freq-penalty', 'frequency_penalty', 1],
        ['pres-penalty', 'presence_penalty', 1],
        ['memory-window', 'memory_window', 0],
        ['context-window', 'context_window', 0],
    ];
    function fillBasics(c) {
        var name = $('roleNameInput'), avatar = $('roleAvatarInput');
        if (name) name.value = c.display_name || '';
        if (avatar) avatar.value = c.avatar || '';
        fillModelSelect();
        var defaults = {
            temperature: 0.7, top_p: 0.9, max_tokens: 2048,
            frequency_penalty: 0, presence_penalty: 0,
            memory_window: 30, context_window: 20,
        };
        SLIDERS.forEach(function (item) {
            var suffix = item[0], field = item[1], digits = item[2];
            var range = $('role-' + suffix), display = $('role-' + suffix + '-display');
            var val = c[field];
            if (val === undefined || val === null || val === '') val = defaults[field];
            if (range) range.value = val;
            if (display) display.textContent = digits ? Number(val).toFixed(digits) : String(val);
        });
    }
    function initBasics() {
        SLIDERS.forEach(function (item) {
            var range = $('role-' + item[0]), display = $('role-' + item[0] + '-display');
            if (range && display) {
                range.addEventListener('input', function () {
                    display.textContent = item[2] ? Number(range.value).toFixed(item[2]) : range.value;
                });
            }
        });
        if (typeof window.bindParamInfoButtons === 'function') {
            window.bindParamInfoButtons($('roleBasics'));
        }
        fillModelSelect();
        if (window.AIConfigs) window.AIConfigs.refresh().then(fillModelSelect).catch(fillModelSelect);
        var avatarInput = $('roleAvatarInput'); if (avatarInput) {
            avatarInput.addEventListener('input', function () { renderRoleAvatar(avatarInput.value.trim()); });
        }
        var save = $('saveRoleBasics'); if (save) {
            save.addEventListener('click', function () {
                var c = state.contact;
                if (!c) return;
                SC.runSave(save, async function () {
                    var displayName = (($('roleNameInput') || {}).value || '').trim();
                    if (!displayName) throw new Error('显示名称不能为空');
                    var payload = {
                        display_name: displayName,
                        avatar: (($('roleAvatarInput') || {}).value || '').trim(),
                        temperature: parseFloat($('role-temp').value),
                        top_p: parseFloat($('role-topp').value),
                        max_tokens: parseInt($('role-max-tokens').value, 10),
                        frequency_penalty: parseFloat($('role-freq-penalty').value),
                        presence_penalty: parseFloat($('role-pres-penalty').value),
                        memory_window: parseInt($('role-memory-window').value, 10),
                        context_window: parseInt($('role-context-window').value, 10),
                    };
                    var res = await SC.fetchWithAuth('/api/contacts/' + encodeURIComponent(c.id), {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    var data = await res.json().catch(function () { return {}; });
                    if (!res.ok) throw new Error(data.error || '保存失败');
                    // 更新本地状态（保留原有字段）
                    var merged = Object.assign({}, c, data || {});
                    state.contact = merged;
                    state.contacts = state.contacts.map(function (x) {
                        return x.contact_id === merged.contact_id ? Object.assign({}, x, merged) : x;
                    });
                    var modelSel = $('roleModelInput');
                    if (modelSel && modelSel.value && window.AIConfigs) window.AIConfigs.setActive(modelSel.value);
                    renderTopBar();
                    if (state.overview && state.overview.contact) {
                        state.overview.contact.display_name = merged.display_name || merged.contact_id;
                        state.overview.contact.avatar = merged.avatar || null;
                    }
                    setStatus('roleBasicsStatus', '已保存', 'ok');
                    return merged;
                }, { loadingText: '保存中…', successText: '基础与参数已保存' });
            });
        }
    }
    // ======================== 分区二：人设与安全 ========================
    async function loadPersona(c) {
        if (!c) return;
        var cid = encodeURIComponent(c.contact_id);
        try {
            var results = await Promise.all([
                SC.fetchWithAuth('/api/role/' + cid + '/prompt'),
                SC.fetchWithAuth('/api/role/' + cid + '/meta'),
                SC.fetchWithAuth('/api/user/safeword'),
            ]);
            if (state.contact !== c) return;
            var promptData = results[0].ok ? await results[0].json().catch(function () { return {}; }) : {};
            var metaData = results[1].ok ? await results[1].json().catch(function () { return {}; }) : {};
            var safeData = results[2].ok ? await results[2].json().catch(function () { return {}; }) : {};
            if (state.contact !== c) return;
            setVal('rolePrompt', promptData.prompt || '');
            setVal('roleGreeting', metaData.greeting || '');
            setVal('roleFormat', metaData.format || '');
            setVal('roleScene', metaData.scene || '');
            setVal('roleAppearance', metaData.appearance || '');
            setVal('roleSafeword', safeData.safeword || '');
            setStatus('rolePersonaStatus', '', '');
        } catch (err) {
            if (err.message === '未授权' || err.message === '未登录') return;
            setStatus('rolePersonaStatus', '加载人设失败：' + err.message, 'error');
        }
    }
    function setVal(id, value) {
        var el = $(id); if (el) el.value = value;
    }
    function initPersona() {
        var save = $('saveRolePersona');
        if (!save) return;
        save.addEventListener('click', function () {
            var c = state.contact;
            if (!c) return;
            SC.runSave(save, async function () {
                var cid = encodeURIComponent(c.contact_id);
                var prompt = ($('rolePrompt') || {}).value || '';
                var meta = {
                    greeting: ($('roleGreeting') || {}).value || '',
                    format: ($('roleFormat') || {}).value || '',
                    scene: ($('roleScene') || {}).value || '',
                    appearance: ($('roleAppearance') || {}).value || '',
                };
                var safeword = (($('roleSafeword') || {}).value || '').trim();
                if (prompt.length > 20000) throw new Error('角色提示词不能超过 20000 字');
                if (safeword.length > 200) throw new Error('安全词不能超过 200 字');
                var rs = await Promise.all([
                    SC.fetchWithAuth('/api/role/' + cid + '/prompt', {
                        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: prompt }),
                    }),
                    SC.fetchWithAuth('/api/role/' + cid + '/meta', {
                        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta),
                    }),
                    SC.fetchWithAuth('/api/user/safeword', {
                        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ safeword: safeword }),
                    }),
                ]);
                var firstBad = null;
                for (var i = 0; i < rs.length; i++) {
                    if (!rs[i].ok) {
                        var errData = await rs[i].json().catch(function () { return {}; });
                        firstBad = errData.error || ('HTTP ' + rs[i].status);
                        break;
                    }
                }
                if (firstBad) throw new Error(firstBad);
                setStatus('rolePersonaStatus', '已保存', 'ok');
                return true;
            }, { loadingText: '保存中…', successText: '人设与安全已保存' });
        });
    }
    // ======================== 分区三：记忆星云 ========================
    function animateStat(el, target) {
        if (!el) return;
        if (el.__statRaf) cancelAnimationFrame(el.__statRaf);
        var from = Number(el.textContent) || 0;
        var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        if (from === target || reduce) {
            el.textContent = String(target);
            return;
        }
        var start = performance.now();
        var dur = 260;
        function step(now) {
            var p = Math.min(1, (now - start) / dur);
            var inv = 1 - p;
            var eased = 1 - inv * inv * inv;
            el.textContent = String(Math.round(from + (target - from) * eased));
            if (p < 1) el.__statRaf = requestAnimationFrame(step);
            else el.__statRaf = null;
        }
        el.__statRaf = requestAnimationFrame(step);
    }

    function renderStats(stats) {
        var s = stats || { total: 0, fresh: 0, fading: 0, critical: 0, forgotten: 0 };
        var box = $('memoryStats'); if (!box) return;
        Array.prototype.forEach.call(box.querySelectorAll('[data-stat]'), function (el) {
            var key = el.dataset.stat;
            animateStat(el, Number(s[key]) || 0);
        });
    }
    function sortedMemories() {
        var list = state.memories.slice();
        if (state.sort === 'last_accessed') {
            list.sort(function (a, b) {
                var ta = a.last_accessed_at ? String(a.last_accessed_at) : '';
                var tb = b.last_accessed_at ? String(b.last_accessed_at) : '';
                if (ta === tb) return Number(b.id) - Number(a.id);
                return tb.localeCompare(ta);
            });
        } else if (state.sort === 'risk') {
            list.sort(function (a, b) {
                var aForgot = a.forgotten_at ? 0 : 1;
                var bForgot = b.forgotten_at ? 0 : 1;
                if (aForgot !== bForgot) return aForgot - bForgot;
                return Number(a.clarity) - Number(b.clarity);
            });
        } else {
            list.sort(function (a, b) {
                var d = Number(b.importance) - Number(a.importance);
                if (d !== 0) return d;
                return Number(b.clarity) - Number(a.clarity);
            });
        }
        return list;
    }
    function renderList() {
        var ul = $('memoryList');
        if (!ul) return;
        if (!state.memories.length) {
            ul.innerHTML = '<li class="memory-list-empty">该角色还没有记忆。聊天累积到记忆窗口后会在这里出现，或可在管理后台手动新增。</li>';
            return;
        }
        var html = sortedMemories().map(function (m) {
            var level = m.clarity_level || 'forgotten';
            var summary = m.gist || m.summary || '（无摘要）';
            var pinned = Number(m.pinned) ? '<i class="fas fa-thumbtack" title="已钉住" aria-label="已钉住"></i>' : '';
            var selected = state.selectedId === m.id;
            return '<li>' +
                '<button type="button" class="memory-item level-' + esc(level) + (selected ? ' is-selected' : '') + '" data-memory-id="' + Number(m.id) + '"' +
                (selected ? ' aria-current="true"' : '') + '>' +
                    '<span class="memory-item-main">' +
                        '<span class="memory-item-summary">' + esc(summary) + '</span>' +
                        '<span class="memory-item-meta">' +
                            '<span class="memory-level level-' + esc(level) + '">' + esc(LEVEL_LABELS[level] || '记忆') + '</span>' +
                            '<span>鲜活度 ' + pct(m.clarity) + '</span>' +
                            '<span>重要度 ' + num2(m.importance) + '</span>' +
                            pinned +
                        '</span>' +
                    '</span>' +
                    '<span class="memory-item-date">' + esc(fmtTime(m.created_at).slice(0, 10)) + '</span>' +
                '</button>' +
            '</li>';
        }).join('');
        ul.innerHTML = html;
    }
    function markSelectedInList() {
        var ul = $('memoryList');
        if (!ul) return;
        Array.prototype.forEach.call(ul.querySelectorAll('.memory-item'), function (btn) {
            var selected = Number(btn.dataset.memoryId) === Number(state.selectedId);
            btn.classList.toggle('is-selected', selected);
            if (selected) btn.setAttribute('aria-current', 'true');
            else btn.removeAttribute('aria-current');
        });
    }
    function clearDetail() {
        state.selectedId = null;
        state.detail = null;
        state.edits = [];
        if (state.nebula) state.nebula.setSelected(null);
        var box = $('memoryDetail'); if (box) box.innerHTML = MODE_EMPTY;
        markSelectedInList();
    }
    // 只显示后端返回的 clarity / detail_clarity / clarity_level / detail_visibility
    function renderDetail(m, edits) {
        var box = $('memoryDetail'); if (!box) return;
        var level = m.clarity_level || 'forgotten';
        var levelLabel = LEVEL_LABELS[level] || '记忆';
        var vis = m.detail_visibility || 'gist-only';
        var archived = !!m.forgotten_at;
        var statusText = archived
            ? '已归档 / 已遗忘（' + esc(String(m.forgotten_at).slice(0, 10)) + '），不再参与检索与注入'
            : '未归档 · 当前分级：' + esc(levelLabel);
        var gist = m.gist || '';
        var bodyHtml;
        if (vis === 'gist-only') {
            bodyHtml = '<div class="memory-body-note">细节鲜活度 < 10%：只保留要点，正文细节已模糊不可读。</div>';
        } else {
            var foldedCls = vis === 'folded' ? ' is-folded' : '';
            bodyHtml = '<details class="memory-body-details' + foldedCls + '">' +
                '<summary>' + (vis === 'folded' ? '正文（细节鲜活度 < 30%，标灰折叠，点击展开）' : '正文（默认折叠，点击展开）') + '</summary>' +
                '<div class="memory-body-text">' + esc(m.content || '') + '</div>' +
            '</details>';
        }
        var editsHtml = '';
        if (Array.isArray(edits) && edits.length > 0) {
            editsHtml = '<details class="memory-edits"><summary>修订历史（' + edits.length + '）</summary>' +
                '<ul class="memory-edits-list">' +
                edits.map(function (e) {
                    var reason = e.reason === 'reconsolidation'
                        ? '再巩固自动精简（细节模糊时用要点重写正文）'
                        : (e.reason ? String(e.reason) : '手动修正');
                    return '<li>' +
                        '<div class="memory-edit-meta">' + esc(fmtTime(e.created_at)) + ' · ' + esc(reason) + '</div>' +
                        '<div class="memory-edit-old">旧：' + esc(e.old_content || '') + '</div>' +
                        '<div class="memory-edit-new">新：' + esc(e.new_content || '') + '</div>' +
                    '</li>';
                }).join('') +
                '</ul></details>';
        }
        box.innerHTML =
            '<div class="memory-detail-head">' +
                '<strong>记忆 #' + Number(m.id) + '</strong>' +
                '<span class="memory-level level-' + esc(level) + '">' + esc(levelLabel) + '</span>' +
                (Number(m.pinned) ? '<span class="memory-pin-flag"><i class="fas fa-thumbtack" aria-hidden="true"></i> 已钉住</span>' : '') +
            '</div>' +
            '<div class="memory-detail-meta">' +
                '<div><span>创建时间</span><b>' + esc(fmtTime(m.created_at)) + '</b></div>' +
                '<div><span>最近访问</span><b>' + esc(m.last_accessed_at ? String(m.last_accessed_at).slice(0, 10) : '从未') + '</b></div>' +
                '<div><span>要点鲜活度</span><b>' + pct(m.clarity) + '</b></div>' +
                '<div><span>细节鲜活度</span><b>' + pct(m.detail_clarity) + '</b></div>' +
                '<div><span>重要度</span><b>' + num2(m.importance) + '</b></div>' +
                '<div><span>稳定度</span><b>' + num2(m.stability) + '</b></div>' +
                '<div><span>语义命中</span><b>' + Number(m.access_count || 0) + ' 次</b></div>' +
                '<div><span>用户确认</span><b>' + Number(m.reinforcement_count || 0) + ' 次</b></div>' +
                '<div><span>情绪</span><b>' + esc(m.emotion || '—') + '</b></div>' +
            '</div>' +
            '<div class="memory-status-note">' + statusText + '</div>' +
            '<div class="memory-gist"><span>要点</span><p>' + esc(gist || '（无要点）') + '</p></div>' +
            bodyHtml +
            editsHtml +
            '<div class="memory-actions">' +
                '<button type="button" class="studio-btn" id="memPinBtn"><i class="fas fa-thumbtack" aria-hidden="true"></i> ' + (Number(m.pinned) ? '取消钉住' : '钉住') + '</button>' +
                '<button type="button" class="studio-btn" id="memEditToggle"><i class="fas fa-pen" aria-hidden="true"></i> 编辑正文</button>' +
                '<button type="button" class="studio-btn" id="memParamsToggle" aria-expanded="false"><i class="fas fa-sliders" aria-hidden="true"></i> 调整重要度 / 稳定度</button>' +
                '<button type="button" class="studio-btn" id="memArchiveBtn"><i class="fas fa-box-archive" aria-hidden="true"></i> ' + (archived ? '恢复' : '归档 / 遗忘') + '</button>' +
                '<button type="button" class="studio-btn danger" id="memDeleteBtn"><i class="fas fa-trash-can" aria-hidden="true"></i> 删除</button>' +
            '</div>' +
            '<div class="memory-edit-form" id="memEditForm" hidden>' +
                '<label for="memEditContent">编辑正文（保存后鲜活度与细节鲜活度重置为 100%，并写入修订历史）</label>' +
                '<textarea id="memEditContent" class="studio-input pages-textarea" rows="4" maxlength="2000">' + esc(m.content || '') + '</textarea>' +
                '<label for="memEditReason">纠错原因（可选，最多 200 字）</label>' +
                '<input type="text" id="memEditReason" class="studio-input" maxlength="200" placeholder="例如：记错了 / 已过时">' +
                '<div class="pages-form-foot">' +
                    '<button type="button" class="studio-btn primary" id="memSaveEdit"><i class="fas fa-save" aria-hidden="true"></i> 保存正文</button>' +
                    '<button type="button" class="studio-btn" id="memCancelEdit">取消</button>' +
                '</div>' +
            '</div>' +
            '<div class="memory-edit-form memory-params-form" id="memParamsForm" hidden>' +
                paramFields(m) +
                '<p class="studio-hint">只影响后续衰减结算，不会回改当前鲜活度。</p>' +
                '<div class="pages-form-foot">' +
                    '<button type="button" class="studio-btn primary" id="memSaveParams"><i class="fas fa-save" aria-hidden="true"></i> 保存参数</button>' +
                    '<button type="button" class="studio-btn" id="memCancelParams">取消</button>' +
                '</div>' +
            '</div>';
        bindDetailEvents(m);
    }
    function paramFields(m) {
        var defs = [
            { id: 'memEditImportance', label: '重要度', hint: '0 ~ 1，越高越重要', max: 1, val: num2(m.importance) },
            { id: 'memEditStability', label: '稳定度', hint: '0 ~ 0.95，越高越抗遗忘', max: 0.95, val: num2(m.stability) },
        ];
        return defs.map(function (d) {
            return '<div class="memory-param"><div class="memory-param-head"><label for="' + d.id + '">' + d.label + '<small>' + d.hint + '</small></label>' +
                '<input type="number" id="' + d.id + '" class="studio-input memory-param-num" min="0" max="' + d.max + '" step="0.01" inputmode="decimal" value="' + d.val + '"></div>' +
                '<input type="range" id="' + d.id + 'Range" class="memory-param-range" min="0" max="' + d.max + '" step="0.01" value="' + d.val + '" aria-label="' + d.label + '滑块"></div>';
        }).join('');
    }
    // 滑块与数字输入双向同步（数值非法时忽略，交给保存时校验）
    function bindParamPair(numId, rangeId) {
        var num = $(numId), range = $(rangeId);
        if (!num || !range) return;
        range.addEventListener('input', function () { num.value = Number(range.value).toFixed(2); });
        num.addEventListener('input', function () {
            var v = Number(num.value);
            if (!isFinite(v)) return;
            range.value = String(Math.min(Number(range.max), Math.max(Number(range.min), v)));
        });
    }
    function bindDetailEvents(m) {
        var id = Number(m.id);
        var pinBtn = $('memPinBtn'); if (pinBtn) {
            pinBtn.addEventListener('click', function () {
                SC.runSave(pinBtn, async function () {
                    await putMemory(id, { pinned: Number(m.pinned) ? 0 : 1 });
                    return true;
                }, {
                    loadingText: '处理中…',
                    successText: Number(m.pinned) ? '已取消钉住' : '已钉住（永不衰减）',
                    onSuccess: function () { refreshMemoryAndOverview(id); },
                });
            });
        }
        var editToggle = $('memEditToggle'), editForm = $('memEditForm');
        if (editToggle && editForm) {
            editToggle.addEventListener('click', function () {
                editForm.hidden = !editForm.hidden;
                if (!editForm.hidden) {
                    var ta = $('memEditContent'); if (ta) ta.focus();
                }
            });
        }
        var cancelEdit = $('memCancelEdit');
        if (cancelEdit && editForm) cancelEdit.addEventListener('click', function () { editForm.hidden = true; });
        var saveEdit = $('memSaveEdit'); if (saveEdit) {
            saveEdit.addEventListener('click', function () {
                SC.runSave(saveEdit, async function () {
                    var content = (($('memEditContent') || {}).value || '').trim();
                    if (!content) throw new Error('记忆内容不能为空');
                    if (content.length > 2000) throw new Error('记忆内容过长（最多 2000 字）');
                    var payload = { content: content };
                    var reason = (($('memEditReason') || {}).value || '').trim();
                    if (reason) payload.reason = reason;
                    await putMemory(id, payload);
                    return true;
                }, {
                    loadingText: '保存中…',
                    successText: '正文已保存，鲜活度已重置',
                    onSuccess: function () { refreshMemoryAndOverview(id); },
                });
            });
        }
        bindParamPair('memEditImportance', 'memEditImportanceRange');
        bindParamPair('memEditStability', 'memEditStabilityRange');
        var paramsToggle = $('memParamsToggle'), paramsForm = $('memParamsForm');
        if (paramsToggle && paramsForm) {
            paramsToggle.addEventListener('click', function () {
                paramsForm.hidden = !paramsForm.hidden;
                paramsToggle.setAttribute('aria-expanded', paramsForm.hidden ? 'false' : 'true');
            });
        }
        var cancelParams = $('memCancelParams');
        if (cancelParams && paramsForm) cancelParams.addEventListener('click', function () { paramsForm.hidden = true; });
        var saveParams = $('memSaveParams'); if (saveParams) {
            saveParams.addEventListener('click', function () {
                SC.runSave(saveParams, async function () {
                    var importance = Number(($('memEditImportance') || {}).value);
                    var stability = Number(($('memEditStability') || {}).value);
                    if (!isFinite(importance) || importance < 0 || importance > 1) throw new Error('重要度需在 0 ~ 1 之间');
                    if (!isFinite(stability) || stability < 0 || stability > 0.95) throw new Error('稳定度需在 0 ~ 0.95 之间');
                    await putMemory(id, { importance: importance, stability: stability });
                    return true;
                }, {
                    loadingText: '保存中…',
                    successText: '参数已保存（仅影响后续衰减）',
                    onSuccess: function () { refreshMemoryAndOverview(id); },
                });
            });
        }
        var archiveBtn = $('memArchiveBtn'); if (archiveBtn) {
            archiveBtn.addEventListener('click', async function () {
                var willArchive = !m.forgotten_at;
                if (willArchive && typeof window.showConfirm === 'function') {
                    var ok = await window.showConfirm('归档后这条记忆不再参与检索与注入，可在详情面板随时恢复。确定归档？', '归档记忆', '归档', '取消');
                    if (!ok) return;
                }
                SC.runSave(archiveBtn, async function () {
                    await putMemory(id, { archived: willArchive });
                    return true;
                }, {
                    loadingText: '处理中…',
                    successText: willArchive ? '已归档（记入已遗忘）' : '已恢复，鲜活度重置为 100%',
                    onSuccess: function () { refreshMemoryAndOverview(id); },
                });
            });
        }
        var delBtn = $('memDeleteBtn'); if (delBtn) {
            delBtn.addEventListener('click', async function () {
                if (typeof window.showConfirm === 'function') {
                    var ok = await window.showConfirm('删除后无法恢复（同时清理向量与修订历史）。确定删除这条记忆？', '删除记忆', '删除', '取消');
                    if (!ok) return;
                }
                SC.runSave(delBtn, async function () {
                    var c = state.contact;
                    var res = await SC.fetchWithAuth('/api/memory/' + id + '?contact=' + encodeURIComponent(c ? c.contact_id : ''), { method: 'DELETE' });
                    var data = await res.json().catch(function () { return {}; });
                    if (!res.ok) throw new Error(data.error || '删除失败');
                    return true;
                }, {
                    loadingText: '删除中…',
                    successText: '记忆已删除',
                    onSuccess: function () {
                        clearDetail();
                        loadOverview(state.contact);
                    },
                });
            });
        }
    }
    async function putMemory(id, payload) {
        var body = Object.assign({}, payload || {});
        if (state.contact) body.contact = state.contact.contact_id;
        var res = await SC.fetchWithAuth('/api/memory/' + id, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(data.error || '操作失败');
        return data;
    }
    async function refreshMemoryAndOverview(id) {
        await loadOverview(state.contact);
        if (!state.contact) return;
        var exists = state.memories.some(function (m) { return Number(m.id) === Number(id); });
        if (!exists) {
            clearDetail();
            return;
        }
        await loadDetail(id);
    }
    async function loadDetail(id) {
        var c = state.contact;
        if (!c) return;
        var box = $('memoryDetail');
        if (box) box.innerHTML = '<div class="memory-detail-empty"><i class="fas fa-spinner fa-spin"></i> 加载记忆详情…</div>';
        try {
            var res = await SC.fetchWithAuth('/api/memory/' + encodeURIComponent(id) + '?contact=' + encodeURIComponent(c.contact_id));
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) throw new Error(data.error || '加载记忆详情失败');
            if (state.contact !== c || Number(state.selectedId) !== Number(id)) return;
            state.detail = data.memory;
            state.edits = data.edits || [];
            renderDetail(data.memory, state.edits);
        } catch (err) {
            if (err.message === '未授权' || err.message === '未登录') return;
            if (box) box.innerHTML = '<div class="memory-detail-empty">加载失败：' + esc(err.message) + '</div>';
        }
    }
    async function selectMemory(id) {
        var c = state.contact;
        if (!c) return;
        var numId = Number(id);
        if (!numId) return;
        state.selectedId = numId;
        if (state.nebula) {
            state.nebula.setSelected(numId);
            state.nebula.focus(numId);
        }
        markSelectedInList();
        await loadDetail(numId);
    }
    async function loadOverview(contact) {
        if (!contact) return;
        var c = contact;
        try {
            var res = await SC.fetchWithAuth('/api/memory/overview?contact=' + encodeURIComponent(c.contact_id));
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) throw new Error(data.error || '加载记忆总览失败');
            if (state.contact !== c) return;
            state.overview = data;
            state.memories = Array.isArray(data.memories) ? data.memories : [];
            renderStats(data.stats || {});
            renderTopBar();
            renderList();
            if (state.nebula) {
                state.nebula.setData(state.memories);
                if (state.selectedId) state.nebula.setSelected(state.selectedId);
            }
            if (state.selectedId && !state.memories.some(function (m) { return Number(m.id) === Number(state.selectedId); })) {
                clearDetail();
            }
            setStatus('memoryStatus', '共 ' + state.memories.length + ' 条记忆 · 已按今日（' + (data.today || '') + '）结算', 'ok');
        } catch (err) {
            if (err.message === '未授权' || err.message === '未登录') return;
            if (state.contact !== c) return;
            state.memories = [];
            renderStats({});
            renderList();
            if (state.nebula) state.nebula.setData([]);
            setStatus('memoryStatus', '加载记忆失败：' + err.message, 'error');
            var box = $('memoryDetail');
            if (box && !state.selectedId) box.innerHTML = MODE_EMPTY;
        }
    }
    function initMemorySection() {
        try {
            state.nebula = window.MemoryNebula.create({
                canvas: $('memoryNebula'),
                container: $('nebulaStage'),
                reducedMotion: !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
                onSelect: function (id) { selectMemory(id); },
                onBackgroundSelect: function () { clearDetail(); },
            });
        } catch (e) {
            state.nebula = null;
            setStatus('memoryStatus', '星云渲染不可用（已保留键盘可操作列表）：' + e.message, 'warn');
        }
        var list = $('memoryList');
        if (list) {
            list.addEventListener('click', function (e) {
                var btn = e.target.closest('.memory-item');
                if (!btn) return;
                selectMemory(btn.dataset.memoryId);
            });
        }
        var sort = $('memorySort');
        if (sort) {
            sort.addEventListener('change', function () {
                state.sort = sort.value;
                renderList();
            });
        }
        var refresh = $('memoryRefresh');
        if (refresh) {
            refresh.addEventListener('click', function () {
                SC.runSave(refresh, async function () {
                    await loadOverview(state.contact);
                    if (state.selectedId) await loadDetail(state.selectedId);
                    return true;
                }, { loadingText: '刷新中…' });
            });
        }
    }
    // ======================== 角色切换与初始化 ========================
    async function selectContact(contact) {
        if (!contact) return;
        state.contact = contact;
        state.overview = null;
        state.memories = [];
        state.selectedId = null;
        state.detail = null;
        state.edits = [];
        if (state.nebula) {
            state.nebula.setData([]);
            state.nebula.setSelected(null);
        }
        syncUrl(contact);
        renderTopBar();
        fillBasics(contact);
        setStatus('roleBasicsStatus', '', '');
        setStatus('rolePersonaStatus', '', '');
        setStatus('memoryStatus', '正在加载记忆星云…', '');
        clearDetail();
        renderStats({});
        var list = $('memoryList');
        if (list) list.innerHTML = '<li class="memory-list-empty"><i class="fas fa-spinner fa-spin"></i> 加载中…</li>';
        setStatus('roleStatus', '当前角色：' + (contact.display_name || contact.contact_id), '');
        await Promise.all([loadPersona(contact), loadOverview(contact)]);
    }
    async function init() {
        document.querySelectorAll('[data-app-version]').forEach(function (el) {
            el.textContent = 'v' + (window.APP_VERSION || '');
        });
        initBasics();
        initPersona();
        initMemorySection();
        try {
            var res = await SC.fetchWithAuth('/api/contacts');
            var data = await res.json().catch(function () { return []; });
            if (!res.ok || !Array.isArray(data)) throw new Error((data && data.error) || '加载角色失败');
            state.contacts = data.filter(function (c) { return c && c.contact_type === 'ai'; });
        } catch (err) {
            if (err.message === '未授权' || err.message === '未登录') return;
            setStatus('roleStatus', '加载角色失败：' + err.message, 'error');
            return;
        }
        if (!state.contacts.length) {
            setStatus('roleStatus', '还没有 AI 角色，请先到管理后台创建角色后再回来。', 'warn');
            var sel = $('roleSelect');
            if (sel) { sel.innerHTML = '<option value="">暂无 AI 角色</option>'; sel.disabled = true; }
            return;
        }
        var wanted = '';
        try { wanted = new URLSearchParams(window.location.search).get('contact') || ''; } catch (e) { wanted = ''; }
        var target = state.contacts.find(function (c) { return c.contact_id === wanted; }) || state.contacts[0];
        await selectContact(target);
        var select = $('roleSelect');
        if (select) {
            select.addEventListener('change', function () {
                var next = state.contacts.find(function (c) { return c.contact_id === select.value; });
                if (next) selectContact(next);
            });
        }
    }
    init();
})();
