/* =========================================================
   页面：实时识别
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    const liveImg = $('liveImg');
    const stageEmpty = $('stageEmpty');
    const liveBadge = $('liveBadge');
    const rtState = $('rtState');
    const resultList = $('resultList');
    const resultEmpty = $('resultEmpty');

    let pollTimer = null;
    let clockTimer = null;
    let startAt = 0;
    let hits = 0;
    const lastSeen = {};

    /* ---------- 实时美白（服务端逐帧处理） ---------- */
    const beautyToggle = $('rtBeautyToggle');
    const beautyRange = $('rtBeautyRange');
    const beautyVal = $('rtBeautyVal');
    let beautyBusy = false;

    function paintBeauty(value) {
        const on = value > 0;
        beautyToggle.checked = on;
        beautyRange.disabled = !on;
        if (on) beautyRange.value = value;
        beautyVal.textContent = on ? value + '%' : '关闭';
    }

    async function pushBeauty(value) {
        if (beautyBusy) return;
        beautyBusy = true;
        try {
            const fd = new FormData();
            fd.append('beauty', value);
            const data = await App.postForm('/api/beauty', fd);
            if (data.code === 1) {
                paintBeauty(data.beauty);
                App.toast(data.msg, 'ok');
            } else {
                App.toast(data.msg, 'err');
            }
        } catch (e) {
            App.toast('设置失败：' + e.message, 'err');
        } finally {
            beautyBusy = false;
        }
    }

    beautyToggle.addEventListener('change', () => {
        pushBeauty(beautyToggle.checked ? Number(beautyRange.value) || 40 : 0);
    });
    beautyRange.addEventListener('input', () => {
        beautyVal.textContent = beautyToggle.checked ? beautyRange.value + '%' : '关闭';
    });
    beautyRange.addEventListener('change', () => {
        if (beautyToggle.checked) pushBeauty(Number(beautyRange.value));
    });

    (async function loadBeauty() {
        try {
            const data = await App.getJSON('/api/beauty');
            if (data.code === 1) paintBeauty(data.beauty || 0);
        } catch (e) { /* 未登录会跳转 */ }
    })();

    function setState(text, type) {
        rtState.textContent = text;
        rtState.className = 'badge ' + (type || '');
    }

    function tickClock() {
        $('stageTs').textContent = App.nowClock();
        if (startAt) {
            const s = Math.floor((Date.now() - startAt) / 1000);
            const m = String(Math.floor(s / 60)).padStart(2, '0');
            $('statUptime').textContent = m + ':' + String(s % 60).padStart(2, '0');
        }
    }

    clockTimer = setInterval(tickClock, 1000);
    tickClock();

    function renderFaces(faces) {
        $('statFaces').textContent = faces.length;

        if (!faces.length) {
            resultList.innerHTML = '';
            resultEmpty.hidden = false;
            return;
        }
        resultEmpty.hidden = true;

        resultList.innerHTML = faces.map(f => {
            const occluded = !!f.occluded;
            const known = !occluded && f.name && f.name !== '未知';
            const pct = Math.max(0, Math.min(100, (f.score || 0) * 100));
            return `
                <li class="result-row">
                    <div class="rr-main">
                        <div class="rr-name">${occluded ? '遮挡（请摘口罩）' : (known ? App.escapeHTML(f.name) : '未知人员')}</div>
                        <div class="rr-sub">BBox ${f.box ? f.box.join(', ') : '-'}</div>
                        ${occluded ? '' : `<div class="bar ${known ? '' : 'is-err'}"><i style="width:${pct.toFixed(1)}%"></i></div>`}
                    </div>
                    <div class="rr-score">${occluded ? '--' : pct.toFixed(1) + '%'}</div>
                    <span class="badge ${occluded ? 'badge-warn' : (known ? 'badge-ok' : 'badge-err')}">${occluded ? '需摘口罩' : (known ? '通过' : '未匹配')}</span>
                </li>`;
        }).join('');

        const now = Date.now();
        faces.forEach(f => {
            if (!f.name || f.name === '未知' || f.occluded) return;
            if (!lastSeen[f.name] || now - lastSeen[f.name] > 3000) {
                lastSeen[f.name] = now;
                hits += 1;
                $('statHits').innerHTML = hits + '<small>次</small>';
            } else {
                lastSeen[f.name] = now;
            }
        });
    }

    function stopPolling() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    async function poll() {
        try {
            const data = await App.getJSON('/realtime_status');
            if (!data.running) {
                stopPolling();
                liveImg.removeAttribute('src');
                liveBadge.classList.remove('is-on');
                stageEmpty.hidden = false;
                $('startBtn').disabled = false;
                $('stopBtn').disabled = true;
                setState('已停止', 'badge-err');
                renderFaces([]);
                return;
            }
            renderFaces(data.faces || []);
        } catch (e) {
            stopPolling();
            App.toast('状态获取失败：' + e.message, 'err');
        }
    }

    $('startBtn').addEventListener('click', async () => {
        const btn = $('startBtn');
        btn.disabled = true;
        try {
            const data = await App.postForm('/realtime_start', new FormData());
            if (data.code !== 1) {
                App.toast(data.msg, 'err');
                btn.disabled = false;
                return;
            }
            App.toast(data.msg, 'ok');
            liveImg.src = '/video_feed?t=' + Date.now();
            stageEmpty.hidden = true;
            liveBadge.classList.add('is-on');
            setState('识别中', 'badge-live');
            $('stopBtn').disabled = false;
            startAt = Date.now();
            stopPolling();
            pollTimer = setInterval(poll, 500);
            poll();
        } catch (e) {
            App.toast('启动失败：' + e.message, 'err');
            btn.disabled = false;
        }
    });

    $('stopBtn').addEventListener('click', async () => {
        try {
            const data = await App.postForm('/realtime_stop', new FormData());
            App.toast(data.msg, 'ok');
            stopPolling();
            liveImg.removeAttribute('src');
            liveBadge.classList.remove('is-on');
            stageEmpty.hidden = false;
            stageEmpty.textContent = '摄像头未启动，点击右上角「启动实时识别」';
            $('startBtn').disabled = false;
            $('stopBtn').disabled = true;
            startAt = 0;
            $('statUptime').textContent = '00:00';
            setState('已停止', 'badge-err');
            renderFaces([]);
        } catch (e) {
            App.toast('停止失败：' + e.message, 'err');
        }
    });

    // 页面打开时若后端已在运行，自动接管画面
    (async function init() {
        try {
            const data = await App.getJSON('/realtime_status');
            if (data.running) {
                liveImg.src = '/video_feed?t=' + Date.now();
                stageEmpty.hidden = true;
                liveBadge.classList.add('is-on');
                setState('识别中', 'badge-live');
                $('startBtn').disabled = true;
                $('stopBtn').disabled = false;
                startAt = Date.now();
                pollTimer = setInterval(poll, 500);
                poll();
            }
        } catch (e) { /* 未登录会跳转登录页 */ }
    })();
})();
