/* =========================================================
   页面：识别记录（筛选 / 分页 / 统计 / 导出）
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    let page = 1;
    let pages = 1;

    function query(extra) {
        const params = new URLSearchParams({
            name: $('fName').value.trim(),
            source: $('fSource').value,
            range: $('fRange').value,
            page: String(page)
        });
        if (extra) Object.keys(extra).forEach(k => params.set(k, extra[k]));
        return params.toString();
    }

    function rowMarkup(r) {
        return `
            <tr>
                <td class="mono muted">${App.escapeHTML(r.time)}</td>
                <td class="mono">${App.escapeHTML(r.name)}</td>
                <td class="mono">${(Number(r.score) * 100).toFixed(1)}%</td>
                <td>${r.passed
                    ? '<span class="badge badge-ok">通过</span>'
                    : '<span class="badge badge-err">未匹配</span>'}</td>
                <td>${App.escapeHTML(r.source)}</td>
                <td>${App.escapeHTML(r.operator)}</td>
            </tr>`;
    }

    function renderStats(stats) {
        if (!stats) return;
        $('sToday').innerHTML = stats.today_total + '<small>次</small>';
        $('sRate').innerHTML = stats.today_rate + '<small>%</small>';
        $('sTotal').innerHTML = stats.total + '<small>次</small>';
        $('sPersons').innerHTML = stats.persons + '<small>人</small>';

        const top = stats.top || [];
        $('topList').innerHTML = top.map(t => `
            <li class="bar-item">
                <span class="bar-name">${App.escapeHTML(t.name)}</span>
                <span class="bar-track"><i style="width:${Math.round(t.count * 100 / top[0].count)}%"></i></span>
                <b class="bar-value">${t.count}</b>
            </li>`).join('');
        $('topEmpty').hidden = top.length > 0;

        const labels = ['<30%', '30-50%', '50-70%', '70-85%', '≥85%'];
        const buckets = stats.buckets || [];
        const maxv = Math.max.apply(null, buckets.concat([0]));
        $('distList').innerHTML = buckets.map((v, i) => `
            <li class="dist-item">
                <span class="dist-label">${labels[i]}</span>
                <span class="bar-track"><i style="width:${maxv ? Math.round(v * 100 / maxv) : 0}%"></i></span>
                <b class="bar-value">${v}</b>
            </li>`).join('');
    }

    async function load(resetPage) {
        if (resetPage) page = 1;
        try {
            const data = await App.getJSON('/api/records?' + query());
            const items = data.items || [];
            page = data.page;
            pages = data.pages;

            $('recordBody').innerHTML = items.map(rowMarkup).join('');
            $('recordEmpty').hidden = items.length > 0;
            $('totalPill').textContent = '共 ' + data.total + ' 条';
            $('listInfo').textContent = data.total
                ? '第 ' + ((page - 1) * data.size + 1) + '–' + Math.min(page * data.size, data.total) + ' 条 / 共 ' + data.total + ' 条'
                : '暂无记录';
            $('pageInfo').textContent = page + ' / ' + pages;
            $('prevPage').disabled = page <= 1;
            $('nextPage').disabled = page >= pages;

            renderStats(data.stats);
        } catch (e) {
            App.toast('读取识别记录失败：' + e.message, 'err');
        }
    }

    $('filterBtn').addEventListener('click', () => load(true));
    $('fName').addEventListener('keydown', e => { if (e.key === 'Enter') load(true); });
    $('fSource').addEventListener('change', () => load(true));
    $('fRange').addEventListener('change', () => load(true));
    $('refreshBtn').addEventListener('click', () => { load(); App.toast('已刷新'); });
    $('prevPage').addEventListener('click', () => { if (page > 1) { page -= 1; load(); } });
    $('nextPage').addEventListener('click', () => { if (page < pages) { page += 1; load(); } });

    $('exportBtn').addEventListener('click', () => {
        const params = new URLSearchParams({
            name: $('fName').value.trim(),
            source: $('fSource').value,
            range: $('fRange').value
        });
        location.href = '/records/export.xlsx?' + params.toString();
        App.toast('Excel 已开始下载（列宽已预设，时间不会显示成 ####）');
    });

    $('exportCsvBtn').addEventListener('click', () => {
        const params = new URLSearchParams({
            name: $('fName').value.trim(),
            source: $('fSource').value,
            range: $('fRange').value
        });
        location.href = '/records/export.csv?' + params.toString();
    });

    load();
})();
