// static/js/memory-nebula.js
// ============================================================
// 角色记忆星图（1.2.0 重做：单色墨星 · 形状编码 · 阈值刻度环）
// ------------------------------------------------------------
// 设计取向：和站点主题一致——纯黑白灰，不引入任何色相。
//   - 颜色全部运行时读取主题 CSS 变量（--text-primary / --text-secondary /
//     --text-tertiary / --enh-accent），因此明暗主题与 accent 配色自动跟随；
//     暗色下墨色是浅色（发光感），亮色下墨色是深色（墨点感），同一套代码。
//   - 分级不靠色相，改用「形状 + 浓度 + 位置」三重编码（色弱也能读）：
//       鲜活      实心圆 + 四芒（越鲜活越实、芒越长）
//       衰减中    实心圆（无芒）
//       濒临遗忘  空心环 + 小内核
//       已遗忘    极淡的小空心点，落在最外圈归档带
//       已钉住    菱形外框（pinned 永不衰减）
//   - 半径 = 1 - clarity（线性），三道环正好落在 70% / 30% / 10% 分级边界上，
//     左侧一把不随自转的刻度尺标出百分比；盘面读起来像一张天文星图。
//   - 不使用加色混合 / 模糊光晕 / 渐变精灵：全部是矢量描边与填充，边缘锐利。
// 交互：
//   - 拖拽旋转视角；世界持续缓慢自转（减少动态效果时关闭）
//   - 悬停显示摘要 Tooltip；点击星点：摄像机平移飞到该星正前方并持续跟随它（爆闪一下），
//     其他星星不受影响继续转动；点击空白星空镜头拉回全景并取消选中（回调 onBackgroundSelect()）
//   - 对外 API：MemoryNebula.create({ canvas, container, onSelect, onBackgroundSelect, reducedMotion })
//     setData(list) / focus(id) / blur() / setSelected(id) / resize() / destroy()
// 所有文本通过 textContent 写入 Tooltip，不拼接未转义 HTML；前端不重算衰减，只展示后端返回值。
// ============================================================
(function () {
    'use strict';

    var TAU = Math.PI * 2;
    var GOLDEN_ANGLE = 2.399963229728653;   // 黄金角：让相邻 id 的星在角度上自然错开
    var LEVEL_LABELS = { fresh: '鲜活', fading: '衰减中', critical: '濒临遗忘', forgotten: '已遗忘' };

    // 分级阈值环：半径由 clarity 线性映射，环半径 = radiusOfClarity(阈值)
    //   70% 鲜活线（实线）/ 30% 衰减线（实线）/ 10% 遗忘线（虚线）/ 0 归档边界（虚线，最淡）
    var THRESHOLDS = [
        { clarity: 0.7, label: '70%', dash: false, weight: 1 },
        { clarity: 0.3, label: '30%', dash: false, weight: 1 },
        { clarity: 0.1, label: '10%', dash: true, weight: 1.25 }
    ];

    function clamp(n, min, max, fallback) {
        n = Number(n);
        if (!isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    }

    // 32 位整数哈希（确定性），供坐标生成
    function hash32(n) {
        var x = (Number(n) || 1) | 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
        x = x ^ (x >>> 16);
        return x >>> 0;
    }

    function rnd(seed) {
        return (hash32(seed) >>> 0) / 4294967296;
    }

    function levelOf(m) {
        if (m && typeof m.clarity_level === 'string' && LEVEL_LABELS[m.clarity_level]) return m.clarity_level;
        if (m && m.forgotten_at) return 'forgotten';
        var c = clamp(m && m.clarity, 0.05, 1, 1);
        if (c >= 0.7) return 'fresh';
        if (c >= 0.3) return 'fading';
        if (c >= 0.1) return 'critical';
        return 'forgotten';
    }

    // 半径线性映射：clarity 1 → 0.04（盘心），clarity 0 → 1.0（归档边界）
    function radiusOfClarity(c) {
        return 0.04 + 0.96 * (1 - c);
    }

    function buildStar(m) {
        var id = Number(m && m.id) || 0;
        var clarity = clamp(m && m.clarity, 0.05, 1, 1);
        var importance = clamp(m && m.importance, 0, 1, 0.5);
        var level = levelOf(m);
        var forgotten = level === 'forgotten' || !!(m && m.forgotten_at);
        // 半径只由鲜活度决定：鲜活聚在盘心，快忘的飘向外缘；已遗忘落在归档边界之外的尘埃带
        var rad = forgotten ? (1.07 + 0.10 * rnd(id * 31 + 7)) : radiusOfClarity(clarity);
        // 角度：黄金角按 id 展开 + 少量抖动，同半径上不会挤成一团，也不造假旋臂
        var theta = id * GOLDEN_ANGLE + (rnd(id * 7919 + 11) - 0.5) * 0.5;
        var thick = 0.05 * (1 - 0.6 * Math.min(1, rad));   // 盘心略厚、外盘薄
        var y = (rnd(id * 104729 + 23) + rnd(id * 15485863 + 29) - 1) * thick;
        return {
            id: id,
            memory: m,
            x: Math.cos(theta) * rad,
            y: y,
            z: Math.sin(theta) * rad,
            level: level,
            baseRadius: forgotten ? 1.1 : (1.7 + 3.5 * importance),
            forgotten: forgotten,
            pinned: Number(m && m.pinned) === 1,
            clarity: clarity
        };
    }

    // ---------- 主题令牌（颜色全部来自 CSS 变量，不写死色值） ----------
    function parseColor(str) {
        if (!str) return null;
        var s = String(str).trim();
        var m;
        if ((m = /^#([0-9a-f]{3,8})$/i.exec(s))) {
            var h = m[1];
            if (h.length === 3 || h.length === 4) {
                h = h.split('').map(function (c) { return c + c; }).join('');
            }
            if (h.length !== 6 && h.length !== 8) return null;
            return [
                parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16),
                h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
            ];
        }
        if ((m = /^rgba?\(([^)]+)\)$/i.exec(s))) {
            var p = m[1].split(/[,\s/]+/).filter(Boolean);
            if (p.length < 3) return null;
            var a = 1;
            if (p.length > 3) a = p[3].indexOf('%') >= 0 ? parseFloat(p[3]) / 100 : parseFloat(p[3]);
            var out = [parseFloat(p[0]), parseFloat(p[1]), parseFloat(p[2]), isFinite(a) ? a : 1];
            return isFinite(out[0]) && isFinite(out[1]) && isFinite(out[2]) ? out : null;
        }
        return null;
    }

    function rgba(c, a) {
        var al = clamp(a * (c[3] === undefined ? 1 : c[3]), 0, 1, 0);
        return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + al.toFixed(3) + ')';
    }

    function readTokens(dark, fontFamily) {
        var cs = null;
        try { cs = window.getComputedStyle(document.documentElement); } catch (e) { cs = null; }
        function pick(name, fb) {
            if (!cs) return fb;
            var c = parseColor((cs.getPropertyValue(name) || '').trim());
            return c || fb;
        }
        var ink = pick('--text-primary', dark ? [242, 242, 242, 1] : [28, 28, 28, 1]);
        return {
            ink: ink,
            inkSoft: pick('--text-secondary', dark ? [154, 154, 154, 1] : [139, 139, 139, 1]),
            inkFaint: pick('--text-tertiary', dark ? [138, 138, 138, 1] : [118, 118, 118, 1]),
            accent: pick('--enh-accent', ink),
            bg: pick('--chat-bg', pick('--card-bg', dark ? [11, 11, 11, 1] : [242, 242, 242, 1])),
            dark: dark,
            font: fontFamily || 'system-ui, sans-serif'
        };
    }

    // 背景装饰尘埃（与记忆无关，仅营造纵深；纯墨色，随视角 / 自转有视差）
    var DUST = [];
    for (var di = 0; di < 120; di++) {
        DUST.push({
            x: rnd(di * 97 + 3), y: rnd(di * 131 + 7), z: 0.25 + 0.75 * rnd(di * 173 + 11),
            s: 0.4 + 0.8 * rnd(di * 211 + 13), a: 0.08 + 0.2 * rnd(di * 257 + 17),
            p: rnd(di * 307 + 19) * TAU
        });
    }

    function create(options) {
        var opts = options || {};
        var canvas = opts.canvas;
        var container = opts.container || (canvas && canvas.parentElement);
        if (!canvas || !container || !canvas.getContext) return null;
        var ctx = canvas.getContext('2d');

        var reducedMotion = !!opts.reducedMotion;
        var stars = [], byId = {}, projected = [];
        var sizeK = 1;                // 星点大小随总数自适应（稀疏放大、密集缩小）
        var selectedId = null, hoveredId = null;
        var width = 0, height = 0, dpr = 1;
        var rafId = null, destroyed = false, running = false, lastTime = 0;

        // 相机状态：angleY / angleX 为视角；cam* 为注视点（世界坐标，含自转）
        var FOCUS_ZOOM = 1.7;
        var angleY = -0.35, angleX = 0.82, zoom = 1;
        var spin = 0;                 // 世界自转角：聚焦时其他星星继续转
        var camX = 0, camY = 0, camZ = 0;
        var targetZoom = null, focusLocked = false, focusId = null;
        var flashId = null, flashStart = 0;

        // 主题令牌缓存（主题 / 配色切换时重读）
        var tokens = null, themeStamp = '';

        // 拖拽状态
        var dragging = false, pointerId = null;
        var lastPX = 0, lastPY = 0, moved = 0;

        var tooltip = document.createElement('div');
        tooltip.className = 'nebula-tooltip';
        tooltip.hidden = true;
        container.appendChild(tooltip);

        function resize() {
            var rect = container.getBoundingClientRect();
            width = Math.max(120, Math.round(rect.width));
            height = Math.max(180, Math.round(rect.height));
            dpr = Math.min(2.5, window.devicePixelRatio || 1);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            canvas.style.width = width + 'px';
            canvas.style.height = height + 'px';
        }

        function syncTokens() {
            var el = document.documentElement;
            var stamp = (el.getAttribute('data-theme') || '') + '|' + (el.getAttribute('data-accent') || '');
            if (tokens && stamp === themeStamp) return;
            themeStamp = stamp;
            var font = '';
            try { font = window.getComputedStyle(container).fontFamily; } catch (e) { font = ''; }
            tokens = readTokens(el.getAttribute('data-theme') === 'dark', font);
        }

        // 先把星点按世界自转角 spin 绕 Y 轴旋转，再交给相机（angleY / angleX）
        function spinPoint(star) {
            var cs = Math.cos(spin), ss = Math.sin(spin);
            return { x: star.x * cs + star.z * ss, y: star.y, z: -star.x * ss + star.z * cs };
        }

        function viewSize() {
            return Math.min(width * 0.39, height * 0.64) * zoom;
        }

        function projectRaw(x, y, z) {
            var x0 = x - camX, y0 = y - camY, z0 = z - camZ;
            var cosY = Math.cos(angleY), sinY = Math.sin(angleY);
            var x1 = x0 * cosY - z0 * sinY;
            var z1 = x0 * sinY + z0 * cosY;
            var cosX = Math.cos(angleX), sinX = Math.sin(angleX);
            var y2 = y0 * cosX - z1 * sinX;
            var z2 = y0 * sinX + z1 * cosX;
            var f = 4.2;
            var scale = f / Math.max(0.8, f + z2);
            var view = viewSize();
            return { sx: width / 2 + x1 * scale * view, sy: height / 2 + y2 * scale * view, depth: z2, scale: scale, view: view };
        }

        function project(star) {
            var pt = spinPoint(star);
            var p = projectRaw(pt.x, pt.y, pt.z);
            p.star = star;
            p.r = Math.max(1.1, star.baseRadius * sizeK * p.scale * Math.min(1.5, Math.max(0.7, p.view / 300)));
            return p;
        }

        // 环上取点（环是旋转对称的，不随自转变化，所以不套 spinPoint）
        function ringPoints(R, n) {
            var pts = [];
            for (var k = 0; k <= n; k++) {
                var t = (k / n) * TAU;
                pts.push(projectRaw(Math.cos(t) * R, 0, Math.sin(t) * R));
            }
            return pts;
        }

        function strokeRing(pts, far, alpha, dashed) {
            ctx.beginPath();
            for (var k = 0; k < pts.length - 1; k++) {
                var a = pts[k], b = pts[k + 1];
                if ((a.depth + b.depth > 0) !== far) continue;
                ctx.moveTo(a.sx, a.sy);
                ctx.lineTo(b.sx, b.sy);
            }
            ctx.strokeStyle = rgba(tokens.inkFaint, alpha);
            ctx.lineWidth = 1;
            ctx.setLineDash(dashed ? [3, 6] : []);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // 刻度盘：钉在 10% 遗忘线上，72 道短刻度、每 30° 一道长的
        function drawDial() {
            var R0 = radiusOfClarity(0.1);
            ctx.beginPath();
            for (var i = 0; i < 72; i++) {
                var t = (i / 72) * TAU;
                var len = (i % 6 === 0) ? 0.05 : 0.024;
                var a = projectRaw(Math.cos(t) * R0, 0, Math.sin(t) * R0);
                var b = projectRaw(Math.cos(t) * (R0 + len), 0, Math.sin(t) * (R0 + len));
                ctx.moveTo(a.sx, a.sy);
                ctx.lineTo(b.sx, b.sy);
            }
            ctx.strokeStyle = rgba(tokens.inkFaint, 0.3);
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        // 左侧刻度尺：方向取「相机偏航的屏幕左方」，不随世界自转，标签始终正对读者
        function drawRuler() {
            var dx = -Math.cos(angleY), dz = Math.sin(angleY);
            var o = projectRaw(0, 0, 0);
            var e = projectRaw(dx * 1.06, 0, dz * 1.06);
            ctx.beginPath();
            ctx.moveTo(o.sx, o.sy);
            ctx.lineTo(e.sx, e.sy);
            ctx.strokeStyle = rgba(tokens.inkFaint, 0.24);
            ctx.lineWidth = 1;
            ctx.stroke();

            for (var i = 0; i < THRESHOLDS.length; i++) {
                var R = radiusOfClarity(THRESHOLDS[i].clarity);
                var p = projectRaw(dx * R, 0, dz * R);
                ctx.beginPath();
                ctx.moveTo(p.sx, p.sy - 4);
                ctx.lineTo(p.sx, p.sy + 4);
                ctx.strokeStyle = rgba(tokens.inkFaint, 0.55);
                ctx.lineWidth = 1;
                ctx.stroke();
            }
        }

        // 刻度文字画在所有星点之上，并带底色描边，压在星上也读得清
        function drawRingLabels() {
            var dx = -Math.cos(angleY), dz = Math.sin(angleY);
            ctx.font = '500 10px ' + tokens.font;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = rgba(tokens.bg, 0.92);
            for (var i = 0; i < THRESHOLDS.length; i++) {
                var label = THRESHOLDS[i].label;
                if (!label) continue;
                var p = projectRaw(dx * radiusOfClarity(THRESHOLDS[i].clarity), 0, dz * radiusOfClarity(THRESHOLDS[i].clarity));
                if (p.sx < 30 || p.sx > width - 6 || p.sy < 8 || p.sy > height - 8) continue;
                ctx.strokeText(label, p.sx - 8, p.sy);
                ctx.fillStyle = rgba(tokens.inkFaint, 1);
                ctx.fillText(label, p.sx - 8, p.sy);
            }
        }

        function drawDust(now) {
            var spanX = width + 40, spanY = height + 40;
            ctx.fillStyle = rgba(tokens.inkFaint, 1);
            for (var i = 0; i < DUST.length; i++) {
                var d = DUST[i];
                var ox = (angleY * 30 + spin * 12) * d.z;
                var oy = angleX * 30 * d.z;
                var px = (((d.x * spanX + ox) % spanX) + spanX) % spanX - 20;
                var py = (((d.y * spanY + oy) % spanY) + spanY) % spanY - 20;
                var tw = reducedMotion ? 1 : 0.7 + 0.3 * Math.sin(now / (900 + d.z * 700) + d.p);
                ctx.globalAlpha = d.a * tw;
                ctx.beginPath();
                ctx.arc(px, py, d.s, 0, TAU);
                ctx.fill();
            }
            ctx.globalAlpha = 1;
        }

        // 阈值环 + 刻度盘 + 刻度尺（不画中心点）
        function drawCenter() {
            var rings = THRESHOLDS;
            for (var i = 0; i < rings.length; i++) {
                var R = radiusOfClarity(rings[i].clarity);
                var pts = ringPoints(R, 120);
                // 远半环更淡、近半环更实，暗示盘面前后关系
                strokeRing(pts, true, 0.15 * rings[i].weight, rings[i].dash);
                strokeRing(pts, false, 0.34 * rings[i].weight, rings[i].dash);
            }
            drawDial();
            drawRuler();
        }

        function drawEmptyHint() {
            ctx.font = '500 12px ' + tokens.font;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = rgba(tokens.inkFaint, 0.9);
            ctx.fillText('还没有记忆', width / 2, height / 2);
        }

        // 四芒：两枚细长菱形，纯矢量、边缘锐利（不用模糊精灵）
        function drawFlare(x, y, len, halfW, color) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(x - len, y); ctx.lineTo(x, y - halfW);
            ctx.lineTo(x + len, y); ctx.lineTo(x, y + halfW);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(x, y - len); ctx.lineTo(x + halfW, y);
            ctx.lineTo(x, y + len); ctx.lineTo(x - halfW, y);
            ctx.closePath();
            ctx.fill();
        }

        function drawStar(p, isHovered, isSelected, now, flash) {
            var s = p.star;
            var ink = tokens.ink;
            var depthShade = 1 - 0.34 * clamp((p.depth + 1) / 2, 0, 1, 0.5);   // 远处更淡
            var b = s.forgotten ? 0 : s.clarity;                                // 鲜活度
            var active = isHovered || isSelected;
            var r = p.r * (0.72 + 0.5 * b) * (active ? 1.18 : 1);
            // 每颗星按 id 错开相位的轻微闪烁（鲜活星更明显）
            var twinkle = (reducedMotion || s.forgotten) ? 0
                : (0.5 + 0.5 * Math.sin(now / (820 + (s.id % 5) * 90) + s.id * 1.7)) * 0.14 * b;
            var lift = active ? 2.6 : 1;   // 悬停 / 选中时提亮，遗忘的星也看得见

            if (s.forgotten) {
                // 已遗忘：只剩一圈极淡的小空心点
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, Math.max(1.2, r * 0.55), 0, TAU);
                ctx.strokeStyle = rgba(ink, Math.min(1, 0.24 * depthShade * lift));
                ctx.lineWidth = 1;
                ctx.stroke();
            } else if (s.level === 'critical') {
                // 濒临遗忘：空心环 + 一个小内核（「快漏掉了」）
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, Math.max(2, r * 0.95), 0, TAU);
                ctx.strokeStyle = rgba(ink, Math.min(1, 0.92 * depthShade));
                ctx.lineWidth = Math.max(1, r * 0.24);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, Math.max(0.7, r * 0.26), 0, TAU);
                ctx.fillStyle = rgba(ink, Math.min(1, 0.85 * depthShade));
                ctx.fill();
            } else {
                // 鲜活 / 衰减中：实心墨点；越鲜活越实、越大
                // 四芒只给鲜活星（clarity ≥ 0.7），正好等于「70% 环以内」——环就是星芒的边界
                if (b >= 0.7) {
                    var len = r * (1.8 + 2.0 * b) * (1 + twinkle * 1.6);
                    drawFlare(p.sx, p.sy, len, Math.max(0.45, r * 0.17),
                        rgba(ink, Math.min(1, (0.28 + 0.32 * b) * depthShade)));
                }
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, Math.max(1, r), 0, TAU);
                ctx.fillStyle = rgba(ink, Math.min(1, (0.36 + 0.64 * Math.pow(b, 1.25) + twinkle) * depthShade));
                ctx.fill();
            }

            // 已钉住：菱形外框（pinned 永不衰减）
            if (s.pinned && !s.forgotten) {
                var d = r * 1.9 + 3.5;
                ctx.beginPath();
                ctx.moveTo(p.sx, p.sy - d); ctx.lineTo(p.sx + d, p.sy);
                ctx.lineTo(p.sx, p.sy + d); ctx.lineTo(p.sx - d, p.sy);
                ctx.closePath();
                ctx.strokeStyle = rgba(tokens.inkSoft, 0.62 * depthShade);
                ctx.lineWidth = 1;
                ctx.stroke();
            }

            if (isHovered && !isSelected) {
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, r + 4.5, 0, TAU);
                ctx.strokeStyle = rgba(ink, 0.45);
                ctx.lineWidth = 1;
                ctx.stroke();
            }

            // 聚焦爆闪：向外扩散的两道涟漪（主题强调色 + 墨色）
            if (flash > 0) {
                var burst = 1 - flash;
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, r + 4 + burst * 30, 0, TAU);
                ctx.strokeStyle = rgba(tokens.accent, 0.62 * flash);
                ctx.lineWidth = 1.6;
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(p.sx, p.sy, r + 2 + burst * 14, 0, TAU);
                ctx.strokeStyle = rgba(ink, 0.5 * flash);
                ctx.lineWidth = 1.1;
                ctx.stroke();
            }
        }

        // 选中准星：缓慢旋转的虚线外圈 + 四向短刻度（画在所有星之上，用主题强调色）
        function drawReticle(p, now) {
            var pulse = reducedMotion ? 0 : (0.5 + 0.5 * Math.sin(now / 320));
            var R = p.r * 1.5 + 11;
            var acc = tokens.accent;
            ctx.save();
            ctx.translate(p.sx, p.sy);
            ctx.setLineDash([4, 5]);
            ctx.lineDashOffset = reducedMotion ? 0 : -now / 45;
            ctx.beginPath();
            ctx.arc(0, 0, R + pulse * 2, 0, TAU);
            ctx.strokeStyle = rgba(acc, 0.9);
            ctx.lineWidth = 1.4;
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.lineDashOffset = 0;
            var g0 = R + 3, g1 = R + 9;
            ctx.beginPath();
            ctx.moveTo(-g1, 0); ctx.lineTo(-g0, 0);
            ctx.moveTo(g0, 0); ctx.lineTo(g1, 0);
            ctx.moveTo(0, -g1); ctx.lineTo(0, -g0);
            ctx.moveTo(0, g0); ctx.lineTo(0, g1);
            ctx.strokeStyle = rgba(acc, 0.75);
            ctx.lineWidth = 1.2;
            ctx.stroke();
            ctx.restore();
        }

        function render(now) {
            if (destroyed) return;
            if (!width || !height) resize();
            var dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 0;
            lastTime = now;

            // 世界自转：无论是否聚焦，其他星星都在转；聚焦时只是镜头在跟随目标星
            if (!reducedMotion && !dragging) spin += dt * 0.16;

            var ease = Math.min(1, dt * 4.2);
            var follow = Math.min(1, dt * 7.5);   // 跟拍增益高于缩放，保证目标星始终稳在画面中心
            if (focusLocked && focusId !== null && byId[focusId]) {
                // 摄像机每帧重新对准目标星：星点随世界转动，镜头跟过去，其他星星照常转
                var sp = spinPoint(byId[focusId]);
                camX += (sp.x - camX) * follow;
                camY += (sp.y - camY) * follow;
                camZ += (sp.z - camZ) * follow;
            } else {
                camX += (0 - camX) * ease;
                camY += (0 - camY) * ease;
                camZ += (0 - camZ) * ease;
            }
            if (targetZoom !== null) {
                zoom += (targetZoom - zoom) * ease;
                if (Math.abs(targetZoom - zoom) < 0.0008) zoom = targetZoom;
            }

            syncTokens();

            // 画布透明：底色交给 .nebula-stage 的 CSS（主题变量），这里只画内容
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = 'source-over';
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            drawDust(now);
            drawCenter();
            if (!stars.length) drawEmptyHint();

            projected = stars.map(project);
            // 由远到近绘制（depth 越大越远）
            projected.sort(function (a, b) { return b.depth - a.depth; });
            var flash = (!reducedMotion && flashId && flashStart)
                ? clamp(1 - (now - flashStart) / 900, 0, 1, 0)
                : 0;
            for (var i = 0; i < projected.length; i++) {
                var p = projected[i];
                var starFlash = (flash > 0 && p.star.id === flashId) ? flash : 0;
                drawStar(p, p.star.id === hoveredId, p.star.id === selectedId, now, starFlash);
            }
            drawRingLabels();
            if (selectedId !== null && byId[selectedId]) drawReticle(project(byId[selectedId]), now);
            if (flash <= 0 && flashId) {
                flashId = null;
                flashStart = 0;
            }
            rafId = requestAnimationFrame(render);
        }

        function start() {
            if (running || destroyed) return;
            running = true;
            lastTime = 0;
            rafId = requestAnimationFrame(render);
        }

        function stop() {
            running = false;
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
        }

        function hitTest(clientX, clientY) {
            var rect = canvas.getBoundingClientRect();
            var px = clientX - rect.left;
            var py = clientY - rect.top;
            // projected 由远到近排列：从后往前找（近处优先）
            for (var i = projected.length - 1; i >= 0; i--) {
                var p = projected[i];
                var hitR = Math.max(10, p.r + 8);
                var dx = px - p.sx;
                var yy = py - p.sy;
                if (dx * dx + yy * yy <= hitR * hitR) return p;
            }
            return null;
        }

        function levelLabel(level) {
            return LEVEL_LABELS[level] || '记忆';
        }

        function showTooltip(p, clientX, clientY) {
            var m = p.star.memory || {};
            var rect = container.getBoundingClientRect();
            tooltip.textContent = '';
            var title = document.createElement('div');
            title.className = 'nebula-tooltip-title';
            title.textContent = m.gist || m.summary || '（无摘要）';
            tooltip.appendChild(title);
            var meta = document.createElement('div');
            meta.className = 'nebula-tooltip-meta';
            var clarityPct = Math.round(clamp(m.clarity, 0, 1, 0) * 100);
            var level = m.clarity_level || p.star.level || 'forgotten';
            var line = (m.created_at ? String(m.created_at).slice(0, 10) + ' · ' : '') +
                '鲜活度 ' + clarityPct + '% · ' + levelLabel(level);
            if (m.emotion) line += ' · 情绪 ' + m.emotion;
            if (p.star.pinned) line += ' · 已钉住';
            meta.textContent = line;
            tooltip.appendChild(meta);
            tooltip.hidden = false;
            var left = clientX - rect.left + 14;
            var top = clientY - rect.top + 14;
            // 防止超出容器右 / 下边界
            var maxLeft = Math.max(8, rect.width - 230);
            var maxTop = Math.max(8, rect.height - 80);
            tooltip.style.left = Math.min(maxLeft, Math.max(8, left)) + 'px';
            tooltip.style.top = Math.min(maxTop, Math.max(8, top)) + 'px';
        }

        function hideTooltip() {
            tooltip.hidden = true;
        }

        function focusStar(id) {
            var star = byId[id];
            if (!star) return;
            var already = focusLocked && focusId === star.id && targetZoom === FOCUS_ZOOM;
            focusLocked = true;
            focusId = star.id;
            targetZoom = FOCUS_ZOOM;
            if (!already) {
                flashId = star.id;
                flashStart = performance.now();
            }
        }

        // 解除聚焦（拖拽 / 点击空白时用）：镜头拉回全景
        function unlockFocus() {
            focusLocked = false;
            focusId = null;
            flashId = null;
            flashStart = 0;
            targetZoom = 1;
        }

        function pullBack() {
            unlockFocus();
            selectedId = null;
        }

        // ---------- 指针交互 ----------
        function onPointerDown(e) {
            if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
            dragging = true;
            pointerId = e.pointerId;
            lastPX = e.clientX;
            lastPY = e.clientY;
            moved = 0;
            unlockFocus();
            hideTooltip();
            try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
            canvas.classList.add('is-dragging');
        }

        function onPointerMove(e) {
            if (dragging && e.pointerId === pointerId) {
                var dx = e.clientX - lastPX;
                var dy = e.clientY - lastPY;
                lastPX = e.clientX;
                lastPY = e.clientY;
                moved += Math.abs(dx) + Math.abs(dy);
                angleY += dx * 0.008;
                angleX = clamp(angleX + dy * 0.005, -1.15, 1.15, angleX);
                hideTooltip();
                return;
            }
            if (e.pointerType === 'touch') return; // 触摸不显示悬停提示
            var hit = hitTest(e.clientX, e.clientY);
            if (hit) {
                if (hoveredId !== hit.star.id) hoveredId = hit.star.id;
                showTooltip(hit, e.clientX, e.clientY);
                canvas.classList.add('is-hover');
            } else {
                hoveredId = null;
                hideTooltip();
                canvas.classList.remove('is-hover');
            }
        }

        function onPointerUp(e) {
            if (!dragging || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
            dragging = false;
            try { canvas.releasePointerCapture(pointerId); } catch (err) { /* 忽略 */ }
            pointerId = null;
            canvas.classList.remove('is-dragging');
            if (moved < 7) {
                var hit = hitTest(e.clientX, e.clientY);
                if (hit) {
                    selectedId = hit.star.id;
                    focusStar(hit.star.id);
                    if (typeof opts.onSelect === 'function') opts.onSelect(hit.star.id);
                } else {
                    // 点击空白星空：镜头拉回全景，并取消选中 / 关闭详情
                    selectedId = null;
                    pullBack();
                    if (typeof opts.onBackgroundSelect === 'function') opts.onBackgroundSelect();
                }
            }
        }

        function onPointerLeave() {
            if (dragging) return;
            hoveredId = null;
            hideTooltip();
            canvas.classList.remove('is-hover');
        }

        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointercancel', onPointerUp);
        canvas.addEventListener('pointerleave', onPointerLeave);

        function onVisibility() {
            if (document.hidden) stop();
            else start();
        }
        document.addEventListener('visibilitychange', onVisibility);

        var resizeObserver = null;
        if (typeof ResizeObserver === 'function') {
            resizeObserver = new ResizeObserver(function () { resize(); });
            resizeObserver.observe(container);
        } else {
            window.addEventListener('resize', resize);
        }

        resize();

        var api = {
            setData: function (list) {
                stars = (Array.isArray(list) ? list : []).map(buildStar);
                byId = {};
                stars.forEach(function (s) { byId[s.id] = s; });
                // 星点大小随总数自适应：十几颗时放大到看得清，几百颗时收小不糊成一团
                sizeK = clamp(Math.pow(40 / Math.max(1, stars.length), 0.4), 0.65, 1.3);
                if (selectedId && !byId[selectedId]) selectedId = null;
                if (stars.length > 0 && byId[selectedId]) {
                    // 保持当前选中聚焦，不重置相机
                } else if (focusLocked) {
                    pullBack();
                } else {
                    flashId = null;
                }
            },
            focus: function (id) {
                var n = Number(id);
                if (!byId[n]) return;
                selectedId = n;
                focusStar(n);
            },
            blur: function () {
                selectedId = null;
                pullBack();
            },
            setSelected: function (id) {
                var n = Number(id);
                var had = selectedId;
                selectedId = byId[n] ? n : null;
                if (had && !selectedId && focusLocked) pullBack();
            },
            resize: resize,
            destroy: function () {
                destroyed = true;
                stop();
                document.removeEventListener('visibilitychange', onVisibility);
                if (resizeObserver) resizeObserver.disconnect();
                else window.removeEventListener('resize', resize);
                canvas.removeEventListener('pointerdown', onPointerDown);
                canvas.removeEventListener('pointermove', onPointerMove);
                canvas.removeEventListener('pointerup', onPointerUp);
                canvas.removeEventListener('pointercancel', onPointerUp);
                canvas.removeEventListener('pointerleave', onPointerLeave);
                if (tooltip.parentNode) tooltip.parentNode.removeChild(tooltip);
            },
            _debugPositions: function () { return projected; }
        };

        start();
        return api;
    }

    window.MemoryNebula = { create: create, LEVEL_LABELS: LEVEL_LABELS };
})();
