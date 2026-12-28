/* =========================================================
   页面：人员库（删样本 / 删人员 / 改名）
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    function tip(text, type) {
        const el = $('peopleMsg');
        el.textContent = text;
        el.className = 'tip ' + (type || '');
    }

    async function postJSON(url, payload) {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data.code === 401) { location.href = '/login'; return null; }
        return data;
    }

    function afterChange(data) {
        tip(data.msg, data.code === 1 ? 'ok' : 'err');
        App.toast(data.msg, data.code === 1 ? 'ok' : 'err');
        if (data.code === 1) setTimeout(() => location.reload(), 700);
    }

    document.addEventListener('click', async e => {
        /* 删除单张样本 */
        const delPhoto = e.target.closest('.thumb-del');
        if (delPhoto) {
            e.preventDefault();
            e.stopPropagation();
            const name = delPhoto.dataset.name;
            const file = delPhoto.dataset.file;
            if (!confirm('删除「' + name + '」的这张样本？')) return;
            delPhoto.disabled = true;
            const data = await postJSON('/api/people/delete_photo', { name, file });
            if (data) afterChange(data);
            else delPhoto.disabled = false;
            return;
        }

        /* 删除整人 */
        const delPerson = e.target.closest('[data-del]');
        if (delPerson) {
            const name = delPerson.dataset.del;
            if (!confirm('确定删除人员「' + name + '」及其全部样本？删除后无法恢复。')) return;
            delPerson.disabled = true;
            const data = await postJSON('/api/people/delete', { name });
            if (data) afterChange(data);
            else delPerson.disabled = false;
            return;
        }

        /* 重命名 */
        const renameBtn = e.target.closest('[data-rename]');
        if (renameBtn) {
            const name = renameBtn.dataset.rename;
            const newName = prompt('把「' + name + '」改成：', name);
            if (newName === null) return;
            const trimmed = newName.trim();
            if (!trimmed || trimmed === name) return;
            renameBtn.disabled = true;
            const data = await postJSON('/api/people/rename', { name, new_name: trimmed });
            if (data) afterChange(data);
            else renameBtn.disabled = false;
        }
    });

    $('refreshBtn').addEventListener('click', () => location.reload());
})();
