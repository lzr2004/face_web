/* =========================================================
   公共脚本：提示条 / 请求封装 / 登录态处理 / 重建特征库
   ========================================================= */
window.App = (function () {
    const wrap = () => document.getElementById('toastWrap');

    function toast(msg, type) {
        if (!wrap()) { console.log(msg); return; }
        const el = document.createElement('div');
        el.className = 'toast ' + (type || '');
        el.textContent = msg;
        wrap().appendChild(el);
        setTimeout(() => {
            el.style.transition = 'opacity .25s, transform .25s';
            el.style.opacity = '0';
            el.style.transform = 'translateY(6px)';
            setTimeout(() => el.remove(), 260);
        }, 2600);
    }

    function authFail(data) {
        if (data && data.code === 401) {
            location.href = '/login';
            return true;
        }
        return false;
    }

    async function getJSON(url, options) {
        const res = await fetch(url, options || {});
        let data;
        try {
            data = await res.json();
        } catch (e) {
            throw new Error('服务返回异常（HTTP ' + res.status + '）');
        }
        if (authFail(data)) throw new Error('登录已失效');
        return data;
    }

    async function postForm(url, formData) {
        return getJSON(url, { method: 'POST', body: formData });
    }

    function escapeHTML(str) {
        return String(str).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[c]);
    }

    function nowClock() {
        const d = new Date();
        const p = n => String(n).padStart(2, '0');
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
            p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    // 侧边栏「重建特征库」
    document.addEventListener('DOMContentLoaded', function () {
        const btn = document.getElementById('rebuildBtn');
        if (btn) {
            btn.addEventListener('click', async function () {
                const raw = btn.textContent;
                btn.disabled = true;
                btn.textContent = '重建中…';
                try {
                    const data = await postForm('/api/rebuild', new FormData());
                    toast(data.msg, data.code === 1 ? 'ok' : 'err');
                    if (data.code === 1) setTimeout(() => location.reload(), 900);
                } catch (e) {
                    toast('重建失败：' + e.message, 'err');
                } finally {
                    btn.disabled = false;
                    btn.textContent = raw;
                }
            });
        }

        // 顶栏「浅色 / 深色」主题切换
        const themeBtn = document.getElementById('themeBtn');
        if (themeBtn) {
            const apply = dark => {
                document.documentElement.classList.toggle('theme-dark', dark);
                themeBtn.classList.toggle('is-dark', dark);
                themeBtn.title = dark ? '当前深色，点击切回浅色' : '当前浅色，点击切到深色';
                try { localStorage.setItem('faceid-theme', dark ? 'dark' : 'light'); } catch (e) { }
            };
            apply(document.documentElement.classList.contains('theme-dark'));
            themeBtn.addEventListener('click', function () {
                apply(!document.documentElement.classList.contains('theme-dark'));
            });
        }

        // 侧边栏「相似度阈值」滑块
        const range = document.getElementById('thrRange');

        const saveBtn = document.getElementById('thrSave');
        const label = document.getElementById('thrValue');
        if (!saveBtn || !label) return;

        range.addEventListener('input', function () {
            label.textContent = Number(range.value).toFixed(3);
        });

        saveBtn.addEventListener('click', async function () {
            saveBtn.disabled = true;
            try {
                const res = await fetch('/api/config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ threshold: Number(range.value) })
                });
                const data = await res.json();
                if (authFail(data)) return;
                toast(data.msg, data.code === 1 ? 'ok' : 'err');
                if (data.code === 1) label.textContent = Number(data.threshold).toFixed(3);
            } catch (e) {
                toast('保存阈值失败：' + e.message, 'err');
            } finally {
                saveBtn.disabled = false;
            }
        });
    });

    return { toast, getJSON, postForm, escapeHTML, nowClock };
})();
