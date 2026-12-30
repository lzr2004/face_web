/* =========================================================
   页面：结果对比（排行 / 汇总 / 导出标注图 / 比对历史）
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    const dropzone = $('dropzone');
    const fileInput = $('fileInput');
    const thumb = $('queryThumb');
    const compareBtn = $('compareBtn');
    const grid = $('resultGrid');
    const emptyState = $('emptyState');
    const annotatedCard = $('annotatedCard');
    const summary = $('cmpSummary');
    const exportBtn = $('exportBtn');

    let pendingFile = null;
    let lastImage = '';

    function pickFile(file) {
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            App.toast('请选择图片文件', 'err');
            return;
        }
        pendingFile = file;
        thumb.style.backgroundImage = 'url(' + URL.createObjectURL(file) + ')';
        thumb.classList.add('has-img');
        App.toast('已选择：' + file.name);
    }

    fileInput.addEventListener('change', () => pickFile(fileInput.files[0]));

    ['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, e => {
        e.preventDefault();
        dropzone.classList.add('is-over');
    }));
    ['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, e => {
        e.preventDefault();
        dropzone.classList.remove('is-over');
    }));
    dropzone.addEventListener('drop', e => pickFile(e.dataTransfer.files[0]));

    const CIRC = 2 * Math.PI * 52;

    function ringMarkup(score, pass) {
        const pct = Math.max(0, Math.min(100, score * 100));
        const dash = (pct / 100 * CIRC).toFixed(1);
        const stroke = pass ? 'url(#ringGrad)' : '#f87171';
        return `
            <div class="ring">
                <svg viewBox="0 0 120 120">
                    <circle class="ring-bg" cx="60" cy="60" r="52"></circle>
                    <circle class="ring-fg" cx="60" cy="60" r="52"
                            style="stroke:${stroke};stroke-dasharray:${dash} ${CIRC.toFixed(1)}"></circle>
                </svg>
                <div class="ring-num">${pct.toFixed(1)}<small>%</small></div>
            </div>`;
    }

    function cardMarkup(f, rank, threshold) {
        const occluded = !!f.occluded;
        const known = !occluded && f.name && f.name !== '未知';
        const pct = Math.max(0, Math.min(100, (f.score || 0) * 100));
        const thPct = Math.max(0, Math.min(100, threshold * 100));
        const badgeCls = occluded ? 'badge-warn' : (known ? 'badge-ok' : 'badge-err');
        const badgeText = occluded ? '需摘口罩' : (known ? '比对通过' : '未匹配');
        const displayName = occluded ? '遮挡（请摘口罩）' : (known ? App.escapeHTML(f.name) : '未知人员');
        return `
            <article class="card compare-card ${rank === 1 ? 'is-top' : ''}">
                <div class="cc-head">
                    <h3><span class="rank">#${rank}</span> 对比结果</h3>
                    <span class="badge ${badgeCls}">${badgeText}</span>
                </div>
                <div class="pair">
                    <div class="face-box">
                        <div class="fb-label">目标人脸</div>
                        ${f.target ? `<img src="data:image/jpeg;base64,${f.target}" alt="目标人脸">`
                                   : '<div class="fb-none">无裁剪图</div>'}
                    </div>
                    <div class="face-box">
                        <div class="fb-label">库内样本</div>
                        ${f.db_url ? `<img src="${f.db_url}" alt="${App.escapeHTML(f.name)}">`
                                   : '<div class="fb-none">特征库无匹配</div>'}
                    </div>
                </div>
                <div class="score-row">
                    ${occluded ? '<div class="ring"><div class="ring-num">--</div></div>' : ringMarkup(f.score || 0, known)}
                    <div class="meta-list">
                        <div class="meta-row"><span>识别姓名</span><b>${displayName}</b></div>
                        <div class="meta-row"><span>余弦相似度</span><b class="mono">${occluded ? '--' : (f.score || 0).toFixed(3)}</b></div>
                        <div class="meta-row"><span>判定阈值</span><b class="mono">${threshold.toFixed(3)}</b></div>
                        <div class="meta-row"><span>库内样本</span><b class="mono">${f.samples || 0} 张</b></div>
                        ${occluded ? '' : `<div class="threshold-line">
                            <div class="tl-bar"><i style="width:${pct}%"></i><em style="left:${thPct}%"></em></div>
                            <span>${pct.toFixed(1)}%</span>
                        </div>`}
                    </div>
                </div>
            </article>`;
    }

    function renderSummary(faces) {
        const passed = faces.filter(f => !f.occluded && f.name && f.name !== '未知').length;
        const occluded = faces.filter(f => f.occluded).length;
        const best = faces.reduce((m, f) => Math.max(m, f.score || 0), 0);
        summary.hidden = !faces.length;
        $('sumTotal').textContent = faces.length;
        $('sumPassed').textContent = passed;
        $('sumUnknown').textContent = faces.length - passed - occluded;
        $('sumBest').textContent = faces.length ? (best * 100).toFixed(1) + '%' : '--';
    }

    async function runCompare() {
        if (!pendingFile) { App.toast('请先选择一张图片', 'err'); return; }

        const raw = compareBtn.textContent;
        compareBtn.disabled = true;
        compareBtn.textContent = '对比中…';

        try {
            const fd = new FormData();
            fd.append('file', pendingFile, pendingFile.name);
            const data = await App.postForm('/api/compare', fd);

            if (data.code !== 1) {
                App.toast(data.msg || '对比失败', 'err');
                return;
            }

            const faces = (data.faces || []).slice().sort((a, b) => (b.score || 0) - (a.score || 0));
            const threshold = data.threshold || 0.363;

            emptyState.hidden = true;

            if (data.image) {
                lastImage = 'data:image/jpeg;base64,' + data.image;
                $('annotatedImg').src = lastImage;
                annotatedCard.hidden = false;
                exportBtn.disabled = false;
            } else {
                annotatedCard.hidden = true;
                exportBtn.disabled = true;
            }
            $('faceCountBadge').textContent = faces.length + ' 张人脸';
            renderSummary(faces);

            if (!faces.length) {
                grid.innerHTML = '';
                emptyState.hidden = false;
                emptyState.querySelector('.empty').textContent = '未检测到人脸，换一张清晰正脸照片再试。';
                App.toast('未检测到人脸', 'err');
                loadHistory();
                return;
            }

            grid.innerHTML = faces.map((f, i) => cardMarkup(f, i + 1, threshold)).join('');
            const okCount = faces.filter(f => !f.occluded && f.name && f.name !== '未知').length;
            App.toast('比对完成：' + okCount + ' / ' + faces.length + ' 张通过', okCount ? 'ok' : 'err');
            loadHistory();
        } catch (e) {
            App.toast('对比失败：' + e.message, 'err');
        } finally {
            compareBtn.disabled = false;
            compareBtn.textContent = raw;
        }
    }

    compareBtn.addEventListener('click', runCompare);

    /* ---------- 导出标注图 ---------- */
    exportBtn.addEventListener('click', () => {
        if (!lastImage) return;
        const a = document.createElement('a');
        const stamp = App.nowClock().replace(/[-: ]/g, '').slice(0, 14);
        a.href = lastImage;
        a.download = '对比标注_' + stamp + '.jpg';
        document.body.appendChild(a);
        a.click();
        a.remove();
        App.toast('标注图已导出');
    });

    /* ---------- 比对历史 ---------- */
    function historyMarkup(item) {
        const faces = item.faces || [];
        const detail = faces.map(f => `
            <li>
                <span class="mono">${App.escapeHTML(f.occluded ? '遮挡' : f.name)}</span>
                <span class="mono ${f.passed ? 'ok-text' : 'err-text'}">${f.occluded ? '--' : (Number(f.score) * 100).toFixed(1) + '%'}</span>
                <span class="badge ${f.occluded ? 'badge-warn' : (f.passed ? 'badge-ok' : 'badge-err')}">${f.occluded ? '需摘口罩' : (f.passed ? '通过' : '未匹配')}</span>
            </li>`).join('');

        return `
            <li class="history-item">
                <button class="history-head" type="button">
                    <span class="h-time mono">${App.escapeHTML(item.time)}</span>
                    <span class="h-sum">${item.total} 张人脸 · 通过 ${item.passed}</span>
                    <span class="h-operator">${App.escapeHTML(item.operator || '')}</span>
                    <span class="h-toggle">明细</span>
                </button>
                <ul class="history-detail" hidden>${detail}</ul>
            </li>`;
    }

    async function loadHistory() {
        const list = $('historyList');
        try {
            const data = await App.getJSON('/api/compare_log?limit=8');
            const items = data.items || [];
            list.innerHTML = items.length
                ? items.map(historyMarkup).join('')
                : '<li class="empty">还没有比对历史，跑一次对比就有了</li>';
            $('historyCount').textContent = (data.total || 0) + ' 次';
        } catch (e) {
            list.innerHTML = '<li class="empty">读取失败：' + App.escapeHTML(e.message) + '</li>';
        }
    }

    $('historyList').addEventListener('click', e => {
        const head = e.target.closest('.history-head');
        if (!head) return;
        const detail = head.parentElement.querySelector('.history-detail');
        if (!detail) return;
        detail.hidden = !detail.hidden;
        head.querySelector('.h-toggle').textContent = detail.hidden ? '明细' : '收起';
    });

    $('historyRefresh').addEventListener('click', loadHistory);

    $('resetBtn').addEventListener('click', () => {
        pendingFile = null;
        lastImage = '';
        fileInput.value = '';
        thumb.style.backgroundImage = '';
        thumb.classList.remove('has-img');
        grid.innerHTML = '';
        annotatedCard.hidden = true;
        summary.hidden = true;
        exportBtn.disabled = true;
        emptyState.hidden = false;
        emptyState.querySelector('.empty').textContent = '还没有比对记录，先在上方选择一张图片再点击「开始对比」。';
    });

    loadHistory();
})();
