/* =========================================================
   表情打地鼠小游戏
   摄像头采集 -> 后端 /api/emotion 分类 -> 与地鼠目标表情比对命中
   ========================================================= */
(function () {
    const EMO_META = {
        happy:    { cn: "开心", emoji: "😄" },
        surprise: { cn: "惊讶", emoji: "😮" },
        angry:    { cn: "生气", emoji: "😠" },
        sad:      { cn: "悲伤", emoji: "😢" },
        fear:     { cn: "害怕", emoji: "😨" },
        disgust:  { cn: "厌恶", emoji: "🤢" },
        neutral:  { cn: "平静", emoji: "😐" },
    };
    const GAME_LABELS = ["happy", "surprise", "angry", "sad", "fear", "disgust"];

    const DURATION = 30;          // 每关秒数
    const POLL_INTERVAL = 600;    // 表情推理轮询间隔（ms）
    const MOLE_COUNT = 3;
    const CONF_MIN = 0.25;        // 命中所需最低置信度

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
    let moles = [];               // [{label, cn, emoji, alive, hitAt}]
    let lastEmotion = null;

    // ---------- 工具 ----------
    function randLabel(exclude) {
        const pool = GAME_LABELS.filter(l => l !== exclude);
        return pool[Math.floor(Math.random() * pool.length)];
    }

    function setupMoles() {
        moles = [];
        for (let i = 0; i < MOLE_COUNT; i++) {
            let label = randLabel(null);
            moles.push({ label, alive: true, hitAt: 0 });
        }
        renderMoles();
    }

    function renderMoles() {
        moles.forEach((m, i) => {
            const emoji = document.getElementById("moleEmoji" + i);
            const tag = document.getElementById("moleTag" + i);
            const meta = EMO_META[m.label];
            const el = document.querySelector(`.mole[data-slot="${i}"]`);
            emoji.textContent = m.alive ? meta.emoji : "🕳️";
            tag.textContent = m.alive ? meta.cn : "换一只";
            el.classList.toggle("is-up", m.alive);
            el.classList.toggle("is-hit", !m.alive);
        });
        const target = moles.find(m => m.alive);
        gameTarget.textContent = target ? EMO_META[target.label].cn : "—";
    }

    function refreshMole(i) {
        // 被打中的地鼠换一个新表情
        let label = randLabel(moles[i].label);
        moles[i].label = label;
        moles[i].alive = true;
        moles[i].hitAt = Date.now();
        renderMoles();
    }

    function updateStats() {
        statScore.textContent = score;
        statHits.textContent = hits;
        statAcc.textContent = attempts ? Math.round(hits / attempts * 100) + "%" : "–";
    }

    function drawEmotionBars(probs) {
        if (!probs) { emotionBars.innerHTML = ""; return; }
        const order = Object.keys(probs).sort((a, b) => probs[b] - probs[a]);
        emotionBars.innerHTML = order.map(k => {
            const v = (probs[k] * 100).toFixed(1);
            return `<div class="eb-row">
                <span class="eb-name">${EMO_META[k].cn}</span>
                <div class="eb-track"><i style="width:${v}%"></i></div>
                <span class="eb-val">${v}</span>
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

    async function checkEmotion() {
        if (!running || !stream) return;
        const blob = await grabFrame();
        if (!blob) return;

        const fd = new FormData();
        fd.append("file", blob, "frame.jpg");

        try {
            const res = await fetch("/api/emotion", { method: "POST", body: fd });
            const data = await res.json();
            if (data.code === 401) { location.href = "/login"; return; }

            if (!data.detected) {
                curEmotion.textContent = "未检测到人脸";
                curConf.textContent = "";
                gameMsg.textContent = "请正对镜头，确保面部清晰可见。";
                return;
            }

            const em = data.emotion;
            lastEmotion = em;
            curEmotion.textContent = EMO_META[em.label].cn + " " + EMO_META[em.label].emoji;
            curConf.textContent = "置信度 " + (em.score * 100).toFixed(0) + "%";
            drawEmotionBars(em.probs);

            if (running) judge(em);
        } catch (e) {
            gameMsg.textContent = "识别请求失败：" + e.message;
        }
    }

    function judge(em) {
        // 找到与当前表情一致的存活地鼠
        const targetIdx = moles.findIndex(m => m.alive && m.label === em.label);
        if (targetIdx >= 0 && em.score >= CONF_MIN) {
            attempts++;
            hits++;
            score += 10;
            moles[targetIdx].alive = false;
            gameMsg.textContent = `命中 ${EMO_META[em.label].cn}！+10 分`;
            renderMoles();
            updateStats();
            setTimeout(() => refreshMole(targetIdx), 350);
        } else {
            // 表情与目标不符，不计扣分
            const alive = moles.filter(m => m.alive);
            if (alive.length && em.score >= CONF_MIN) {
                gameMsg.textContent = `当前是「${EMO_META[em.label].cn}」，还没打中地鼠，试试目标表情。`;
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
        gameMsg.textContent = "游戏开始！做出地鼠头顶的表情来打中它。";

        clearInterval(timer);
        timer = setInterval(checkEmotion, POLL_INTERVAL);
        checkEmotion();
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
        // 地鼠复位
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

    // 全局时钟刷新
    setInterval(tickClock, 200);

    // 离开页面释放摄像头
    window.addEventListener("beforeunload", closeCamera);
})();
