/* =========================================================
   轻量美颜：肤色检测 + 磨皮 + 美白（纯前端 canvas，零依赖）
   只处理要入库的照片，不参与特征提取，所以不影响识别结果
   ========================================================= */
(function () {
    const state = { enabled: false, strength: 40 };

    const small = document.createElement('canvas');
    const smallCtx = small.getContext('2d', { willReadFrequently: true });
    const full = document.createElement('canvas');
    const fullCtx = full.getContext('2d', { willReadFrequently: true });

    /* 简易肤色判定：满足即可视为皮肤，避免把背景一起提亮 */
    function isSkin(r, g, b) {
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        return r > 60 && g > 32 && b > 18 && r > g && r >= b &&
            (max - min) > 10 && Math.abs(r - g) > 8;
    }

    /* 缩小 1/10 再放大回来 = 廉价柔化层，比逐像素高斯快得多 */
    function smoothLayer(srcCanvas, w, h) {
        const sw = Math.max(2, Math.round(w / 10));
        const sh = Math.max(2, Math.round(h / 10));
        small.width = sw;
        small.height = sh;
        smallCtx.clearRect(0, 0, sw, sh);
        smallCtx.drawImage(srcCanvas, 0, 0, w, h, 0, 0, sw, sh);

        full.width = w;
        full.height = h;
        fullCtx.clearRect(0, 0, w, h);
        fullCtx.imageSmoothingEnabled = true;
        fullCtx.imageSmoothingQuality = 'high';
        fullCtx.drawImage(small, 0, 0, sw, sh, 0, 0, w, h);
        return fullCtx.getImageData(0, 0, w, h).data;
    }

    function processCanvas(canvas, strength) {
        const w = canvas.width;
        const h = canvas.height;
        const s = Math.max(0, Math.min(100, Number(strength) || 0)) / 100;
        if (!w || !h || s <= 0) return;

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const frame = ctx.getImageData(0, 0, w, h);
        const d = frame.data;
        const soft = smoothLayer(canvas, w, h);

        const blend = 0.55 * s;   // 磨皮：向柔化层靠拢的比例
        const lift = 0.30 * s;    // 美白：向白色提亮的比例

        for (let i = 0; i < d.length; i += 4) {
            const r = d[i];
            const g = d[i + 1];
            const b = d[i + 2];
            if (!isSkin(r, g, b)) continue;

            let nr = r + (soft[i] - r) * blend;
            let ng = g + (soft[i + 1] - g) * blend;
            let nb = b + (soft[i + 2] - b) * blend;

            nr += (255 - nr) * lift;
            ng += (255 - ng) * lift;
            nb += (255 - nb) * lift * 0.97;

            d[i] = nr;
            d[i + 1] = ng;
            d[i + 2] = nb;
        }
        ctx.putImageData(frame, 0, 0);
    }

    function loadImage(url) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('图片读取失败'));
            img.src = url;
        });
    }

    /* 处理本地图片：超过 1600px 先缩，避免逐像素循环太慢 */
    async function processFile(file) {
        if (!state.enabled || state.strength <= 0 || !file) return file;

        const url = URL.createObjectURL(file);
        try {
            const img = await loadImage(url);
            const maxSide = 1600;
            const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
            const w = Math.max(1, Math.round(img.naturalWidth * scale));
            const h = Math.max(1, Math.round(img.naturalHeight * scale));

            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            processCanvas(c, state.strength);

            const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.93));
            return blob || file;
        } catch (e) {
            return file;
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    window.Beauty = {
        get enabled() { return state.enabled; },
        get strength() { return state.strength; },
        setEnabled(v) {
            state.enabled = !!v;
        },
        setStrength(v) {
            const n = Number(v);
            state.strength = isNaN(n) ? 40 : Math.max(0, Math.min(100, n));
        },
        /* 直接处理一个 canvas（摄像头采集帧走这里） */
        apply(canvas) {
            if (!state.enabled || state.strength <= 0) return false;
            processCanvas(canvas, state.strength);
            return true;
        },
        processFile: processFile
    };
})();
