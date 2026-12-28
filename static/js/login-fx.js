/* 登录页动效：粒子星座 + 扫描波纹 + 打字机 + 本地时钟。无外部依赖。 */
(function () {
    'use strict';

    var reduceMotion = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* ================= 粒子星座背景 ================= */
    var canvas = document.getElementById('fxCanvas');
    if (canvas && canvas.getContext) {
        var ctx = canvas.getContext('2d');
        var dpr = 1;
        var W = 0;
        var H = 0;
        var nodes = [];
        var rings = [];
        var pointer = { x: -9999, y: -9999, active: false };
        var LINK_DIST = 132;

        function spawnNodes() {
            var target = Math.max(34, Math.min(120, Math.round((W * H) / 15000)));
            nodes = [];
            for (var i = 0; i < target; i++) {
                nodes.push({
                    x: Math.random() * W,
                    y: Math.random() * H,
                    vx: (Math.random() - 0.5) * 0.34,
                    vy: (Math.random() - 0.5) * 0.34,
                    r: Math.random() * 1.5 + 0.9,
                    t: Math.random() * Math.PI * 2
                });
            }
        }

        function resize() {
            dpr = Math.min(window.devicePixelRatio || 1, 2);
            W = canvas.clientWidth || window.innerWidth;
            H = canvas.clientHeight || window.innerHeight;
            canvas.width = Math.round(W * dpr);
            canvas.height = Math.round(H * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            spawnNodes();
        }

        function pushRing() {
            rings.push({ x: W * (0.22 + Math.random() * 0.5), y: H * (0.2 + Math.random() * 0.55), r: 4, life: 1 });
            if (rings.length > 5) {
                rings.shift();
            }
        }

        var lastRing = 0;

        function frame(now) {
            ctx.clearRect(0, 0, W, H);

            // 连线
            for (var i = 0; i < nodes.length; i++) {
                var a = nodes[i];
                for (var j = i + 1; j < nodes.length; j++) {
                    var b = nodes[j];
                    var dx = a.x - b.x;
                    var dy = a.y - b.y;
                    var d2 = dx * dx + dy * dy;
                    if (d2 > LINK_DIST * LINK_DIST) {
                        continue;
                    }
                    var alpha = (1 - Math.sqrt(d2) / LINK_DIST) * 0.26;
                    ctx.strokeStyle = 'rgba(56, 189, 248, ' + alpha.toFixed(3) + ')';
                    ctx.lineWidth = 0.7;
                    ctx.beginPath();
                    ctx.moveTo(a.x, a.y);
                    ctx.lineTo(b.x, b.y);
                    ctx.stroke();
                }
            }

            // 鼠标牵引线
            if (pointer.active) {
                for (var k = 0; k < nodes.length; k++) {
                    var n = nodes[k];
                    var mx = n.x - pointer.x;
                    var my = n.y - pointer.y;
                    var md = Math.sqrt(mx * mx + my * my);
                    if (md < 172) {
                        ctx.strokeStyle = 'rgba(167, 139, 250, ' + ((1 - md / 172) * 0.3).toFixed(3) + ')';
                        ctx.lineWidth = 0.7;
                        ctx.beginPath();
                        ctx.moveTo(n.x, n.y);
                        ctx.lineTo(pointer.x, pointer.y);
                        ctx.stroke();
                    }
                }
            }

            // 粒子
            for (var m = 0; m < nodes.length; m++) {
                var p = nodes[m];
                p.x += p.vx;
                p.y += p.vy;
                if (p.x < -20) { p.x = W + 20; }
                if (p.x > W + 20) { p.x = -20; }
                if (p.y < -20) { p.y = H + 20; }
                if (p.y > H + 20) { p.y = -20; }

                var twinkle = 0.55 + Math.sin(p.t + now / 1100) * 0.35;
                var grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 6);
                grd.addColorStop(0, 'rgba(125, 235, 255, ' + (0.85 * twinkle).toFixed(3) + ')');
                grd.addColorStop(1, 'rgba(125, 235, 255, 0)');
                ctx.fillStyle = grd;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * 6, 0, Math.PI * 2);
                ctx.fill();
            }

            // 扫描波纹
            if (now - lastRing > 2600) {
                lastRing = now;
                pushRing();
            }
            for (var q = rings.length - 1; q >= 0; q--) {
                var rg = rings[q];
                rg.r += 2.6;
                rg.life -= 0.007;
                if (rg.life <= 0) {
                    rings.splice(q, 1);
                    continue;
                }
                ctx.strokeStyle = 'rgba(34, 211, 238, ' + (rg.life * 0.4).toFixed(3) + ')';
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.arc(rg.x, rg.y, rg.r, 0, Math.PI * 2);
                ctx.stroke();
            }

            rafId = window.requestAnimationFrame(frame);
        }

        var rafId = 0;

        window.addEventListener('resize', resize);
        window.addEventListener('pointermove', function (ev) {
            pointer.x = ev.clientX;
            pointer.y = ev.clientY;
            pointer.active = true;
        });
        window.addEventListener('pointerleave', function () {
            pointer.active = false;
        });
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                window.cancelAnimationFrame(rafId);
            } else {
                window.cancelAnimationFrame(rafId);
                rafId = window.requestAnimationFrame(frame);
            }
        });

        resize();
        if (reduceMotion) {
            frame(0);            // 画一帧静态效果
            window.cancelAnimationFrame(rafId);
        } else {
            rafId = window.requestAnimationFrame(frame);
        }
    }

    /* ================= 打字机标语 ================= */
    var typeBox = document.getElementById('fxType');
    if (typeBox) {
        var lines = [
            'YuNet 人脸检测 · 抗光照、抗角度',
            'SFace 128 维特征 · 余弦相似度比对',
            '低于阈值判为「未知」· 不硬凑姓名',
            '全部推理在本地完成 · 数据不出内网'
        ];
        if (reduceMotion) {
            typeBox.textContent = lines[0];
        } else {
            var li = 0;
            var ci = 0;
            var deleting = false;
            var step = function () {
                var text = lines[li];
                if (!deleting) {
                    ci++;
                    typeBox.textContent = text.slice(0, ci);
                    if (ci >= text.length) {
                        deleting = true;
                        window.setTimeout(step, 1900);
                        return;
                    }
                    window.setTimeout(step, 62);
                } else {
                    ci--;
                    typeBox.textContent = text.slice(0, ci);
                    if (ci <= 0) {
                        deleting = false;
                        li = (li + 1) % lines.length;
                        window.setTimeout(step, 380);
                        return;
                    }
                    window.setTimeout(step, 26);
                }
            };
            window.setTimeout(step, 500);
        }
    }

    /* ================= 本地时钟 ================= */
    var clock = document.getElementById('fxClock');
    if (clock) {
        var pad = function (n) { return (n < 10 ? '0' : '') + n; };
        var tick = function () {
            var d = new Date();
            clock.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
        };
        tick();
        window.setInterval(tick, 1000);
    }

    /* ================= 提交态 ================= */
    var form = document.getElementById('loginForm');
    var btn = document.getElementById('loginBtn');
    var btnText = document.getElementById('loginBtnText');
    if (form && btn) {
        form.addEventListener('submit', function () {
            if (!form.checkValidity()) {
                return;
            }
            btn.disabled = true;
            if (btnText) {
                btnText.textContent = '身份核验中…';
            }
        });
    }
})();
