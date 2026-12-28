/* =========================================================
   页面：人脸录入（倒计时采集 / 连拍补满 / 质量评分 / 录入记录）
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    const video = $('video');
    const canvas = $('canvas');
    const userName = $('userName');
    const camMsg = $('camMsg');
    const viewCamera = $('viewCamera');
    const viewFile = $('viewFile');
    const dropzone = $('dropzone');
    const facePreview = $('facePreview');
    const localInput = $('localFaceInput');
    const countdownBox = $('countdown');
    const liveQuality = $('liveQuality');
    const qualityBox = $('qualityBox');

    let stream = null;
    let users = {};
    let maxNum = 5;
    let pendingFile = null;
    let originalFile = null;
    let busy = false;

    const progressText = $('captureProgressText');
    if (progressText && progressText.textContent.includes('/')) {
        maxNum = parseInt(progressText.textContent.split('/')[1], 10) || 5;
    }

    function tip(text, type) {
        camMsg.textContent = text;
        camMsg.className = 'tip ' + (type || '');
    }

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    /* ---------- 美颜美白 ---------- */
    const beautyToggle = $('beautyToggle');
    const beautyRange = $('beautyRange');
    const beautyVal = $('beautyVal');

    function paintBeautyUI() {
        const on = beautyToggle.checked;
        beautyRange.disabled = !on;
        beautyVal.textContent = beautyRange.value + '%';
        video.classList.toggle('is-beauty', on);
    }

    function loadBeautyPref() {
        if (!window.Beauty) return;
        const on = localStorage.getItem('faceid.beauty.on') === '1';
        const strength = parseInt(localStorage.getItem('faceid.beauty.strength') || '40', 10);
        Beauty.setStrength(isNaN(strength) ? 40 : strength);
        Beauty.setEnabled(on);
        beautyToggle.checked = on;
        beautyRange.value = Beauty.strength;
        paintBeautyUI();
    }

    function syncBeauty() {
        if (!window.Beauty) return;
        Beauty.setEnabled(beautyToggle.checked);
        Beauty.setStrength(beautyRange.value);
        paintBeautyUI();
        localStorage.setItem('faceid.beauty.on', beautyToggle.checked ? '1' : '0');
        localStorage.setItem('faceid.beauty.strength', String(Beauty.strength));
        if (originalFile) refreshPicked(originalFile, true);   // 上传模式下按新强度重算
    }

    beautyToggle.addEventListener('change', syncBeauty);
    beautyRange.addEventListener('input', () => { beautyVal.textContent = beautyRange.value + '%'; });
    beautyRange.addEventListener('change', syncBeauty);
    loadBeautyPref();

    /* ---------- 质量展示 ---------- */
    function renderQuality(q, inline) {
        const box = inline ? liveQuality : qualityBox;
        const score = (q && q.score) || 0;
        const level = (q && q.level) || '--';
        const levelClass = score >= 85 ? 'badge-ok' : score >= 70 ? 'badge-live' : score >= 55 ? '' : 'badge-err';

        if (inline) {
            box.hidden = false;
            box.textContent = score + ' 分 · ' + level;
        } else {
            qualityBox.hidden = false;
            $('qScore').textContent = score + ' 分';
            const lv = $('qLevel');
            lv.textContent = level;
            lv.className = 'badge ' + levelClass;
            $('qBar').style.width = Math.max(4, Math.min(100, score)) + '%';
            $('qBar').className = score >= 70 ? '' : 'is-warn';
            $('qMeta').textContent = '亮度 ' + q.brightness + ' · 清晰度 ' + q.sharpness + ' · 人脸占比 ' + q.ratio + '%';
            $('qHint').textContent = (q.hints && q.hints.length) ? q.hints.join('；') : '这张照片质量不错，可以直接入库';
        }
    }

    async function analyzeQuality(blob) {
        try {
            const fd = new FormData();
            fd.append('file', blob, 'q.jpg');
            const data = await App.postForm('/api/face_quality', fd);
            if (data.code === 1) {
                renderQuality(data.quality, false);
                return data.quality;
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    /* ---------- 采集来源切换 ---------- */
    document.querySelectorAll('#sourceSeg .seg-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const src = btn.dataset.source;
            document.querySelectorAll('#sourceSeg .seg-btn').forEach(b => b.classList.toggle('is-active', b === btn));
            const isCamera = src === 'camera';
            viewCamera.hidden = !isCamera;
            viewFile.hidden = isCamera;
            $('openCamBtn').hidden = !isCamera;
            $('captureBtn').hidden = !isCamera;
            $('burstBtn').hidden = !isCamera;
            $('uploadLocalBtn').hidden = isCamera;
            liveQuality.hidden = true;
            tip(isCamera ? '摄像头模式下，正脸对准取景框后点「倒计时采集」' : '上传模式下，选择一张清晰正脸照片后点「上传入库」');
        });
    });

    /* ---------- 摄像头 ---------- */
    $('openCamBtn').addEventListener('click', async () => {
        try {
            if (stream) stream.getTracks().forEach(t => t.stop());
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
            video.srcObject = stream;
            $('camEmpty').hidden = true;
            tip('摄像头已就绪，正脸对准取景框', 'ok');
        } catch (e) {
            tip('无法打开摄像头：' + e.message, 'err');
        }
    });

    function grabBlob() {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        if (window.Beauty) Beauty.apply(canvas);   // 美颜美白在这里生效
        return new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.92));
    }

    async function saveFaceBlob(blob, name) {
        const fd = new FormData();
        fd.append('username', name);
        fd.append('face_img', blob, name + '.jpg');
        return App.postForm('/save_face_web', fd);
    }

    async function countdown(seconds) {
        countdownBox.hidden = false;
        const num = countdownBox.querySelector('b');
        for (let i = seconds; i > 0; i -= 1) {
            num.textContent = i;
            num.classList.remove('pop');
            void num.offsetWidth;
            num.classList.add('pop');
            await sleep(1000);
        }
        countdownBox.hidden = true;
    }

    /* 采集一张（不含倒计时） */
    async function captureOnce(name, quiet) {
        if (!stream || !video.videoWidth) {
            tip('请先打开摄像头', 'err');
            return false;
        }
        if (!quiet) tip('正在检测人脸并入库…');
        const blob = await grabBlob();
        const data = await saveFaceBlob(blob, name);
        tip(data.msg, data.code === 1 ? 'ok' : 'err');
        if (data.code !== 1) {
            App.toast(data.msg, 'err');
            return false;
        }
        if (data.quality) renderQuality(data.quality, false);
        refreshAll();
        return true;
    }

    /* 倒计时后采集一张 */
    $('captureBtn').addEventListener('click', async () => {
        const name = userName.value.trim();
        if (!name) { tip('请先填写姓名', 'err'); userName.focus(); return; }
        if (!stream || !video.videoWidth) { tip('请先打开摄像头', 'err'); return; }
        if (busy) return;

        busy = true;
        $('captureBtn').disabled = true;
        $('burstBtn').disabled = true;
        try {
            await countdown(3);
            await captureOnce(name);
        } catch (e) {
            tip('请求失败：' + e.message, 'err');
        } finally {
            busy = false;
            $('captureBtn').disabled = false;
            $('burstBtn').disabled = false;
        }
    });

    /* 连拍补满 */
    $('burstBtn').addEventListener('click', async () => {
        const name = userName.value.trim();
        if (!name) { tip('请先填写姓名', 'err'); userName.focus(); return; }
        if (!stream || !video.videoWidth) { tip('请先打开摄像头', 'err'); return; }
        if (busy) return;

        busy = true;
        $('captureBtn').disabled = true;
        $('burstBtn').disabled = true;
        try {
            await loadUsers();
            let saved = 0;
            let fail = 0;
            while ((users[name] || 0) + saved < maxNum && fail < 2) {
                const target = (users[name] || 0) + saved + 1;
                tip('连拍中… 第 ' + target + '/' + maxNum + ' 张，请保持正脸', 'ok');
                await countdown(2);
                const ok = await captureOnce(name, true);
                if (ok) saved += 1;
                else fail += 1;
                await sleep(400);
            }
            if (saved) App.toast('连拍完成，本次新增 ' + saved + ' 张', 'ok');
            tip(saved ? '连拍完成，本次新增 ' + saved + ' 张' : '连拍没有成功，检查光线和正脸位置', saved ? 'ok' : 'err');
        } catch (e) {
            tip('连拍失败：' + e.message, 'err');
        } finally {
            busy = false;
            $('captureBtn').disabled = false;
            $('burstBtn').disabled = false;
        }
    });

    /* ---------- 上传照片 ---------- */
    async function pickLocal(file) {
        if (!file) return;
        originalFile = file;
        await refreshPicked(file);
    }

    async function refreshPicked(file, reprocess) {
        tip((reprocess ? '已按新的美颜强度重新处理：' : '已选择：') + file.name + '，正在评估质量…');
        const blob = (window.Beauty ? await Beauty.processFile(file) : file) || file;
        pendingFile = blob;

        if (facePreview.dataset.url) URL.revokeObjectURL(facePreview.dataset.url);
        const url = URL.createObjectURL(blob);
        facePreview.dataset.url = url;
        facePreview.src = url;
        facePreview.hidden = false;
        dropzone.classList.add('has-file');

        const q = await analyzeQuality(blob);
        tip(q ? '质量 ' + q.score + ' 分 · ' + q.level : '已选择：' + file.name, q && q.score >= 55 ? 'ok' : '');
    }

    localInput.addEventListener('change', () => pickLocal(localInput.files[0]));

    ['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, e => {
        e.preventDefault();
        dropzone.classList.add('is-over');
    }));
    ['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, e => {
        e.preventDefault();
        dropzone.classList.remove('is-over');
    }));
    dropzone.addEventListener('drop', e => pickLocal(e.dataTransfer.files && e.dataTransfer.files[0]));

    $('uploadLocalBtn').addEventListener('click', async () => {
        const name = userName.value.trim();
        if (!name) { tip('请先填写姓名', 'err'); userName.focus(); return; }
        if (!pendingFile) { tip('请先选择一张本地人脸照片', 'err'); return; }

        const btn = $('uploadLocalBtn');
        btn.disabled = true;
        tip('正在检测人脸并入库…');

        try {
            const data = await saveFaceBlob(pendingFile, name);
            tip(data.msg, data.code === 1 ? 'ok' : 'err');
            App.toast(data.msg, data.code === 1 ? 'ok' : 'err');
            if (data.quality) renderQuality(data.quality, false);
            if (data.code === 1) {
                pendingFile = null;
                originalFile = null;
                localInput.value = '';
                facePreview.hidden = true;
                facePreview.removeAttribute('src');
                if (facePreview.dataset.url) {
                    URL.revokeObjectURL(facePreview.dataset.url);
                    delete facePreview.dataset.url;
                }
                dropzone.classList.remove('has-file');
                refreshAll();
            }
        } catch (e) {
            tip('请求失败：' + e.message, 'err');
        } finally {
            btn.disabled = false;
        }
    });

    /* ---------- 名单 / 进度 ---------- */
    function renderChips() {
        const names = Object.keys(users);
        $('personCount').textContent = names.length + ' 人';
        $('userChips').innerHTML = names.length
            ? names.map(n => `<span class="chip">${App.escapeHTML(n)}<b>${users[n]}</b></span>`).join('')
            : '<span class="empty">暂无数据</span>';
    }

    function renderProgress() {
        const name = userName.value.trim();
        const count = (name && users[name]) || 0;
        const pct = Math.min(100, Math.round(count / maxNum * 100));
        $('captureProgress').style.width = pct + '%';
        $('captureProgressText').textContent = count + ' / ' + maxNum;
    }

    async function loadUsers() {
        try {
            const data = await App.getJSON('/api/users');
            users = data.users || {};
            maxNum = data.max || maxNum;
            renderChips();
            renderProgress();
        } catch (e) {
            App.toast('读取名单失败：' + e.message, 'err');
        }
    }

    async function loadRecent() {
        const list = $('recentList');
        try {
            const data = await App.getJSON('/api/recent');
            const items = data.items || [];
            list.innerHTML = items.length
                ? items.map(it => `
                    <li class="face-item">
                        <img src="${it.url}" alt="${App.escapeHTML(it.name)}">
                        <div class="fi-main">
                            <div class="fi-name">${App.escapeHTML(it.name)}</div>
                            <div class="fi-time">${it.time}</div>
                        </div>
                        <span class="badge badge-ok">已入库</span>
                    </li>`).join('')
                : '<li class="empty">还没有录入记录</li>';
        } catch (e) {
            list.innerHTML = '<li class="empty">读取失败：' + App.escapeHTML(e.message) + '</li>';
        }
    }

    async function loadLog() {
        const body = $('logBody');
        const empty = $('logEmpty');
        try {
            const data = await App.getJSON('/api/enroll_log');
            const items = data.items || [];
            body.innerHTML = items.map(it => `
                <tr>
                    <td class="mono">${App.escapeHTML(it.name)}</td>
                    <td>${it.count} 张</td>
                    <td>${App.escapeHTML((it.operators || []).join(' / '))}</td>
                    <td class="mono muted">${App.escapeHTML(it.last_time)}</td>
                </tr>`).join('');
            $('logTotal').textContent = '共 ' + items.length + ' 人';
            empty.hidden = items.length > 0;
        } catch (e) {
            body.innerHTML = '';
            empty.hidden = false;
            empty.textContent = '读取录入记录失败：' + e.message;
        }
    }

    function refreshAll() {
        loadUsers();
        loadRecent();
        loadLog();
    }

    userName.addEventListener('input', renderProgress);
    $('refreshBtn').addEventListener('click', () => { refreshAll(); App.toast('名单已刷新'); });
    $('refreshRecent').addEventListener('click', () => { loadRecent(); });
    $('refreshLog').addEventListener('click', () => { loadLog(); });

    refreshAll();
})();
