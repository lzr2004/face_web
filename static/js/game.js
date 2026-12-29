/* =========================================================
   动作打地鼠小游戏
   摄像头采集 -> 后端 /api/emotion 判定头部姿态 / 张嘴动作 -> 命中地鼠
   动作：抬头 / 低头 / 头左偏 / 头右偏 / 摇头 / 张嘴
   ========================================================= */
(function () {
    const ACT_META = {
        up:       { cn: "抬头", emoji: "👆" },
        down:     { cn: "低头", emoji: "👇" },
        left:     { cn: "头左偏", emoji: "👈" },
        right:    { cn: "头右偏", emoji: "👉" },
        shake:    { cn: "摇头", emoji: "🤷" },
        open:     { cn: "张嘴", emoji: "😮" },
        neutral:  { cn: "中性", emoji: "😐" },
    };
    const GAME_LABELS = ["up", "down", "left", "right", "shake", "open"];

    const DURATION = 30;          // 每关秒数
    const POLL_INTERVAL = 600;     // 动作判定轮询间隔（ms）
    const MOLE_COUNT = 3;
    const CONF_MIN = 0.20;         // 命中所需最低强度

    const video = document.getElementById("gameVideo");
    const canvas = document.getElementById("gameCanvas");
    const empty = document.getElementById("gameEmpty");
    const clock = document.getElementById("gameClock");
    const camState = document.getElementById("camState");
    const gamePhase = document.getElementById("gamePhase");

    const startBtn = document.getElementById("gameStartBtn");
    const stopBtn = document.getElementById("gameStopBtn");

    const curEmotion = document.getElementById("curEmotion");
    const curConf = document.getElementById("curConf");
    const emotionBars = document.getElementById("emotionBars");

    const statScore = document.getElementById("statScore");
    const statHits = document.getElementById("statHits");
    const statAcc = document.getElementById("statAcc");
    const gameMsg = document.getElementById("gameMsg");
    const gameTarget = document.getElementById("gameTarget");

    let stream = null;
    let timer = null;
    let running = false;
    let score = 0, hits = 0, attempts = 0;
    let endAt = 0;
    let moles = [];

    // ---------- 工具 ----------
    function randLabel(exclude) {
        const pool = GAME_LABELS.filter(l => l !== exclude);
        return pool[Math.floor(Math.random() * pool.length)];
    }

    function setupMoles() {
        moles = [];
        for (let i = 0; i < MOLE_COUNT; i++) {
            moles.push({ label: randLabel(null), alive: true });
        }
        renderMoles();
    }

    function renderMoles() {
        moles.forEach((m, i) => {
            const emoji = document.getElementById("moleEmoji" + i);
            const tag = document.getElementById("moleTag" + i);
            const meta = ACT_META[m.label];
            const el = document.querySelector(`.mole[data-slot="${i}"]`);
            emoji.textContent = m.alive ? meta.emoji : "🕳️";
            tag.textContent = m.alive ? meta.cn : "换一只";
            el.classList.toggle("is-up", m.alive);
            el.classList.toggle("is-hit", !m.alive);
        });
        const target = moles.find(m => m.alive);
        gameTarget.textContent = target ? ACT_META[target.label].cn : "—";
    }

    function refreshMole(i) {
        moles[i].label = randLabel(moles[i].label);
        moles[i].alive = true;
        renderMoles();
    }

    function updateStats() {
        statScore.textContent = score;
        statHits.textContent = hits;
        statAcc.textContent = attempts ? Math.round(hits / attempts * 100) + "%" : "–";
    }

    function drawEmotionBars(probs) {
        if (!probs || typeof probs !== "object") { emotionBars.innerHTML = ""; return; }
        const order = Object.keys(probs).filter(k => ACT_META[k]);
        order.sort((a, b) => probs[b] - probs[a]);
        emotionBars.innerHTML = order.map(k => {
            const v = (Number(probs[k]) || 0) * 100;
            return `<div class="eb-row">
                <span class="eb-name">${ACT_META[k].cn}</span>
                <div class="eb-track"><i style="width:${v.toFixed(1)}%"></i></div>
                <span class="eb-val">${v.toFixed(1)}</span>
            </div>`;
        }).join("");
    }

    function fmtClock(sec) {
        sec = Math.max(0, Math.floor(sec));
        const m = String(Math.floor(sec / 60)).padStart(2, "0");
        const s = String(sec % 60).padStart(2, "0");
        return `${m}:${s}`;
    }

    // ---------- 摄像头 ----------
    async function openCamera() {
        if (stream) return;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
            video.srcObject = stream;
            empty.style.display = "none";
        } catch (e) {
            gameMsg.textContent = "摄像头打开失败：" + e.message;
        }
    }

    function closeCamera() {
        if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
        video.srcObject = null;
    }

    // ---------- 截图并送后端 ----------
    function grabFrame() {
        canvas.width = video.videoWidth || 480;
        canvas.height = video.videoHeight || 360;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
    }

    async function checkAction() {
        if (!running || !stream) return;
        const blob = await grabFrame();
        if (!blob) return;

        const fd = new FormData();
        fd.append("file", blob, "frame.jpg");

        let data;
        try {
            const res = await fetch("/api/emotion", { method: "POST", body: fd });
            data = await res.json();
            if (data.code === 401) { location.href = "/login"; return; }
        } catch (e) {
            gameMsg.textContent = "识别请求失败：" + e.message;
            return;
        }

        if (!data || !data.detected) {
            curEmotion.textContent = "未检测到人脸";
            curConf.textContent = "";
            gameMsg.textContent = (data && data.msg) || "请正对镜头，确保面部清晰可见。";
            return;
        }

        // 后端兜底：判定失败也会返回 emotion，这里再做一层防御
        const em = data.emotion || { label: "neutral", cn: "中性", score: 0, probs: {} };
        if (!ACT_META[em.label]) em.label = "neutral";
        const meta = ACT_META[em.label];
        curEmotion.textContent = meta.cn + " " + meta.emoji;
        curConf.textContent = "强度 " + Math.round((em.score || 0) * 100) + "%";
        drawEmotionBars(em.probs);

        if (running) judge(em);
    }

    function judge(em) {
        const strength = Number(em.score) || 0;
        const targetIdx = moles.findIndex(m => m.alive && m.label === em.label);
        if (targetIdx >= 0 && strength >= CONF_MIN) {
            attempts++;
            hits++;
            score += 10;
            moles[targetIdx].alive = false;
            gameMsg.textContent = `命中「${ACT_META[em.label].cn}」！+10 分`;
            renderMoles();
            updateStats();
            setTimeout(() => refreshMole(targetIdx), 350);
        } else {
            const alive = moles.filter(m => m.alive);
            if (alive.length && strength >= CONF_MIN && em.label !== "neutral") {
                gameMsg.textContent = `当前动作是「${ACT_META[em.label].cn}」，对照地鼠目标再做一次。`;
            }
        }
    }

    // ---------- 游戏流程 ----------
    function startGame() {
        score = 0; hits = attempts = 0;
        endAt = Date.now() + DURATION * 1000;
        running = true;
        setupMoles();
        updateStats();
        openCamera();

        startBtn.disabled = true;
        stopBtn.disabled = false;
        camState.textContent = "进行中";
        gamePhase.textContent = "进行中";
        gameMsg.textContent = "游戏开始！做出地鼠头顶的动作来打中它。";

        clearInterval(timer);
        timer = setInterval(checkAction, POLL_INTERVAL);
        checkAction();
    }

    function endGame(reason) {
        running = false;
        clearInterval(timer);
        timer = null;

        startBtn.disabled = false;
        stopBtn.disabled = true;
        camState.textContent = "已结束";
        gamePhase.textContent = "已结束";
        clock.textContent = "00:00";

        const acc = attempts ? Math.round(hits / attempts * 100) + "%" : "–";
        gameMsg.textContent = `本局结束：得分 ${score}，命中 ${hits} 次，准确率 ${acc}。${reason || ""}`;
        moles.forEach(m => { m.alive = true; });
        renderMoles();
    }

    function tickClock() {
        if (!running) return;
        const remain = Math.max(0, (endAt - Date.now()) / 1000);
        clock.textContent = fmtClock(remain);
        if (remain <= 0) endGame("时间到！");
    }

    startBtn.addEventListener("click", startGame);
    stopBtn.addEventListener("click", () => endGame("手动结束。"));

    setInterval(tickClock, 200);
    window.addEventListener("beforeunload", closeCamera);
})();
