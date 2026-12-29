/* =========================================================
   表情小鸟（Flappy Bird）
   摄像头帧 -> 后端 /api/emotion 判定头部姿态 / 张嘴动作
   张嘴 / 抬头 -> 小鸟上飞；其余动作 -> 自然下落
   ========================================================= */
(function () {
    var ACT_META = {
        up:    { cn: "抬头", emoji: "👆" },
        down:  { cn: "低头", emoji: "👇" },
        left:  { cn: "头左偏", emoji: "👈" },
        right: { cn: "头右偏", emoji: "👉" },
        shake: { cn: "摇头", emoji: "🤷" },
        open:  { cn: "张嘴", emoji: "😮" },
        close: { cn: "闭嘴", emoji: "😐" },
        neutral: { cn: "中性", emoji: "😐" }
    };
    // 哪些动作被判定为“抬升小鸟”
    var RISE_LABELS = ["up", "open"];

    var POLL_INTERVAL = 500;       // 动作判定轮询间隔（ms）
    var GRAVITY = 0.42;           // 下落重力
    var FLAP_RISE = -7.2;         // 一次有效动作带来的上升速度
    var MAX_FALL = 9;             // 最大下落速度
    var PIPE_SPEED = 2.1;         // 管道左移速度
    var PIPE_GAP = 150;           // 管道上下缺口
    var PIPE_W = 66;
    var PIPE_INTERVAL = 1700;     // 管道生成间隔（ms）

    var canvas = document.getElementById("flapCanvas");
    var ctx = canvas.getContext("2d");
    var video = document.getElementById("flapVideo");
    var videoEmpty = document.getElementById("flapVideoEmpty");
    var empty = document.getElementById("flapEmpty");
    var overlay = document.getElementById("flapOverlay");
    var overlayTitle = document.getElementById("flapOverlayTitle");
    var overlayText = document.getElementById("flapOverlayText");
    var overlayBtn = document.getElementById("flapOverlayBtn");

    var startBtn = document.getElementById("flapStartBtn");
    var stopBtn = document.getElementById("flapStopBtn");
    var stateBadge = document.getElementById("flapState");
    var camBadge = document.getElementById("flapCamState");

    var emName = document.getElementById("flapEmotion");
    var emConf = document.getElementById("flapConf");
    var emBars = document.getElementById("flapBars");

    var scoreEl = document.getElementById("flapScore");
    var statScore = document.getElementById("flapStatScore");
    var statBest = document.getElementById("flapStatBest");
    var msg = document.getElementById("flapMsg");

    var W = canvas.width, H = canvas.height;
    var stream = null;
    var pollTimer = null;
    var rafId = null;
    var running = false;
    var over = false;

    var bird = { x: 92, y: H / 2, r: 17, vy: 0, rot: 0 };
    var pipes = [];
    var score = 0;
    var best = Number(localStorage.getItem("flappy-best") || 0);
    var lastPipeAt = 0;
    var lastAction = "neutral";
    var lastStrength = 0;
    var actionRise = false;

    statBest.textContent = best;

    // ---------- 工具 ----------
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    function drawBars(probs) {
        if (!probs || typeof probs !== "object") { emBars.innerHTML = ""; return; }
        var keys = Object.keys(probs).filter(function (k) { return ACT_META[k]; });
        keys.sort(function (a, b) { return probs[b] - probs[a]; });
        emBars.innerHTML = keys.map(function (k) {
            var v = (Number(probs[k]) || 0) * 100;
            return '<div class="eb-row">' +
                '<span class="eb-name">' + ACT_META[k].cn + '</span>' +
                '<div class="eb-track"><i style="width:' + v.toFixed(1) + '%"></i></div>' +
                '<span class="eb-val">' + v.toFixed(1) + '</span></div>';
        }).join("");
    }

    function setAction(em) {
        if (!em || typeof em !== "object") em = { label: "neutral", score: 0, probs: {} };
        if (!ACT_META[em.label]) em.label = "neutral";
        lastAction = em.label;
        lastStrength = Number(em.score) || 0;
        actionRise = RISE_LABELS.indexOf(em.label) >= 0 && lastStrength >= 0.20;

        var meta = ACT_META[em.label];
        emName.textContent = meta.cn + " " + meta.emoji;
        emConf.textContent = "强度 " + Math.round(lastStrength * 100) + "%";
        drawBars(em.probs);
    }

    // ---------- 摄像头 ----------
    function openCamera() {
        if (stream) return Promise.resolve();
        return navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false })
            .then(function (s) {
                stream = s;
                video.srcObject = s;
                videoEmpty.style.display = "none";
                camBadge.textContent = "进行中";
            })
            .catch(function (e) {
                camBadge.textContent = "开启失败";
                msg.textContent = "摄像头打开失败：" + e.message;
            });
    }

    function closeCamera() {
        if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
        video.srcObject = null;
        videoEmpty.style.display = "block";
        camBadge.textContent = "未开启";
    }

    function grabFrame() {
        canvas.width = video.videoWidth || W;
        canvas.height = video.videoHeight || H;
        var c = document.createElement("canvas");
        c.width = video.videoWidth || W;
        c.height = video.videoHeight || H;
        var ctx2 = c.getContext("2d");
        ctx2.drawImage(video, 0, 0, c.width, c.height);
        return new Promise(function (resolve) { c.toBlob(resolve, "image/jpeg", 0.85); });
    }

    // ---------- 后端动作判定 ----------
    function pollAction() {
        if (!running || !stream) return;
        grabFrame().then(function (blob) {
            if (!blob || !running) return;
            var fd = new FormData();
            fd.append("file", blob, "frame.jpg");
            return fetch("/api/emotion", { method: "POST", body: fd });
        }).then(function (res) {
            if (!res) return;
            if (res.status === 401) { location.href = "/login"; return; }
            return res.json();
        }).then(function (data) {
            if (!running) return;
            if (!data || !data.detected) {
                actionRise = false;
                emName.textContent = "未检测到人脸";
                emConf.textContent = "";
                emBars.innerHTML = "";
                return;
            }
            var em = data.emotion || { label: "neutral", cn: "中性", score: 0, probs: {} };
            setAction(em);
        }).catch(function (e) {
            if (running) msg.textContent = "识别请求失败：" + e.message;
        });
    }

    // ---------- 游戏逻辑 ----------
    function resetGame() {
        bird.y = H / 2; bird.vy = 0; bird.rot = 0;
        pipes = [];
        score = 0;
        lastPipeAt = 0;
        over = false;
        actionRise = false;
        updateScore();
    }

    function spawnPipe(now) {
        var topH = 70 + Math.random() * (H - PIPE_GAP - 220);
        pipes.push({ x: W + 10, top: topH, bottom: topH + PIPE_GAP, passed: false });
        lastPipeAt = now;
    }

    function update(dt, now) {
        if (over) return;

        // 受力：有效动作抬升，否则下落
        if (actionRise) {
            bird.vy = FLAP_RISE;
        } else {
            bird.vy = Math.min(MAX_FALL, bird.vy + GRAVITY);
        }
        bird.y += bird.vy;
        bird.rot = clamp(bird.vy / MAX_FALL, -0.5, 0.9);

        // 管道
        if (now - lastPipeAt > PIPE_INTERVAL) spawnPipe(now);
        pipes.forEach(function (p) { p.x -= PIPE_SPEED; });
        pipes = pipes.filter(function (p) { return p.x + PIPE_W > -10; });

        // 计分
        pipes.forEach(function (p) {
            if (!p.passed && p.x + PIPE_W < bird.x - bird.r) {
                p.passed = true;
                score++;
                updateScore();
            }
        });

        // 碰撞：地面 / 天花板
        if (bird.y + bird.r >= H - 30) { bird.y = H - 30 - bird.r; return endGame("撞到地面！"); }
        if (bird.y - bird.r <= 0) { bird.y = bird.r; bird.vy = 0; }

        // 碰撞：管道
        for (var i = 0; i < pipes.length; i++) {
            var p = pipes[i];
            var inX = bird.x + bird.r > p.x && bird.x - bird.r < p.x + PIPE_W;
            if (inX && (bird.y - bird.r < p.top || bird.y + bird.r > p.bottom)) {
                return endGame("撞到管道！");
            }
        }
    }

    function draw() {
        // 天空
        var sky = ctx.createLinearGradient(0, 0, 0, H);
        sky.addColorStop(0, "#7ec8e3");
        sky.addColorStop(1, "#bfe9f0");
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, W, H);

        // 远景云
        ctx.fillStyle = "rgba(255,255,255,.7)";
        for (var c = 0; c < 3; c++) {
            var cx = ((Date.now() / 60 + c * 160) % (W + 120)) - 60;
            ctx.beginPath();
            ctx.arc(cx, 90 + c * 36, 22, 0, Math.PI * 2);
            ctx.arc(cx + 24, 90 + c * 36, 18, 0, Math.PI * 2);
            ctx.fill();
        }

        // 管道
        pipes.forEach(function (p) {
            drawPipe(p.x, 0, PIPE_W, p.top, true);
            drawPipe(p.x, p.bottom, PIPE_W, H - p.bottom, false);
        });

        // 地面
        ctx.fillStyle = "#7ec850";
        ctx.fillRect(0, H - 30, W, 30);
        ctx.fillStyle = "#5aa63a";
        for (var gx = 0; gx < W; gx += 24) ctx.fillRect(gx, H - 30, 12, 6);

        // 小鸟
        ctx.save();
        ctx.translate(bird.x, bird.y);
        ctx.rotate(bird.rot);
        // 身体
        ctx.fillStyle = "#f472b6";
        ctx.beginPath();
        ctx.arc(0, 0, bird.r, 0, Math.PI * 2);
        ctx.fill();
        // 肚皮
        ctx.fillStyle = "#fce7f3";
        ctx.beginPath();
        ctx.ellipse(2, 6, 9, 7, 0, 0, Math.PI * 2);
        ctx.fill();
        // 翅膀
        ctx.fillStyle = "#ec4899";
        ctx.beginPath();
        ctx.ellipse(-6, -2, 8, 5, -0.4, 0, Math.PI * 2);
        ctx.fill();
        // 眼睛
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(6, -5, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#111";
        ctx.beginPath();
        ctx.arc(8, -5, 2.4, 0, Math.PI * 2);
        ctx.fill();
        // 嘴
        ctx.fillStyle = "#f97316";
        ctx.beginPath();
        ctx.moveTo(14, 2); ctx.lineTo(26, 5); ctx.lineTo(14, 9);
        ctx.closePath(); ctx.fill();
        ctx.restore();

        // 分数
        ctx.fillStyle = "#1e293b";
        ctx.font = "bold 26px " + getComputedStyle(document.body).fontFamily;
        ctx.textAlign = "center";
        ctx.fillText(score, W / 2, 44);
    }

    function drawPipe(x, y, w, h, isTop) {
        if (h <= 0) return;
        var grad = ctx.createLinearGradient(x, 0, x + w, 0);
        grad.addColorStop(0, "#4d7c0f");
        grad.addColorStop(0.5, "#84cc16");
        grad.addColorStop(1, "#3f6212");
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, w, h);
        // 管口
        var capY = isTop ? y + h - 18 : y;
        ctx.fillStyle = "#65a30d";
        ctx.fillRect(x - 4, capY, w + 8, 18);
        ctx.strokeStyle = "rgba(0,0,0,.25)";
        ctx.strokeRect(x - 4, capY, w + 8, 18);
    }

    function loop(now) {
        if (!running) return;
        var dt = 16;
        update(dt, now);
        draw();
        rafId = requestAnimationFrame(loop);
    }

    function updateScore() {
        scoreEl.textContent = score;
        statScore.textContent = score;
        if (score > best) {
            best = score;
            localStorage.setItem("flappy-best", best);
            statBest.textContent = best;
        }
    }

    function startGame() {
        openCamera().then(function () {
            resetGame();
            running = true;
            over = false;
            overlay.style.display = "none";
            empty.style.display = "none";
            startBtn.disabled = true;
            stopBtn.disabled = false;
            stateBadge.textContent = "进行中";
            msg.textContent = "游戏开始！张嘴 / 抬头让小鸟往上飞。";
            clearInterval(pollTimer);
            pollTimer = setInterval(pollAction, POLL_INTERVAL);
            pollAction();
            cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(loop);
        });
    }

    function endGame(reason) {
        over = true;
        running = false;
        clearInterval(pollTimer);
        cancelAnimationFrame(rafId);
        startBtn.disabled = false;
        stopBtn.disabled = true;
        stateBadge.textContent = "已结束";
        overlayTitle.textContent = "本局结束";
        overlayText.textContent = reason + " 得分 " + score + "，最佳 " + best;
        overlayBtn.textContent = "再来一局";
        overlay.style.display = "flex";
        msg.textContent = reason + " 最终得分 " + score + "。";
    }

    function stopGame() {
        if (!running) return;
        running = false;
        clearInterval(pollTimer);
        cancelAnimationFrame(rafId);
        closeCamera();
        startBtn.disabled = false;
        stopBtn.disabled = true;
        stateBadge.textContent = "已结束";
        overlayTitle.textContent = "表情小鸟";
        overlayText.textContent = "张嘴 / 抬头 = 上飞，保持正对镜头";
        overlayBtn.textContent = "开始";
        overlay.style.display = "flex";
    }

    startBtn.addEventListener("click", startGame);
    overlayBtn.addEventListener("click", startGame);
    stopBtn.addEventListener("click", stopGame);
    window.addEventListener("beforeunload", closeCamera);

    // 初始画面
    draw();
})();
