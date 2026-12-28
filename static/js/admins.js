/* =========================================================
   页面：账号管理
   ========================================================= */
(function () {
    const $ = id => document.getElementById(id);

    const msg = $('adminMsg');

    function tip(text, type) {
        msg.textContent = text;
        msg.className = 'tip ' + (type || '');
    }

    function rowMarkup(item, current) {
        const isSelf = item.username === current;
        return `
            <tr>
                <td class="mono">${App.escapeHTML(item.username)}${isSelf ? '<span class="tag-current">当前</span>' : ''}</td>
                <td>${App.escapeHTML(item.display)}</td>
                <td class="mono muted">${App.escapeHTML(item.created)}</td>
                <td style="text-align:right">
                    ${isSelf
                        ? '<button class="btn btn-ghost btn-sm" disabled>不可删除</button>'
                        : `<button class="btn btn-danger btn-sm" data-del="${App.escapeHTML(item.username)}">删除</button>`}
                </td>
            </tr>`;
    }

    async function loadAdmins() {
        try {
            const data = await App.getJSON('/api/admins');
            const items = data.items || [];
            $('adminBody').innerHTML = items.map(it => rowMarkup(it, data.current)).join('');
            $('adminCount').textContent = '共 ' + items.length + ' 个管理员';
            $('adminEmpty').hidden = items.length > 0;
        } catch (e) {
            App.toast('读取管理员列表失败：' + e.message, 'err');
        }
    }

    $('addBtn').addEventListener('click', async () => {
        const payload = {
            username: $('newUsername').value.trim(),
            display: $('newDisplay').value.trim(),
            password: $('newPassword').value,
            confirm: $('newConfirm').value
        };

        if (!payload.username) { tip('请填写登录账号', 'err'); $('newUsername').focus(); return; }
        if (!payload.password) { tip('请填写登录密码', 'err'); $('newPassword').focus(); return; }

        const btn = $('addBtn');
        btn.disabled = true;
        tip('正在创建账号…');

        try {
            const res = await fetch('/api/admins', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (data.code === 401) { location.href = '/login'; return; }

            tip(data.msg, data.code === 1 ? 'ok' : 'err');
            App.toast(data.msg, data.code === 1 ? 'ok' : 'err');
            if (data.code === 1) {
                clearForm();
                loadAdmins();
            }
        } catch (e) {
            tip('请求失败：' + e.message, 'err');
        } finally {
            btn.disabled = false;
        }
    });

    function clearForm() {
        ['newUsername', 'newDisplay', 'newPassword', 'newConfirm'].forEach(id => { $(id).value = ''; });
    }

    $('clearBtn').addEventListener('click', () => {
        clearForm();
        tip('表单已清空');
    });

    document.addEventListener('click', async e => {
        const btn = e.target.closest('[data-del]');
        if (!btn) return;

        const username = btn.dataset.del;
        if (!confirm('确定删除管理员「' + username + '」？删除后该账号无法再登录。')) return;

        btn.disabled = true;
        try {
            const res = await fetch('/api/admins/delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username })
            });
            const data = await res.json();
            if (data.code === 401) { location.href = '/login'; return; }

            tip(data.msg, data.code === 1 ? 'ok' : 'err');
            App.toast(data.msg, data.code === 1 ? 'ok' : 'err');
            if (data.code === 1) loadAdmins();
            else btn.disabled = false;
        } catch (err) {
            tip('删除失败：' + err.message, 'err');
            btn.disabled = false;
        }
    });

    $('refreshBtn').addEventListener('click', loadAdmins);

    /* ---------- 修改自己的密码 ---------- */
    const pwdMsg = $('pwdMsg');

    function pwdTip(text, type) {
        pwdMsg.textContent = text;
        pwdMsg.className = 'tip ' + (type || '');
    }

    $('pwdBtn').addEventListener('click', async () => {
        const payload = {
            current: $('oldPassword').value,
            new: $('newMyPassword').value,
            confirm: $('newMyConfirm').value
        };

        if (!payload.current) { pwdTip('请填写当前密码', 'err'); $('oldPassword').focus(); return; }
        if (!payload.new) { pwdTip('请填写新密码', 'err'); $('newMyPassword').focus(); return; }

        const btn = $('pwdBtn');
        btn.disabled = true;
        pwdTip('正在更新密码…');

        try {
            const res = await fetch('/api/admins/password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (data.code === 401) { location.href = '/login'; return; }

            pwdTip(data.msg, data.code === 1 ? 'ok' : 'err');
            App.toast(data.msg, data.code === 1 ? 'ok' : 'err');
            if (data.code === 1) {
                ['oldPassword', 'newMyPassword', 'newMyConfirm'].forEach(id => { $(id).value = ''; });
            }
        } catch (e) {
            pwdTip('请求失败：' + e.message, 'err');
        } finally {
            btn.disabled = false;
        }
    });

    $('pwdClearBtn').addEventListener('click', () => {
        ['oldPassword', 'newMyPassword', 'newMyConfirm'].forEach(id => { $(id).value = ''; });
        pwdTip('输入框已清空');
    });

    loadAdmins();
})();
