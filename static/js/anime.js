/* =========================================================
   页面：动漫头像（在线人像重绘 → 前后对比 / 下载 / 历史）
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    const dropzone = $('dropzone');
    const fileInput = $('fileInput');
    const thumb = $('queryThumb');
    const convertBtn = $('convertBtn');
    const styleSelect = $('styleSelect');
    const resultCard = $('resultCard');

    let pendingFile = null;
    let lastAnimeUrl = '';
    let lastOrigUrl = '';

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

    async function runConvert() {
        if (!pendingFile) { App.toast('请先选择一张照片', 'err'); return; }

        const raw = convertBtn.textContent;
        convertBtn.disabled = true;
        convertBtn.textContent = '重绘中…（约 10~20 秒）';

        try {
            const fd = new FormData();
            fd.append('file', pendingFile, pendingFile.name);
            fd.append('style_index', styleSelect.value);
            const data = await App.postForm('/api/anime/convert', fd);

            if (data.code !== 1) {
                App.toast(data.msg || '转换失败', 'err');
                return;
            }

            lastAnimeUrl = data.anime_url;
            lastOrigUrl = data.orig_url;
            // 加时间戳破缓存
            const bust = '?t=' + Date.now();
            $('origImg').src = lastOrigUrl + bust;
            $('animeImg').src = lastAnimeUrl + bust;
            resultCard.hidden = false;
            App.toast('动漫头像已生成并保存', 'ok');
            loadHistory();
        } catch (e) {
            App.toast('转换失败：' + e.message, 'err');
        } finally {
            convertBtn.disabled = false;
            convertBtn.textContent = raw;
        }
    }

    convertBtn.addEventListener('click', runConvert);

    function download(url, name) {
        if (!url) return;
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    $('downloadAnime').addEventListener('click', () =>
        download(lastAnimeUrl, '动漫头像_' + App.nowClock().replace(/[-: ]/g, '') + '.jpg'));
    $('downloadOrig').addEventListener('click', () =>
        download(lastOrigUrl, '原图_' + App.nowClock().replace(/[-: ]/g, '') + '.jpg'));

    /* ---------- 历史 ---------- */
    function historyMarkup(item) {
        return `
            <li class="history-item anime-history">
                <div class="anime-history-meta">
                    <span class="mono">${App.escapeHTML(item.time)}</span>
                    <span class="h-operator">${App.escapeHTML(item.operator || '')}</span>
                </div>
                <div class="pair">
                    <div class="face-box"><div class="fb-label">原图</div>
                        <img src="${item.orig_url}" alt="原图">
                    </div>
                    <div class="face-box"><div class="fb-label">动漫头像</div>
                        <img src="${item.anime_url}" alt="动漫头像">
                    </div>
                </div>
            </li>`;
    }

    async function loadHistory() {
        const list = $('historyList');
        try {
            const data = await App.getJSON('/api/anime/history');
            const items = data.items || [];
            list.innerHTML = items.length
                ? items.map(historyMarkup).join('')
                : '<li class="empty">还没有转换记录，先上传一张照片生成动漫头像</li>';
            $('historyCount').textContent = (data.total || 0) + ' 次';
        } catch (e) {
            list.innerHTML = '<li class="empty">读取失败：' + App.escapeHTML(e.message) + '</li>';
        }
    }

    $('historyRefresh').addEventListener('click', loadHistory);
    loadHistory();
})();
