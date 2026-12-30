# -*- coding: utf-8 -*-
"""
人脸识别系统（YuNet 检测 + SFace 深度特征比对）

相比原来的 Haar + LBPH：
- Haar 换成 YuNet（DNN 检测，带 5 点关键点，抗角度和光照更好）
- LBPH 换成 SFace（128 维深度特征 + 余弦相似度）
- 相似度低于阈值直接判「未知」，不会再硬凑一个最近姓名

启动：
    python app.py            交互选择模式
    python app.py web        直接启动网页版
    python app.py console    直接进入控制台菜单
"""

import os
import re
import csv
import json
import time
import shutil
import base64
import threading
from urllib.parse import quote
import numpy as np
import cv2

from PIL import Image, ImageDraw, ImageFont
from functools import wraps
from werkzeug.security import generate_password_hash, check_password_hash
from flask import (
    Flask, request, jsonify, render_template,
    Response, session, redirect, url_for, send_from_directory
)

# ===================== 配置区 =====================
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "face_database")      # 人脸照片（按人名分文件夹）
MODEL_DIR = os.path.join(BASE_DIR, "models")
TEMPLATE_DIR = os.path.join(BASE_DIR, "templates")

YUNET_PATH = os.path.join(MODEL_DIR, "yunet.onnx")
SFACE_PATH = os.path.join(MODEL_DIR, "sface.onnx")
FEATURE_DB = os.path.join(BASE_DIR, "face_features.npz")   # 特征库

CAMERA_ID = 0
SAVE_FACE_NUM = 5                 # 每人最多保存几张

DETECT_SCORE = 0.70               # YuNet 检测置信度下限
COSINE_THRESHOLD = 0.363          # SFace 官方阈值；认不出可降到 0.30，误认就调高
FACE_SIZE = (112, 112)            # SFace 输入尺寸

# 遮挡（口罩 / 手部遮挡）启发式判定：鼻点以下区域肤色像素占比低于此值，判定为被遮挡
OCCLUSION_SKIN_RATIO_MIN = 0.30

WEB_HOST = "127.0.0.1"
WEB_PORT = 5000

# 管理员账号：存在 admins.json，首次运行自动生成（密码用 PBKDF2 哈希，不存明文）
ADMIN_DB = os.path.join(BASE_DIR, "admins.json")
DEFAULT_ADMINS = [
    {"username": "admin", "display": "系统管理员", "password": "admin123"},
    {"username": "manager", "display": "值班管理员", "password": "manager123"},
]
SECRET_KEY = "sface-local-secret-change-me-2026"

# 录入记录：谁在什么时候录入了哪个人的第几张样本
ENROLL_LOG = os.path.join(BASE_DIR, "enroll_log.json")
ENROLL_LOG_KEEP = 2000             # 只保留最近 2000 条，避免文件无限增长

# 识别记录：每次识别留痕，用于统计与追溯
RECOGNIZE_LOG = os.path.join(BASE_DIR, "recognize_log.json")
RECOGNIZE_LOG_KEEP = 3000
RECORD_PAGE_SIZE = 20

# 可调参数（相似度阈值等）存这里，改完立即生效，不用改代码
CONFIG_DB = os.path.join(BASE_DIR, "config.json")
THRESHOLD_MIN, THRESHOLD_MAX = 0.20, 0.80
BEAUTY_MAX = 100                  # 实时画面美白强度上限（0 = 关闭）

# 比对历史：每次「结果对比」留一份摘要
COMPARE_LOG = os.path.join(BASE_DIR, "compare_log.json")
COMPARE_LOG_KEEP = 300

# 动漫头像重绘：输出目录（原图 + 动漫图存到同一文件夹）
ANIME_DIR = os.path.join(BASE_DIR, "avatars")
ANIME_LOG = os.path.join(BASE_DIR, "anime_log.json")
ANIME_LOG_KEEP = 500

# 腾讯混元 · 图像风格化（ImageToImage，图生图）。
# 密钥（SecretId / SecretKey）写在 config.json，不在代码里硬编码；未配置时前端提示。
# 鉴权：腾讯云 TC3-HMAC-SHA256 签名；接口为同步返回，无需轮询。
TX_ANIME_HOST = "aiart.tencentcloudapi.com"
TX_ANIME_SERVICE = "aiart"
TX_ANIME_VERSION = "2022-12-29"
TX_ANIME_REGION = "ap-guangzhou"
TX_ANIME_ACTION = "ImageToImage"

# 图生图风格编号（Styles 数组），挑偏动漫/二次元的几款放到下拉里
ANIME_STYLES = [
    {"value": "201", "label": "日系动漫"},
    {"value": "123", "label": "清新日漫"},
    {"value": "107", "label": "卡通插画"},
    {"value": "210", "label": "2.5D 动画"},
    {"value": "104", "label": "水彩画"},
    {"value": "134", "label": "厚涂手绘"},
]
ANIME_PROMPT = "二次元动漫头像，大眼睛，五官动漫化，保留人物发型与面部特征"
ANIME_STRENGTH = 0.7

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\simsun.ttc",
]
FONT_PATH = next((p for p in FONT_CANDIDATES if os.path.exists(p)), None)

os.makedirs(DB_PATH, exist_ok=True)
os.makedirs(MODEL_DIR, exist_ok=True)
os.makedirs(ANIME_DIR, exist_ok=True)

app = Flask(__name__, template_folder=TEMPLATE_DIR)
app.secret_key = SECRET_KEY


# ===================== 管理员账号库 =====================
def save_admins(admins):
    """管理员列表写入 admins.json（只存密码哈希）。"""
    with open(ADMIN_DB, "w", encoding="utf-8") as f:
        json.dump({"admins": admins}, f, ensure_ascii=False, indent=2)


def seed_admins():
    items = []
    now = time.strftime("%Y-%m-%d %H:%M")
    for acc in DEFAULT_ADMINS:
        items.append({
            "username": acc["username"],
            "display": acc["display"],
            "password_hash": generate_password_hash(acc["password"]),
            "created": now,
        })
    save_admins(items)
    return items


def load_admins():
    if not os.path.exists(ADMIN_DB):
        return seed_admins()

    try:
        with open(ADMIN_DB, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print("管理员配置读取失败：", e)
        return []

    admins = data.get("admins", []) if isinstance(data, dict) else data
    return admins if isinstance(admins, list) else []


def find_admin(username):
    for acc in load_admins():
        if acc.get("username") == username:
            return acc
    return None


def verify_admin(username, password):
    """校验通过返回账号字典，否则返回 None。"""
    acc = find_admin(username)
    if not acc:
        return None
    if not check_admin_password(acc, password):
        return None
    return acc


def check_admin_password(acc, password):
    """旧版 Werkzeug（<2.3）不认识 scrypt 哈希，这里兜住，避免登录直接 500。"""
    try:
        return check_password_hash(acc.get("password_hash", ""), password)
    except Exception:
        return False


def public_admins():
    """去掉密码哈希，供页面/接口展示。"""
    return [{
        "username": a.get("username", ""),
        "display": a.get("display", "") or a.get("username", ""),
        "created": a.get("created", ""),
    } for a in load_admins()]


# ===================== 录入记录（登记是谁录入的） =====================
def load_enroll_log():
    if not os.path.exists(ENROLL_LOG):
        return []
    try:
        with open(ENROLL_LOG, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print("录入记录读取失败：", e)
        return []
    logs = data.get("records", []) if isinstance(data, dict) else data
    return logs if isinstance(logs, list) else []


def save_enroll_log(records):
    try:
        with open(ENROLL_LOG, "w", encoding="utf-8") as f:
            json.dump({"records": records[-ENROLL_LOG_KEEP:]}, f, ensure_ascii=False, indent=1)
    except Exception as e:
        print("录入记录写入失败：", e)


def append_enroll_log(name, filename):
    """保存一张人脸样本后调用，记下姓名、文件名、时间和操作人。"""
    records = load_enroll_log()
    records.append({
        "name": name,
        "file": filename,
        "operator": session.get("display") or session.get("username") or "未登记",
        "account": session.get("username") or "",
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
    })
    save_enroll_log(records)


def enroll_log_summary():
    """按姓名汇总：样本数、最近录入时间、录入人（去重）。"""
    summary = {}
    for rec in load_enroll_log():
        name = (rec.get("name") or "").strip()
        if not name:
            continue
        item = summary.setdefault(name, {
            "name": name, "count": 0, "last_time": "", "last_operator": "", "operators": [],
        })
        item["count"] += 1
        stamp = rec.get("time") or ""
        operator = rec.get("operator") or "未登记"
        if stamp >= item["last_time"]:
            item["last_time"] = stamp
            item["last_operator"] = operator
        if operator not in item["operators"]:
            item["operators"].append(operator)

    return sorted(summary.values(), key=lambda x: x["last_time"], reverse=True)


# ===================== 可调参数（config.json） =====================
_cfg_cache = {"mtime": None, "threshold": COSINE_THRESHOLD, "beauty": 0}


def load_config():
    cfg = {"threshold": COSINE_THRESHOLD, "beauty": 0,
           "tx_secret_id": "", "tx_secret_key": ""}
    if os.path.exists(CONFIG_DB):
        try:
            with open(CONFIG_DB, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                cfg.update({k: v for k, v in data.items()
                            if k in ("threshold", "beauty", "tx_secret_id", "tx_secret_key")})
        except Exception as e:
            print("参数文件读取失败：", e)
    return cfg


def save_config(cfg):
    with open(CONFIG_DB, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    _cfg_cache["mtime"] = None


def _refresh_cfg():
    """阈值和美白强度一起缓存，按文件 mtime 失效；实时识别每帧都会调用。"""
    try:
        mtime = os.path.getmtime(CONFIG_DB)
    except OSError:
        return _cfg_cache

    if _cfg_cache["mtime"] != mtime:
        try:
            with open(CONFIG_DB, "r", encoding="utf-8") as f:
                data = json.load(f)
            threshold = float(data.get("threshold", COSINE_THRESHOLD))
            beauty = float(data.get("beauty", 0) or 0)
        except Exception:
            threshold, beauty = COSINE_THRESHOLD, 0
        _cfg_cache["threshold"] = min(THRESHOLD_MAX, max(THRESHOLD_MIN, threshold))
        _cfg_cache["beauty"] = int(min(BEAUTY_MAX, max(0, beauty)))
        _cfg_cache["mtime"] = mtime

    return _cfg_cache


def get_threshold():
    """读取当前相似度阈值；文件变更后自动刷新，实时识别每帧都会调用。"""
    return _refresh_cfg()["threshold"]


def get_beauty():
    """读取实时画面美白强度，0 表示关闭。"""
    return _refresh_cfg()["beauty"]


# ===================== 识别记录（统计与追溯） =====================
def load_recognize_log():
    if not os.path.exists(RECOGNIZE_LOG):
        return []
    try:
        with open(RECOGNIZE_LOG, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print("识别记录读取失败：", e)
        return []
    records = data.get("records", []) if isinstance(data, dict) else data
    return records if isinstance(records, list) else []


def save_recognize_log(records):
    try:
        with open(RECOGNIZE_LOG, "w", encoding="utf-8") as f:
            json.dump({"records": records[-RECOGNIZE_LOG_KEEP:]}, f, ensure_ascii=False, indent=1)
    except Exception as e:
        print("识别记录写入失败：", e)


def current_operator():
    """当前操作人显示名；实时识别线程里没有请求上下文，返回默认值。"""
    try:
        return session.get("display") or session.get("username") or "未登记"
    except Exception:
        return "实时识别"


def append_recognize_log(faces, source, dedupe=0, operator=None):
    """faces: [{"name","score","passed"}]。dedupe>0 时同名在该秒数内只记一次（实时识别用）。
    operator 显式传入时优先使用（实时识别跑在后台线程里，拿不到请求上下文的 session）。"""
    if not faces:
        return

    records = load_recognize_log()
    operator = operator or current_operator()
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    now_ts = time.time()

    last_seen = {}
    if dedupe > 0:
        for rec in reversed(records[-200:]):
            try:
                ts = time.mktime(time.strptime(rec.get("time", ""), "%Y-%m-%d %H:%M:%S"))
            except Exception:
                continue
            last_seen.setdefault(rec.get("name", ""), ts)

    added = 0
    for face in faces:
        name = face.get("name") or "未知"
        if dedupe > 0 and name in last_seen and now_ts - last_seen[name] < dedupe:
            continue
        records.append({
            "name": name,
            "score": round(float(face.get("score") or 0), 4),
            "passed": bool(face.get("passed")),
            "source": source,
            "operator": operator,
            "time": now,
        })
        last_seen[name] = now_ts
        added += 1

    if added:
        save_recognize_log(records)


def filter_recognize_log(records, name="", source="", date_range="all"):
    name = (name or "").strip()
    out = []
    today = time.strftime("%Y-%m-%d")
    week_ago = time.strftime("%Y-%m-%d", time.localtime(time.time() - 7 * 86400))

    for rec in records:
        if name and name not in (rec.get("name") or ""):
            continue
        if source and rec.get("source") != source:
            continue
        stamp = (rec.get("time") or "")[:10]
        if date_range == "today" and stamp != today:
            continue
        if date_range == "7d" and stamp < week_ago:
            continue
        out.append(rec)

    return list(reversed(out))          # 最新的在前


def recognize_stats(records=None):
    if records is None:
        records = load_recognize_log()

    today = time.strftime("%Y-%m-%d")
    today_records = [r for r in records if (r.get("time") or "").startswith(today)]
    passed_today = [r for r in today_records if r.get("passed")]

    persons = {}
    for rec in records:
        if rec.get("passed") and rec.get("name") and rec.get("name") != "未知":
            persons[rec["name"]] = persons.get(rec["name"], 0) + 1
    top = sorted(persons.items(), key=lambda x: x[1], reverse=True)[:5]

    buckets = [0] * 5
    for rec in records:
        score = float(rec.get("score") or 0)
        if score < 0.3:
            buckets[0] += 1
        elif score < 0.5:
            buckets[1] += 1
        elif score < 0.7:
            buckets[2] += 1
        elif score < 0.85:
            buckets[3] += 1
        else:
            buckets[4] += 1

    return {
        "today_total": len(today_records),
        "today_passed": len(passed_today),
        "today_rate": round(len(passed_today) * 100.0 / len(today_records), 1) if today_records else 0.0,
        "total": len(records),
        "unknown_total": len([r for r in records if not r.get("passed")]),
        "persons": len(persons),
        "top": [{"name": k, "count": v} for k, v in top],
        "buckets": buckets,
    }


# ===================== 比对历史 =====================
def load_compare_log():
    if not os.path.exists(COMPARE_LOG):
        return []
    try:
        with open(COMPARE_LOG, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print("比对历史读取失败：", e)
        return []
    records = data.get("records", []) if isinstance(data, dict) else data
    return records if isinstance(records, list) else []


def save_compare_log(records):
    try:
        with open(COMPARE_LOG, "w", encoding="utf-8") as f:
            json.dump({"records": records[-COMPARE_LOG_KEEP:]}, f, ensure_ascii=False, indent=1)
    except Exception as e:
        print("比对历史写入失败：", e)


def append_compare_log(faces):
    if not faces:
        return
    records = load_compare_log()
    passed = [f for f in faces if f.get("passed")]
    records.append({
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "operator": current_operator(),
        "total": len(faces),
        "passed": len(passed),
        "faces": [{
            "name": f.get("name", "未知"),
            "score": round(float(f.get("score") or 0), 4),
            "passed": bool(f.get("passed")),
        } for f in faces],
    })
    save_compare_log(records)


# ===================== 动漫头像重绘（在线接口） =====================
def load_anime_log():
    if not os.path.exists(ANIME_LOG):
        return []
    try:
        with open(ANIME_LOG, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        print("动漫重绘记录读取失败：", e)
        return []
    records = data.get("records", []) if isinstance(data, dict) else data
    return records if isinstance(records, list) else []


def save_anime_log(records):
    try:
        with open(ANIME_LOG, "w", encoding="utf-8") as f:
            json.dump({"records": records[-ANIME_LOG_KEEP:]}, f,
                      ensure_ascii=False, indent=1)
    except Exception as e:
        print("动漫重绘记录写入失败：", e)


def _anime_api_conf():
    cfg = load_config()
    return str(cfg.get("tx_secret_id") or "").strip(), \
           str(cfg.get("tx_secret_key") or "").strip()


def _tx_sign_request(secret_id, secret_key, timestamp, payload_str):
    """腾讯云 TC3-HMAC-SHA256 签名，返回请求头所需 Authorization / Content-Type。"""
    import hashlib
    import hmac as hmac_mod

    date = time.strftime("%Y-%m-%d", time.gmtime(timestamp))
    service = TX_ANIME_SERVICE
    credential_scope = "%s/%s/tc3_request" % (date, service)

    ct = "application/json"
    canonical_headers = "content-type:%s\nhost:%s\n" % (ct, TX_ANIME_HOST)
    signed_headers = "content-type;host"
    hashed_payload = hashlib.sha256(payload_str.encode("utf-8")).hexdigest()

    canonical_request = "\n".join([
        "POST", "/", "", canonical_headers, signed_headers, hashed_payload
    ])
    hashed_canonical = hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()
    string_to_sign = "\n".join([
        "TC3-HMAC-SHA256", str(timestamp), credential_scope, hashed_canonical
    ])

    secret_date = hmac_mod.new(("TC3" + secret_key).encode("utf-8"),
                               date.encode("utf-8"), hashlib.sha256).digest()
    secret_service = hmac_mod.new(secret_date, service.encode("utf-8"),
                                  hashlib.sha256).digest()
    secret_signing = hmac_mod.new(secret_service, b"tc3_request",
                                  hashlib.sha256).digest()
    signature = hmac_mod.new(secret_signing, string_to_sign.encode("utf-8"),
                             hashlib.sha256).hexdigest()

    authorization = "TC3-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s" % (
        secret_id, credential_scope, signed_headers, signature)
    return authorization, ct


def _tx_call_anime(secret_id, secret_key, image_b64, style):
    """调用混元图像风格化（图生图，同步），返回动漫图 URL。失败抛带消息的异常。"""
    import requests

    payload = {
        "InputImage": image_b64,   # 纯 base64，不带 data: 前缀
        "Prompt": ANIME_PROMPT,
        "Styles": [style],
        "Strength": ANIME_STRENGTH,
        "RspImgType": "url",
    }
    payload_str = json.dumps(payload, ensure_ascii=False)
    timestamp = int(time.time())
    authorization, ct = _tx_sign_request(secret_id, secret_key, timestamp, payload_str)

    headers = {
        "Authorization": authorization,
        "Content-Type": ct,
        "Host": TX_ANIME_HOST,
        "X-TC-Action": TX_ANIME_ACTION,
        "X-TC-Timestamp": str(timestamp),
        "X-TC-Version": TX_ANIME_VERSION,
        "X-TC-Region": TX_ANIME_REGION,
    }
    resp = requests.post("https://" + TX_ANIME_HOST, headers=headers,
                         data=payload_str.encode("utf-8"), timeout=30)
    try:
        data = resp.json()
    except Exception:
        raise RuntimeError("服务返回异常（HTTP %d）" % resp.status_code)

    response = data.get("Response") or {}
    err = response.get("Error")
    if err:
        code = err.get("Code") or ""
        msg = err.get("Message") or "腾讯云接口错误"
        raise RuntimeError(("%s：%s" % (code, msg)) if code else msg)
    result = response.get("ResultImage")
    if not result:
        raise RuntimeError("接口未返回动漫图片")
    return result


def _download_to(url, save_path):
    import requests
    resp = requests.get(url, timeout=30)
    resp.raise_for_status()
    with open(save_path, "wb") as f:
        f.write(resp.content)


# ===================== 登录校验 =====================
def is_admin():
    return session.get("is_admin") is True


def login_required_api(func):
    @wraps(func)
    def wrapper(*args, **kwargs):
        if not is_admin():
            return jsonify({"code": 401, "msg": "请先登录管理员账号"}), 401
        return func(*args, **kwargs)

    return wrapper


def login_required_page(func):
    @wraps(func)
    def wrapper(*args, **kwargs):
        if not is_admin():
            return redirect(url_for("login"))
        return func(*args, **kwargs)

    return wrapper


# ===================== 中文路径读写 =====================
def cv_imread(file_path):
    try:
        data = np.fromfile(file_path, dtype=np.uint8)
        return cv2.imdecode(data, cv2.IMREAD_COLOR)
    except Exception:
        return None


def cv_imwrite(file_path, img):
    try:
        ext = os.path.splitext(file_path)[1].lower() or ".jpg"
        ok, buf = cv2.imencode(ext, img)
        if not ok:
            return False
        buf.tofile(file_path)
        return True
    except Exception:
        return False


# ===================== 模型加载 =====================
_detector = None
_sface = None
_det_lock = threading.Lock()
_feat_lock = threading.Lock()


def get_detector():
    global _detector
    if _detector is None:
        if not os.path.exists(YUNET_PATH):
            raise FileNotFoundError("缺少模型：%s" % YUNET_PATH)
        _detector = cv2.FaceDetectorYN.create(
            YUNET_PATH, "", (320, 320), DETECT_SCORE, 0.3, 5000
        )
    return _detector


def get_sface():
    global _sface
    if _sface is None:
        if not os.path.exists(SFACE_PATH):
            raise FileNotFoundError("缺少模型：%s" % SFACE_PATH)
        _sface = cv2.FaceRecognizerSF.create(SFACE_PATH, "")
    return _sface


def detect_faces(frame):
    """返回人脸数组列表，每个元素 shape=(15,)。"""
    h, w = frame.shape[:2]
    with _det_lock:
        det = get_detector()
        det.setInputSize((w, h))
        _, faces = det.detect(frame)

    if faces is None:
        return []

    return [
        np.asarray(f, dtype=np.float32)
        for f in faces
        if float(f[-1]) >= DETECT_SCORE
    ]


def normalize(vec):
    vec = vec.reshape(-1).astype(np.float32)
    n = float(np.linalg.norm(vec))
    return None if n < 1e-8 else (vec / n)


def face_feature(frame, face):
    """对检测到的人脸做对齐，并提取 128 维归一化特征。"""
    sf = get_sface()
    try:
        with _feat_lock:
            aligned = sf.alignCrop(
                frame, np.asarray(face, dtype=np.float32).reshape(1, -1)
            )
            feat = sf.feature(aligned)
        return normalize(np.asarray(feat))
    except Exception:
        return None


def _skin_mask(roi_bgr):
    """返回肤色二值掩码（HSV 宽范围，覆盖常见肤色与光照）。"""
    hsv = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2HSV)
    lower1 = np.array([0, 30, 50])
    upper1 = np.array([22, 170, 255])
    lower2 = np.array([160, 30, 50])
    upper2 = np.array([180, 170, 255])
    return cv2.inRange(hsv, lower1, upper1) | cv2.inRange(hsv, lower2, upper2)


def assess_occlusion(frame, face):
    """启发式判断下半脸是否被口罩 / 手等遮挡。
    依据鼻点以下区域的肤色像素占比：口罩、围巾等非肤色覆盖会让占比明显偏低。
    返回 (occluded: bool, reason: str)。"""
    h, w = frame.shape[:2]
    x, y, bw, bh = [int(v) for v in face[:4]]
    nose_y = float(face[9])
    rx1 = max(0, x + int(bw * 0.15))
    rx2 = min(w, x + int(bw * 0.85))
    ry1 = max(0, int(nose_y))
    ry2 = min(h, y + bh)
    if ry2 <= ry1 or rx2 <= rx1:
        return True, "遮挡"
    roi = frame[ry1:ry2, rx1:rx2]
    if roi.size == 0:
        return True, "遮挡"
    skin = _skin_mask(roi)
    ratio = float(np.count_nonzero(skin)) / skin.size
    if ratio < OCCLUSION_SKIN_RATIO_MIN:
        return True, "遮挡"
    return False, ""


def image_feature(img):
    """从一张图里提特征：优先检测人脸，检测不到就整图 resize 兜底。"""
    faces = detect_faces(img)
    if faces:
        face = max(faces, key=lambda f: float(f[2]) * float(f[3]))
        feat = face_feature(img, face)
        if feat is not None:
            return feat

    try:
        sf = get_sface()
        with _feat_lock:
            feat = sf.feature(cv2.resize(img, FACE_SIZE))
        return normalize(np.asarray(feat))
    except Exception:
        return None


# ===================== 特征库 =====================
def empty_db():
    return np.zeros((0, 128), dtype=np.float32), np.array([], dtype="<U1")


def load_feature_db():
    """返回 (features[N,128], names[N])。"""
    if not os.path.exists(FEATURE_DB):
        return empty_db()

    try:
        data = np.load(FEATURE_DB, allow_pickle=False)
        feats = np.asarray(data["features"], dtype=np.float32)
        names = np.asarray(data["names"])

        if feats.size == 0:
            return empty_db()

        if feats.ndim == 1:
            feats = feats.reshape(1, -1)

        return feats, names
    except Exception as e:
        print("特征库读取失败：", e)
        return empty_db()


def save_feature_db(features, names):
    features = np.asarray(features, dtype=np.float32)
    if features.size == 0:
        features = np.zeros((0, 128), dtype=np.float32)
        names = np.array([], dtype="<U1")

    np.savez(FEATURE_DB, features=features, names=np.asarray(names))


def list_person_photos():
    """返回 [(name, path, mtime)]。"""
    items = []
    if not os.path.isdir(DB_PATH):
        return items

    for name in sorted(os.listdir(DB_PATH)):
        pdir = os.path.join(DB_PATH, name)
        if not os.path.isdir(pdir):
            continue
        for fn in sorted(os.listdir(pdir)):
            if not fn.lower().endswith((".jpg", ".jpeg", ".png", ".bmp")):
                continue
            fp = os.path.join(pdir, fn)
            try:
                items.append((name, fp, os.path.getmtime(fp)))
            except OSError:
                pass
    return items


def rebuild_feature_db(verbose=True):
    """扫描 face_database 重建特征库。返回 (人数, 照片数)。"""
    photos = list_person_photos()
    feats, names = [], []

    for name, path, _ in photos:
        img = cv_imread(path)
        if img is None:
            if verbose:
                print("跳过无法读取：", path)
            continue

        feat = image_feature(img)
        if feat is None:
            if verbose:
                print("跳过无法提特征：", path)
            continue

        feats.append(feat)
        names.append(name)

    save_feature_db(feats, names)

    if verbose:
        print("特征库已重建：%d 张人脸 / %d 人" % (
            len(feats), len(set(names))
        ))
    return len(set(names)), len(feats)


def ensure_feature_db():
    """特征库不存在，或照片比特征库新时自动重建。"""
    if not os.path.exists(FEATURE_DB):
        print("首次运行，正在建立特征库…")
        rebuild_feature_db()
        return

    db_mtime = os.path.getmtime(FEATURE_DB)
    photos = list_person_photos()
    if photos and max(p[2] for p in photos) > db_mtime:
        print("检测到人脸照片有变化，正在重建特征库…")
        rebuild_feature_db()


def get_user_counts():
    data = {}
    if not os.path.isdir(DB_PATH):
        return data

    for name in os.listdir(DB_PATH):
        p = os.path.join(DB_PATH, name)
        if not os.path.isdir(p):
            continue
        n = len([
            f for f in os.listdir(p)
            if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))
        ])
        data[name] = min(n, SAVE_FACE_NUM)
    return data


def people_list():
    """人员库：每个人 + 样本缩略图 + 最近录入信息。"""
    summary = {item["name"]: item for item in enroll_log_summary()}
    items = []

    if not os.path.isdir(DB_PATH):
        return items

    for name in sorted(os.listdir(DB_PATH)):
        pdir = os.path.join(DB_PATH, name)
        if not os.path.isdir(pdir):
            continue

        photos = sorted([
            f for f in os.listdir(pdir)
            if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))
        ])
        info = summary.get(name, {})

        items.append({
            "name": name,
            "count": len(photos),
            "photos": [{
                "file": f,
                "url": "/db_image/%s/%s" % (quote(name), quote(f)),
            } for f in photos],
            "last_time": info.get("last_time", ""),
            "operators": info.get("operators", []),
            "full": len(photos) >= SAVE_FACE_NUM,
        })

    items.sort(key=lambda x: x["last_time"], reverse=True)
    return items


# ===================== 识别 =====================
def match_feature(feat, features, names):
    """返回 (name, score)。score 为余弦相似度，越大越像。"""
    if feat is None or features is None or len(features) == 0:
        return "未知", 0.0

    sims = features @ feat
    idx = int(np.argmax(sims))
    score = float(sims[idx])

    if score < get_threshold():
        return "未知", score

    return str(names[idx]), score


def detect_and_recognize(frame, features, names):
    """返回 (画好框的图像, 结果列表)。"""
    out = frame.copy()
    faces = detect_faces(frame)
    results = []

    for face in faces:
        x, y, w, h = [int(v) for v in face[:4]]

        occluded, _ = assess_occlusion(frame, face)
        if occluded:
            results.append({
                "name": "遮挡",
                "score": 0.0,
                "box": [x, y, w, h],
                "occluded": True,
            })
            color = (0, 165, 255)  # 橙色：遮挡提示
            cv2.rectangle(out, (x, y), (x + w, y + h), color, 3)
            font_size = max(22, int(h * 0.28))
            text_y = y - font_size - 12
            if text_y < 0:
                text_y = y + 6
            out = draw_label(out, "遮挡 · 请摘口罩", x, text_y, font_size, color)
            continue

        feat = face_feature(frame, face)
        name, score = match_feature(feat, features, names)

        results.append({
            "name": name,
            "score": round(score, 3),
            "box": [x, y, w, h],
            "occluded": False,
        })

        color = (0, 200, 0) if name != "未知" else (0, 0, 230)
        cv2.rectangle(out, (x, y), (x + w, y + h), color, 3)

        font_size = max(22, int(h * 0.28))
        text = "%s %.1f%%" % (name, score * 100)

        text_y = y - font_size - 12
        if text_y < 0:
            text_y = y + 6

        out = draw_label(out, text, x, text_y, font_size, color)

    return out, results


WIN_ENROLL = "FaceID - Enroll (s=save, q=quit)"
WIN_REALTIME = "FaceID - Realtime (q=quit)"
WIN_IMAGE = "FaceID - Image"
WIN_VIDEO = "FaceID - Video (q=quit)"


def window_alive(win_name):
    """HighGUI 点右上角 × 不会自己跳出循环，靠这个判断窗口是否还开着。"""
    try:
        return cv2.getWindowProperty(win_name, cv2.WND_PROP_VISIBLE) >= 1
    except Exception:
        return False


def draw_label(img, text, x, y, font_size, color_bgr):
    if FONT_PATH:
        font = ImageFont.truetype(FONT_PATH, font_size)
    else:
        font = ImageFont.load_default()

    pil = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil)

    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    pad = max(4, font_size // 8)

    # 贴着画面右/下边缘时把标签收回画面内，避免文字被裁掉
    W, H = pil.size
    box_w = tw + pad * 2
    box_h = th + pad * 2
    if x + box_w > W:
        x = max(0, W - box_w)
    if x < 0:
        x = 0
    if y + box_h > H:
        y = max(0, H - box_h)
    if y < 0:
        y = 0

    draw.rectangle(
        [x, y, x + box_w, y + box_h],
        fill=(0, 0, 0)
    )
    rgb = (int(color_bgr[2]), int(color_bgr[1]), int(color_bgr[0]))
    draw.text((x + pad, y + pad), text, font=font, fill=rgb)

    return cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


# ===================== 采集质量评估 =====================
def beauty_frame(frame, strength):
    """实时画面美白：肤色区域磨皮 + 提亮。

    掩膜在 1/4 分辨率上算（快 16 倍）再放大回去，混合在 float32 上做。
    640x480 单帧约 25 ms，比逐像素判肤色快 1/4 左右。
    """
    s = max(0, min(BEAUTY_MAX, float(strength))) / 100.0
    if s <= 0:
        return frame

    soft = cv2.GaussianBlur(frame, (0, 0), 1.4)

    small = cv2.resize(frame, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
    s_b = small[:, :, 0].astype(np.int16)
    s_g = small[:, :, 1].astype(np.int16)
    s_r = small[:, :, 2].astype(np.int16)
    mx = np.maximum(np.maximum(s_r, s_g), s_b)
    mn = np.minimum(np.minimum(s_r, s_g), s_b)
    mask_small = ((s_r > 60) & (s_g > 32) & (s_b > 18) &
                  (s_r > s_g) & (s_r >= s_b) &
                  ((mx - mn) > 10) & (np.abs(s_r - s_g) > 8))
    if not mask_small.any():
        return frame

    mask_u8 = mask_small.astype(np.uint8) * 255
    mask = cv2.resize(mask_u8, (frame.shape[1], frame.shape[0]),
                      interpolation=cv2.INTER_LINEAR)
    k = (mask.astype(np.float32) / 255.0)[:, :, None]

    f = frame.astype(np.float32)
    sm = soft.astype(np.float32)
    blend = 0.55 * s   # 磨皮
    lift = 0.30 * s    # 美白

    out = f + (sm - f) * (k * blend)
    # 蓝色通道略保守，避免肤色发灰（OpenCV 通道顺序 BGR）
    factor = np.array([0.97, 1.0, 1.0], dtype=np.float32)
    out = out + (255.0 - out) * (k * lift) * factor
    return np.clip(out, 0, 255).astype(np.uint8)


def face_quality(frame, face):
    """按亮度 / 清晰度 / 人脸占比给采集质量打分（0-100）。"""
    h_img, w_img = frame.shape[:2]
    x, y, w, h = [int(v) for v in face[:4]]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(w_img, x + w), min(h_img, y + h)
    crop = frame[y0:y1, x0:x1]
    if crop.size == 0:
        return {"score": 0, "level": "无法评估", "hints": ["人脸位置异常，请重新采集"]}

    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    brightness = float(gray.mean())
    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    ratio = (w * h) / float(max(1, w_img * h_img))

    if 95 <= brightness <= 185:
        b_score = 100.0
    else:
        b_score = max(0.0, 100.0 - abs(brightness - 140) * 0.9)

    s_score = min(100.0, sharpness / 3.0)
    a_score = min(100.0, ratio / 0.12 * 100.0)
    if ratio > 0.65:
        a_score = 75.0

    score = int(round(b_score * 0.35 + s_score * 0.45 + a_score * 0.20))
    score = max(0, min(100, score))

    hints = []
    if brightness < 80:
        hints.append("画面偏暗，补光或换个亮一点的位置")
    elif brightness > 205:
        hints.append("有点过曝，避开正对强光")
    if sharpness < 60:
        hints.append("略微发糊，端稳或稍微靠近")
    if ratio < 0.04:
        hints.append("人脸偏小，靠近镜头一些")
    if ratio > 0.65:
        hints.append("贴得太近，退后一点露出完整脸型")

    level = "优秀" if score >= 85 else "良好" if score >= 70 else "一般" if score >= 55 else "偏差"

    return {
        "score": score,
        "level": level,
        "brightness": round(brightness, 1),
        "sharpness": round(sharpness, 1),
        "ratio": round(ratio * 100, 1),
        "hints": hints,
    }


# ===================== 页面与登录 =====================
def page_context(active, page_title):
    """三个页面共用的模板上下文。"""
    users = get_user_counts()
    return dict(
        active=active,
        page_title=page_title,
        users=users,
        max_num=SAVE_FACE_NUM,
        threshold=round(get_threshold(), 3),
        thr_min=THRESHOLD_MIN,
        thr_max=THRESHOLD_MAX,
        stats={
            "persons": len(users),
            "photos": int(sum(users.values())),
        },
    )


@app.route('/')
@login_required_page
def index():
    ctx = page_context("enroll", "人脸录入")
    ctx["enroll_log"] = enroll_log_summary()
    return render_template("enroll.html", **ctx)


@app.route('/realtime')
@login_required_page
def realtime_page():
    return render_template("realtime.html", **page_context("realtime", "实时识别"))


@app.route('/compare')
@login_required_page
def compare_page():
    return render_template("compare.html", **page_context("compare", "结果对比"))


@app.route('/records')
@login_required_page
def records_page():
    ctx = page_context("records", "识别记录")
    records = load_recognize_log()
    ctx["record_stats"] = recognize_stats(records)
    ctx["records"] = filter_recognize_log(records)[:RECORD_PAGE_SIZE]
    ctx["record_total"] = len(records)
    return render_template("records.html", **ctx)


@app.route('/people')
@login_required_page
def people_page():
    ctx = page_context("people", "人员库")
    ctx["people"] = people_list()
    return render_template("people.html", **ctx)


@app.route('/admins')
@login_required_page
def admins_page():
    ctx = page_context("admins", "账号管理")
    ctx["admins"] = public_admins()
    return render_template("admins.html", **ctx)


@app.route('/anime')
@login_required_page
def anime_page():
    ctx = page_context("anime", "动漫头像")
    ctx["anime_styles"] = ANIME_STYLES
    cfg = load_config()
    ctx["anime_ready"] = bool(cfg.get("tx_secret_id"))
    return render_template("anime.html", **ctx)




@app.route('/db_image/<name>/<filename>')
@login_required_page
def db_image(name, filename):
    """把 face_database 里的样本图给前端展示（仅登录后可访问）。"""
    return send_from_directory(os.path.join(DB_PATH, name), filename)


@app.route('/anime_image/<batch>/<filename>')
@login_required_page
def anime_image(batch, filename):
    """展示 avatars 目录下保存的原图 / 动漫图（挡路径穿越）。"""
    batch = os.path.basename(batch)
    filename = os.path.basename(filename)
    return send_from_directory(os.path.join(ANIME_DIR, batch), filename)


def login_stats():
    """登录页顶部概览用：人员数、样本数、当前阈值、默认账号名。"""
    photos = list_person_photos()
    try:
        threshold = get_threshold()
    except Exception:
        threshold = COSINE_THRESHOLD
    try:
        admins = load_admins()
        default_user = admins[0].get("username", "") if admins else ""
    except Exception:
        default_user = ""
    return {
        "persons": len({name for name, _, _ in photos}),
        "samples": len(photos),
        "threshold": threshold,
        "default_user": default_user,
    }


@app.route('/login', methods=['GET', 'POST'])
def login():
    if is_admin():
        return redirect(url_for("index"))

    if request.method == 'GET':
        return render_template("login.html", stats=login_stats())

    username = request.form.get("username", "").strip()
    password = request.form.get("password", "")

    acc = verify_admin(username, password)
    if acc:
        session["is_admin"] = True
        session["username"] = acc["username"]
        session["display"] = acc.get("display") or acc["username"]
        return redirect(url_for("index"))

    return render_template("login.html", msg="账号或密码错误", stats=login_stats())


@app.route('/logout')
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route('/api/users')
@login_required_api
def api_users():
    return jsonify({
        "code": 1,
        "max": SAVE_FACE_NUM,
        "users": get_user_counts()
    })


@app.route('/api/rebuild', methods=['POST'])
@login_required_api
def api_rebuild():
    people, faces_count = rebuild_feature_db()
    return jsonify({
        "code": 1,
        "msg": "特征库已重建：%d 人 / %d 张" % (people, faces_count)
    })


@app.route('/api/recent')
@login_required_api
def api_recent():
    """最近录入的样本：每人只取最新一张，按时间倒序。"""
    items = sorted(list_person_photos(), key=lambda x: x[2], reverse=True)
    out, seen = [], set()
    for name, path, mtime in items:
        if name in seen:
            continue
        seen.add(name)
        out.append({
            "name": name,
            "url": url_for('db_image', name=name,
                           filename=os.path.basename(path)),
            "time": time.strftime("%Y-%m-%d %H:%M",
                                  time.localtime(mtime)),
        })
        if len(out) >= 6:
            break
    return jsonify({"code": 1, "items": out})


# ===================== 管理员账号接口 =====================
@app.route('/api/admins')
@login_required_api
def api_admins():
    return jsonify({
        "code": 1,
        "items": public_admins(),
        "current": session.get("username"),
    })


@app.route('/api/admins', methods=['POST'])
@login_required_api
def api_admin_add():
    data = request.get_json(silent=True) or request.form
    username = (data.get("username") or "").strip()
    display = (data.get("display") or "").strip()
    password = data.get("password") or ""
    confirm = data.get("confirm") or password

    if not username:
        return jsonify({"code": 0, "msg": "请填写登录账号"})
    if not re.match(r"^[A-Za-z0-9_]{3,20}$", username):
        return jsonify({"code": 0, "msg": "账号只能用字母、数字、下划线，3-20 位"})
    if find_admin(username):
        return jsonify({"code": 0, "msg": "账号 %s 已存在" % username})
    if len(password) < 6:
        return jsonify({"code": 0, "msg": "密码至少 6 位"})
    if password != confirm:
        return jsonify({"code": 0, "msg": "两次输入的密码不一致"})

    admins = load_admins()
    admins.append({
        "username": username,
        "display": display or username,
        "password_hash": generate_password_hash(password),
        "created": time.strftime("%Y-%m-%d %H:%M"),
    })
    save_admins(admins)
    return jsonify({"code": 1, "msg": "已添加管理员 %s" % username})


@app.route('/api/admins/delete', methods=['POST'])
@login_required_api
def api_admin_delete():
    data = request.get_json(silent=True) or request.form
    username = (data.get("username") or "").strip()
    if not username:
        return jsonify({"code": 0, "msg": "缺少账号参数"})
    if username == session.get("username"):
        return jsonify({"code": 0, "msg": "不能删除当前登录的账号"})

    admins = load_admins()
    left = [a for a in admins if a.get("username") != username]
    if len(left) == len(admins):
        return jsonify({"code": 0, "msg": "账号不存在"})
    if not left:
        return jsonify({"code": 0, "msg": "至少要保留一个管理员"})

    save_admins(left)
    return jsonify({"code": 1, "msg": "已删除管理员 %s" % username})


@app.route('/api/admins/password', methods=['POST'])
@login_required_api
def api_admin_password():
    """修改当前登录管理员自己的密码。"""
    data = request.get_json(silent=True) or request.form
    current = data.get("current") or ""
    new = data.get("new") or ""
    confirm = data.get("confirm") or ""

    me = session.get("username") or ""
    acc = find_admin(me)
    if not acc:
        return jsonify({"code": 0, "msg": "当前账号不存在，请重新登录"})
    if not current:
        return jsonify({"code": 0, "msg": "请填写当前密码"})
    if not check_admin_password(acc, current):
        return jsonify({"code": 0, "msg": "当前密码不正确"})
    if len(new) < 6:
        return jsonify({"code": 0, "msg": "新密码至少 6 位"})
    if new != confirm:
        return jsonify({"code": 0, "msg": "两次输入的新密码不一致"})
    if new == current:
        return jsonify({"code": 0, "msg": "新密码不能与当前密码相同"})

    admins = load_admins()
    for item in admins:
        if item.get("username") == me:
            item["password_hash"] = generate_password_hash(new)
            item["updated"] = time.strftime("%Y-%m-%d %H:%M")
    save_admins(admins)
    return jsonify({"code": 1, "msg": "密码已更新，下次登录请使用新密码"})


# ===================== 录入记录接口 =====================
@app.route('/api/enroll_log')
@login_required_api
def api_enroll_log():
    items = enroll_log_summary()
    return jsonify({
        "code": 1,
        "items": items,
        "total": len(load_enroll_log()),
    })


# ===================== 识别记录接口 =====================
@app.route('/api/records')
@login_required_api
def api_records():
    name = request.args.get("name", "")
    source = request.args.get("source", "")
    date_range = request.args.get("range", "all")
    try:
        page = int(request.args.get("page", 1))
    except ValueError:
        page = 1

    records = load_recognize_log()
    filtered = filter_recognize_log(records, name, source, date_range)
    total = len(filtered)
    pages = max(1, (total + RECORD_PAGE_SIZE - 1) // RECORD_PAGE_SIZE)
    page = min(max(1, page), pages)
    start = (page - 1) * RECORD_PAGE_SIZE

    return jsonify({
        "code": 1,
        "items": filtered[start:start + RECORD_PAGE_SIZE],
        "total": total,
        "page": page,
        "pages": pages,
        "size": RECORD_PAGE_SIZE,
        "stats": recognize_stats(records),
    })


@app.route('/records/export.csv')
@login_required_page
def records_export():
    filtered = filter_recognize_log(
        load_recognize_log(),
        request.args.get("name", ""),
        request.args.get("source", ""),
        request.args.get("range", "all"),
    )

    import io
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["时间", "姓名", "相似度", "结果", "来源", "操作人"])
    for rec in filtered:
        writer.writerow([
            rec.get("time", ""),
            rec.get("name", ""),
            "%.4f" % float(rec.get("score") or 0),
            "通过" if rec.get("passed") else "未匹配",
            rec.get("source", ""),
            rec.get("operator", ""),
        ])

    body = "\ufeff" + buf.getvalue()
    return Response(
        body,
        mimetype="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=recognize_log.csv"},
    )


def _xlsx_col(idx):
    """0 -> A, 25 -> Z, 26 -> AA"""
    name = ""
    idx += 1
    while idx:
        idx, left = divmod(idx - 1, 26)
        name = chr(65 + left) + name
    return name


def build_xlsx(headers, rows, widths=None):
    """不依赖第三方库，直接拼一个 xlsx（列宽预设好，避免 Excel 里显示 #####）。"""
    from xml.sax.saxutils import escape as xesc
    import zipfile
    import io

    def cell(ref, value):
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return '<c r="%s"><v>%s</v></c>' % (ref, value)
        return '<c r="%s" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>' % (ref, xesc(str(value)))

    xml_rows = []
    all_rows = [list(headers)] + [list(r) for r in rows]
    for r_idx, row in enumerate(all_rows, start=1):
        cells = "".join(cell("%s%d" % (_xlsx_col(c_idx), r_idx), value)
                        for c_idx, value in enumerate(row))
        xml_rows.append('<row r="%d">%s</row>' % (r_idx, cells))

    widths = widths or []
    cols_xml = ""
    if widths:
        parts = []
        for i, w in enumerate(widths):
            parts.append('<col min="%d" max="%d" width="%s" customWidth="1"/>' % (i + 1, i + 1, w))
        cols_xml = "<cols>%s</cols>" % "".join(parts)

    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
        + cols_xml +
        "<sheetData>" + "".join(xml_rows) + "</sheetData></worksheet>"
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="识别记录" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/worksheets/sheet1.xml", sheet)
    return buf.getvalue()


@app.route('/records/export.xlsx')
@login_required_page
def records_export_xlsx():
    filtered = filter_recognize_log(
        load_recognize_log(),
        request.args.get("name", ""),
        request.args.get("source", ""),
        request.args.get("range", "all"),
    )

    rows = []
    for rec in filtered:
        rows.append([
            rec.get("time", ""),
            rec.get("name", ""),
            "%.1f%%" % (float(rec.get("score") or 0) * 100),
            "通过" if rec.get("passed") else "未匹配",
            rec.get("source", ""),
            rec.get("operator", ""),
        ])

    data = build_xlsx(
        ["时间", "姓名", "相似度", "结果", "来源", "操作人"],
        rows,
        widths=[21, 14, 11, 10, 12, 16],
    )
    return Response(
        data,
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=recognize_log_%s.xlsx" % time.strftime("%Y%m%d_%H%M")},
    )


# ===================== 比对历史接口 =====================
@app.route('/api/compare_log')
@login_required_api
def api_compare_log():
    try:
        limit = int(request.args.get("limit", 8))
    except ValueError:
        limit = 8
    limit = max(1, min(50, limit))
    records = load_compare_log()
    return jsonify({"code": 1, "items": list(reversed(records))[:limit], "total": len(records)})


# ===================== 动漫头像接口 =====================
@app.route('/api/anime/meta')
@login_required_api
def api_anime_meta():
    cfg = load_config()
    return jsonify({
        "code": 1,
        "ready": bool(str(cfg.get("tx_secret_id") or "").strip()),
        "styles": ANIME_STYLES,
    })


@app.route('/api/anime/convert', methods=['POST'])
@login_required_api
def api_anime_convert():
    secret_id, secret_key = _anime_api_conf()
    if not secret_id or not secret_key:
        return jsonify({"code": 0, "msg": "尚未配置腾讯云密钥，请先在 config.json 填入 tx_secret_id / tx_secret_key"})

    file = request.files.get("file")
    if not file:
        return jsonify({"code": 0, "msg": "未上传图片"})

    style = str(request.form.get("style_index") or "").strip()
    if not any(s["value"] == style for s in ANIME_STYLES):
        style = ANIME_STYLES[0]["value"]

    raw = np.frombuffer(file.read(), dtype=np.uint8)
    frame = cv2.imdecode(raw, cv2.IMREAD_COLOR)
    if frame is None:
        return jsonify({"code": 0, "msg": "图片解码失败"})

    # 限制上传尺寸，避免超过接口 2000*2000 分辨率上限
    h, w = frame.shape[:2]
    if max(h, w) > 2000:
        scale = 2000.0 / max(h, w)
        frame = cv2.resize(frame, (int(w * scale), int(h * scale)))

    ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not ok:
        return jsonify({"code": 0, "msg": "图片编码失败"})
    image_b64 = base64.b64encode(buf).decode("utf-8")

    # 同一批次目录：原图 + 动漫图放在一起
    batch = time.strftime("%Y%m%d_%H%M%S")
    batch_dir = os.path.join(ANIME_DIR, batch)
    os.makedirs(batch_dir, exist_ok=True)
    orig_name = "original.jpg"
    anime_name = "anime.jpg"
    orig_path = os.path.join(batch_dir, orig_name)
    anime_path = os.path.join(batch_dir, anime_name)
    cv_imwrite(orig_path, frame)

    try:
        anime_url = _tx_call_anime(secret_id, secret_key, image_b64, style)
        _download_to(anime_url, anime_path)
    except Exception as e:
        return jsonify({"code": 0, "msg": str(e)})

    # 记录留痕
    records = load_anime_log()
    records.append({
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "operator": current_operator(),
        "batch": batch,
        "style": style,
        "orig": orig_name,
        "anime": anime_name,
    })
    save_anime_log(records)

    return jsonify({
        "code": 1,
        "msg": "动漫头像已生成",
        "batch": batch,
        "orig_url": url_for('anime_image', batch=batch, filename=orig_name),
        "anime_url": url_for('anime_image', batch=batch, filename=anime_name),
    })


@app.route('/api/anime/history')
@login_required_api
def api_anime_history():
    records = load_anime_log()
    out = []
    for rec in reversed(records[:20]):
        batch = rec.get("batch", "")
        if not batch:
            continue
        out.append({
            "time": rec.get("time", ""),
            "operator": rec.get("operator", ""),
            "orig_url": url_for('anime_image', batch=batch, filename=rec.get("orig", "original.jpg")),
            "anime_url": url_for('anime_image', batch=batch, filename=rec.get("anime", "anime.jpg")),
        })
    return jsonify({"code": 1, "items": out, "total": len(records)})


# ===================== 人员库接口 =====================
def _safe_person_dir(name):
    """把姓名转成 face_database 下的子目录，并挡住路径穿越。"""
    name = (name or "").strip()
    if not name or name in (".", ".."):
        return None, "姓名不合法"
    if any(c in name for c in '\\/:*?"<>|'):
        return None, "姓名不能包含特殊字符"
    pdir = os.path.abspath(os.path.join(DB_PATH, name))
    if os.path.commonpath([pdir, os.path.abspath(DB_PATH)]) != os.path.abspath(DB_PATH):
        return None, "姓名不合法"
    return pdir, ""


@app.route('/api/people')
@login_required_api
def api_people():
    return jsonify({
        "code": 1,
        "items": people_list(),
        "max": SAVE_FACE_NUM,
        "stats": {"persons": len(get_user_counts()), "photos": int(sum(get_user_counts().values()))},
    })


@app.route('/api/people/delete', methods=['POST'])
@login_required_api
def api_people_delete():
    data = request.get_json(silent=True) or request.form
    name = (data.get("name") or "").strip()
    pdir, err = _safe_person_dir(name)
    if err:
        return jsonify({"code": 0, "msg": err})
    if not os.path.isdir(pdir):
        return jsonify({"code": 0, "msg": "人员 %s 不存在" % name})

    try:
        shutil.rmtree(pdir)
    except Exception as e:
        return jsonify({"code": 0, "msg": "删除失败：%s" % e})

    save_enroll_log([r for r in load_enroll_log() if r.get("name") != name])
    persons, photos = rebuild_feature_db(verbose=False)

    return jsonify({
        "code": 1,
        "msg": "已删除 %s，特征库重建完成（%d 人 / %d 张）" % (name, persons, photos),
    })


@app.route('/api/people/delete_photo', methods=['POST'])
@login_required_api
def api_people_delete_photo():
    data = request.get_json(silent=True) or request.form
    name = (data.get("name") or "").strip()
    filename = (data.get("file") or "").strip()
    pdir, err = _safe_person_dir(name)
    if err:
        return jsonify({"code": 0, "msg": err})
    if not os.path.isdir(pdir):
        return jsonify({"code": 0, "msg": "人员 %s 不存在" % name})
    if not filename or os.path.basename(filename) != filename:
        return jsonify({"code": 0, "msg": "文件名不合法"})

    target = os.path.join(pdir, filename)
    if not os.path.isfile(target):
        return jsonify({"code": 0, "msg": "样本不存在"})

    try:
        os.remove(target)
    except Exception as e:
        return jsonify({"code": 0, "msg": "删除失败：%s" % e})

    left = [
        f for f in os.listdir(pdir)
        if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))
    ]
    if not left:
        try:
            shutil.rmtree(pdir)
        except Exception:
            pass

    save_enroll_log([
        r for r in load_enroll_log()
        if not (r.get("name") == name and r.get("file") == filename)
    ])
    persons, photos = rebuild_feature_db(verbose=False)

    return jsonify({
        "code": 1,
        "msg": "已删除 1 张样本，还剩 %d 张（特征库 %d 人 / %d 张）" % (len(left), persons, photos),
    })


@app.route('/api/people/rename', methods=['POST'])
@login_required_api
def api_people_rename():
    data = request.get_json(silent=True) or request.form
    name = (data.get("name") or "").strip()
    new_name = (data.get("new_name") or "").strip()

    pdir, err = _safe_person_dir(name)
    if err:
        return jsonify({"code": 0, "msg": err})
    if not os.path.isdir(pdir):
        return jsonify({"code": 0, "msg": "人员 %s 不存在" % name})

    new_dir, err = _safe_person_dir(new_name)
    if err:
        return jsonify({"code": 0, "msg": err})
    if new_name == name:
        return jsonify({"code": 0, "msg": "新姓名和原姓名相同"})
    if os.path.exists(new_dir):
        return jsonify({"code": 0, "msg": "已存在同名人员 %s" % new_name})

    try:
        os.rename(pdir, new_dir)
    except Exception as e:
        return jsonify({"code": 0, "msg": "改名失败：%s" % e})

    records = load_enroll_log()
    for rec in records:
        if rec.get("name") == name:
            rec["name"] = new_name
    save_enroll_log(records)
    persons, photos = rebuild_feature_db(verbose=False)

    return jsonify({
        "code": 1,
        "msg": "已改名为 %s（特征库 %d 人 / %d 张）" % (new_name, persons, photos),
    })


# ===================== 参数接口 =====================
@app.route('/api/config')
@login_required_api
def api_config():
    return jsonify({
        "code": 1,
        "threshold": round(get_threshold(), 3),
        "min": THRESHOLD_MIN,
        "max": THRESHOLD_MAX,
    })


@app.route('/api/config', methods=['POST'])
@login_required_api
def api_config_set():
    data = request.get_json(silent=True) or request.form
    try:
        value = float(data.get("threshold"))
    except (TypeError, ValueError):
        return jsonify({"code": 0, "msg": "阈值格式不正确"})
    if not (THRESHOLD_MIN <= value <= THRESHOLD_MAX):
        return jsonify({
            "code": 0,
            "msg": "阈值应在 %.2f ~ %.2f 之间" % (THRESHOLD_MIN, THRESHOLD_MAX),
        })

    cfg = load_config()
    cfg["threshold"] = round(value, 3)
    save_config(cfg)

    return jsonify({
        "code": 1,
        "msg": "阈值已更新为 %.3f，实时识别立即生效" % cfg["threshold"],
        "threshold": cfg["threshold"],
    })


# ===================== 识别接口 =====================
@app.route('/api/beauty', methods=['GET', 'POST'])
@login_required_api
def api_beauty():
    """实时画面美白开关：0 = 关闭，1~100 = 强度。"""
    if request.method == 'GET':
        return jsonify({"code": 1, "beauty": int(get_beauty()), "max": BEAUTY_MAX})

    data = request.get_json(silent=True) or request.form
    try:
        value = int(round(float(data.get("beauty"))))
    except (TypeError, ValueError):
        return jsonify({"code": 0, "msg": "美白强度格式不正确"})
    if not (0 <= value <= BEAUTY_MAX):
        return jsonify({"code": 0, "msg": "美白强度应在 0 ~ %d 之间" % BEAUTY_MAX})

    cfg = load_config()
    cfg["beauty"] = value
    save_config(cfg)

    return jsonify({
        "code": 1,
        "msg": "实时美白已%s" % ("关闭" if value == 0 else "开启，强度 %d%%" % value),
        "beauty": value,
    })


@app.route('/api/face_quality', methods=['POST'])
@login_required_api
def api_face_quality():
    """采集前先测一下这张照片的质量，不合格就别浪费样本位。"""
    file = request.files.get("file")
    if not file:
        return jsonify({"code": 0, "msg": "没有上传图片"})

    arr = np.frombuffer(file.read(), dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        return jsonify({"code": 0, "msg": "图片解码失败"})

    faces = detect_faces(frame)
    if not faces:
        return jsonify({"code": 0, "msg": "未检测到人脸，换一张正脸照片"})

    face = max(faces, key=lambda f: float(f[2]) * float(f[3]))
    quality = face_quality(frame, face)
    quality["faces"] = len(faces)
    return jsonify({"code": 1, "quality": quality, "msg": "质量 %d 分 · %s" % (quality["score"], quality["level"])})


@app.route('/recognize_upload', methods=['POST'])
@login_required_api
def recognize_upload():
    features, names = load_feature_db()
    if len(features) == 0:
        return jsonify({"code": 0, "msg": "特征库为空，请先录入人脸"})

    file = request.files.get("file")
    if not file:
        return jsonify({"code": 0, "msg": "未上传文件"})

    arr = np.frombuffer(file.read(), dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        return jsonify({"code": 0, "msg": "图片解码失败"})

    out, results = detect_and_recognize(frame, features, names)
    ok, buf = cv2.imencode(".jpg", out)

    img_b64 = ""
    if ok:
        img_b64 = base64.b64encode(buf).decode("utf-8")

    append_recognize_log(
        [{"name": r["name"], "score": r["score"], "passed": r["name"] != "未知"} for r in results],
        "上传识别"
    )

    return jsonify({"code": 1, "faces": results, "image": img_b64})


@app.route('/api/compare', methods=['POST'])
@login_required_api
def api_compare():
    """逐张人脸与特征库比对，返回裁剪图、匹配样本、相似度与判定。"""
    features, names = load_feature_db()
    if len(features) == 0:
        return jsonify({"code": 0, "msg": "特征库为空，请先录入人脸"})

    file = request.files.get("file")
    if not file:
        return jsonify({"code": 0, "msg": "未上传文件"})

    arr = np.frombuffer(file.read(), dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        return jsonify({"code": 0, "msg": "图片解码失败"})

    out = frame.copy()
    faces = detect_faces(frame)
    results = []

    for face in faces[:6]:
        x, y, w, h = [int(v) for v in face[:4]]

        crop = frame[max(0, y):max(0, y + h), max(0, x):max(0, x + w)]
        target_b64 = ""
        if crop.size:
            ok, buf = cv2.imencode(".jpg", crop)
            if ok:
                target_b64 = base64.b64encode(buf).decode("utf-8")

        occluded, _ = assess_occlusion(frame, face)
        if occluded:
            color = (0, 165, 255)  # 橙色：遮挡提示
            cv2.rectangle(out, (x, y), (x + w, y + h), color, 3)
            font_size = max(22, int(h * 0.28))
            text_y = y - font_size - 12
            if text_y < 0:
                text_y = y + 6
            out = draw_label(out, "遮挡 · 请摘口罩", x, text_y, font_size, color)
            results.append({
                "name": "遮挡",
                "score": 0.0,
                "box": [x, y, w, h],
                "passed": False,
                "occluded": True,
                "target": target_b64,
                "db_url": "",
                "samples": 0,
            })
            continue

        feat = face_feature(frame, face)
        name, score = match_feature(feat, features, names)
        known = name != "未知"

        color = (0, 200, 0) if known else (0, 0, 230)
        cv2.rectangle(out, (x, y), (x + w, y + h), color, 3)

        font_size = max(22, int(h * 0.28))
        text_y = y - font_size - 12
        if text_y < 0:
            text_y = y + 6
        out = draw_label(out, "%s %.1f%%" % (name, score * 100),
                         x, text_y, font_size, color)

        db_url, samples = "", 0
        if known:
            pdir = os.path.join(DB_PATH, name)
            if os.path.isdir(pdir):
                photos = sorted([
                    f for f in os.listdir(pdir)
                    if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))
                ])
                if photos:
                    samples = len(photos)
                    db_url = url_for('db_image', name=name, filename=photos[0])

        results.append({
            "name": name,
            "score": round(score, 4),
            "box": [x, y, w, h],
            "passed": bool(known),
            "occluded": False,
            "target": target_b64,
            "db_url": db_url,
            "samples": samples,
        })

    annotated = ""
    ok, buf = cv2.imencode(".jpg", out)
    if ok:
        annotated = base64.b64encode(buf).decode("utf-8")

    append_recognize_log(
        [{"name": r["name"], "score": r["score"], "passed": r["passed"]} for r in results],
        "结果对比"
    )
    append_compare_log(results)

    return jsonify({
        "code": 1,
        "faces": results,
        "image": annotated,
        "threshold": get_threshold(),
    })


@app.route('/save_face_web', methods=['POST'])
@login_required_api
def save_face_web():
    username = request.form.get("username", "").strip()
    if not username:
        return jsonify({"code": 0, "msg": "请填写姓名"})
    if any(c in username for c in '\\/:*?"<>|'):
        return jsonify({"code": 0, "msg": "姓名不能包含特殊符号"})

    person_dir = os.path.join(DB_PATH, username)
    os.makedirs(person_dir, exist_ok=True)

    existing = [
        f for f in os.listdir(person_dir)
        if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))
    ]
    if len(existing) >= SAVE_FACE_NUM:
        return jsonify({
            "code": 0,
            "msg": "%s 已达到 %d 张上限" % (username, SAVE_FACE_NUM)
        })

    file = request.files.get("face_img")
    if not file:
        return jsonify({"code": 0, "msg": "没有人脸图片"})

    arr = np.frombuffer(file.read(), dtype=np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        return jsonify({"code": 0, "msg": "图片解码失败"})

    faces = detect_faces(frame)
    if not faces:
        return jsonify({"code": 0, "msg": "未检测到人脸，换清晰正脸或检查光线"})

    face = max(faces, key=lambda f: float(f[2]) * float(f[3]))
    feat = face_feature(frame, face)
    if feat is None:
        return jsonify({"code": 0, "msg": "特征提取失败，请换一张照片"})

    idx = len(existing) + 1
    save_path = os.path.join(person_dir, "%s_%d.jpg" % (username, idx))
    if not cv_imwrite(save_path, frame):
        return jsonify({"code": 0, "msg": "保存照片失败，检查文件夹权限"})

    features, names = load_feature_db()
    if features.size == 0:
        features = feat.reshape(1, -1)
        names = np.array([username])
    else:
        features = np.vstack([features.reshape(-1, 128), feat.reshape(1, -1)])
        names = np.append(names, username)

    save_feature_db(features, names)
    append_enroll_log(username, os.path.basename(save_path))

    quality = face_quality(frame, face)

    return jsonify({
        "code": 1,
        "msg": "保存成功，已采集 %d/%d 张 · 质量 %d 分" % (idx, SAVE_FACE_NUM, quality["score"]),
        "quality": quality,
        "count": idx,
        "max": SAVE_FACE_NUM,
    })


# ===================== 实时识别（MJPEG） =====================
_rt_lock = threading.Lock()
_rt_frame = None
_rt_results = []
_rt_running = False
_rt_last_log = 0.0
_rt_operator = "未登记"   # 启动实时识别时的登录管理员，线程里记日志时使用


def _realtime_worker():
    global _rt_frame, _rt_results, _rt_running, _rt_last_log

    features, names = load_feature_db()
    if len(features) == 0:
        print("实时识别无法启动：特征库为空")
        _rt_running = False
        return

    cap = cv2.VideoCapture(CAMERA_ID)
    if not cap.isOpened():
        print("实时识别无法启动：打不开摄像头")
        _rt_running = False
        return

    print("网页实时识别已启动：/video_feed")

    while _rt_running:
        ret, frame = cap.read()
        if not ret:
            break

        _beauty = get_beauty()
        if _beauty > 0:
            frame = beauty_frame(frame, _beauty)

        frame, results = detect_and_recognize(frame, features, names)

        # 每 2 秒最多记一次，同一个人 30 秒内只留一条，避免刷屏
        if results and time.time() - _rt_last_log >= 2:
            _rt_last_log = time.time()
            append_recognize_log(
                [{"name": r["name"], "score": r["score"], "passed": r["name"] != "未知"} for r in results],
                "实时识别",
                dedupe=30,
                operator=_rt_operator
            )

        with _rt_lock:
            _rt_frame = frame.copy()
            _rt_results = results

    cap.release()
    _rt_running = False
    print("网页实时识别已停止")


@app.route('/realtime_start', methods=['POST'])
@login_required_api
def realtime_start():
    global _rt_running, _rt_operator

    if _rt_running:
        return jsonify({"code": 1, "msg": "实时识别已经在运行"})

    features, names = load_feature_db()
    if len(features) == 0:
        return jsonify({"code": 0, "msg": "特征库为空，请先录入人脸"})

    _rt_operator = session.get("display") or session.get("username") or "未登记"
    _rt_running = True
    threading.Thread(target=_realtime_worker, daemon=True).start()
    return jsonify({"code": 1, "msg": "实时识别已启动"})


@app.route('/realtime_stop', methods=['POST'])
@login_required_api
def realtime_stop():
    global _rt_running
    _rt_running = False
    return jsonify({"code": 1, "msg": "正在停止实时识别"})


@app.route('/video_feed')
@login_required_page
def video_feed():
    def generate():
        while True:
            with _rt_lock:
                frame = None if _rt_frame is None else _rt_frame.copy()

            if frame is not None:
                ok, buf = cv2.imencode(".jpg", frame)
                if ok:
                    yield (
                        b"--frame\r\n"
                        b"Content-Type: image/jpeg\r\n\r\n"
                        + buf.tobytes()
                        + b"\r\n"
                    )

            time.sleep(0.03)

    return Response(
        generate(),
        mimetype="multipart/x-mixed-replace; boundary=frame"
    )


@app.route('/realtime_status')
@login_required_api
def realtime_status():
    with _rt_lock:
        return jsonify({"running": _rt_running, "faces": _rt_results})



# ===================== 控制台模式 =====================
def console_add_face():
    name = input("请输入姓名：").strip()
    if not name:
        print("姓名不能为空")
        return
    if any(c in name for c in '\\/:*?"<>|'):
        print("姓名含非法字符")
        return

    person_dir = os.path.join(DB_PATH, name)
    os.makedirs(person_dir, exist_ok=True)

    existing = [
        f for f in os.listdir(person_dir)
        if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))
    ]
    if len(existing) >= SAVE_FACE_NUM:
        print("%s 已满 %d 张" % (name, SAVE_FACE_NUM))
        return

    cap = cv2.VideoCapture(CAMERA_ID)
    if not cap.isOpened():
        print("无法打开摄像头")
        return

    print("按 s 保存，按 q 退出")
    saved = len(existing)

    while saved < SAVE_FACE_NUM:
        ret, frame = cap.read()
        if not ret:
            break

        show = frame.copy()
        for face in detect_faces(frame):
            x, y, w, h = [int(v) for v in face[:4]]
            cv2.rectangle(show, (x, y), (x + w, y + h), (0, 255, 0), 3)

        cv2.putText(
            show, "%d/%d  s=save  q=quit" % (saved, SAVE_FACE_NUM),
            (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 0), 2
        )
        cv2.imshow(WIN_ENROLL, show)

        key = cv2.waitKey(1) & 0xFF
        if not window_alive(WIN_ENROLL):
            break
        if key == ord('s'):
            faces = detect_faces(frame)
            if not faces:
                print("没有检测到人脸")
                continue

            face = max(faces, key=lambda f: float(f[2]) * float(f[3]))
            feat = face_feature(frame, face)
            if feat is None:
                print("特征提取失败")
                continue

            path = os.path.join(person_dir, "%s_%d.jpg" % (name, saved + 1))
            if not cv_imwrite(path, frame):
                print("保存失败")
                continue

            features, names = load_feature_db()
            if features.size == 0:
                features = feat.reshape(1, -1)
                names = np.array([name])
            else:
                features = np.vstack([features.reshape(-1, 128), feat.reshape(1, -1)])
                names = np.append(names, name)
            save_feature_db(features, names)

            saved += 1
            print("已保存 %d/%d" % (saved, SAVE_FACE_NUM))

        if key == ord('q'):
            break

    cap.release()
    cv2.destroyAllWindows()


def console_realtime():
    features, names = load_feature_db()
    if len(features) == 0:
        print("特征库为空")
        return

    cap = cv2.VideoCapture(CAMERA_ID)
    print("实时识别中，按 q 退出")

    while True:
        ret, frame = cap.read()
        if not ret:
            break
        out, _ = detect_and_recognize(frame, features, names)
        cv2.imshow(WIN_REALTIME, out)
        if cv2.waitKey(1) & 0xFF == ord('q'):
            break
        if not window_alive(WIN_REALTIME):
            break

    cap.release()
    cv2.destroyAllWindows()


def console_image():
    path = input("输入图片完整路径：").strip().strip('"')
    frame = cv_imread(path)
    if frame is None:
        print("图片读取失败")
        return

    features, names = load_feature_db()
    out, results = detect_and_recognize(frame, features, names)
    print(results)
    cv2.imshow(WIN_IMAGE, out)
    cv2.waitKey(0)
    cv2.destroyAllWindows()


def console_video():
    path = input("输入视频完整路径（回车用摄像头）：").strip().strip('"')
    cap = cv2.VideoCapture(path if path else CAMERA_ID)

    features, names = load_feature_db()

    while True:
        ret, frame = cap.read()
        if not ret:
            break
        out, _ = detect_and_recognize(frame, features, names)
        cv2.imshow(WIN_VIDEO, out)
        if cv2.waitKey(1) & 0xFF == ord('q'):
            break
        if not window_alive(WIN_VIDEO):
            break

    cap.release()
    cv2.destroyAllWindows()


def run_console():
    while True:
        print("\n===== 控制台 =====")
        print("1：录入人脸")
        print("2：摄像头实时人脸识别")
        print("3：图片文件人脸识别")
        print("4：视频文件人脸识别")
        print("5：重建特征库")
        print("0：退出")
        choice = ""
        try:
            choice = input("选择：").strip()
        except EOFError:
            break

        if choice == "1":
            console_add_face()
        elif choice == "2":
            console_realtime()
        elif choice == "3":
            console_image()
        elif choice == "4":
            console_video()
        elif choice == "5":
            rebuild_feature_db()
        elif choice == "0":
            break
        else:
            print("无效选择")


def _pkg_version(name):
    try:
        from importlib.metadata import version
        return version(name)
    except Exception:
        pass
    try:
        # Python 3.7 没有 importlib.metadata，退回 pkg_resources（顺手压掉弃用警告）
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            import pkg_resources
            return pkg_resources.get_distribution(name).version
    except Exception:
        return "未知"


def print_environment():
    """启动时打印解释器与关键库版本，方便排查「PyCharm 用了另一套环境」。"""
    import platform
    wx = _pkg_version("werkzeug")
    print("运行环境：Python %s · Flask %s · Werkzeug %s · OpenCV %s"
          % (platform.python_version(), _pkg_version("flask"), wx, cv2.__version__))
    try:
        major, minor = [int(x) for x in wx.split(".")[:2]]
        if (major, minor) < (2, 3):
            print("[警告] Werkzeug 版本过低，无法校验 scrypt 密码，登录会失败。")
            print("       请改用项目自带的 venv 运行：venv\\Scripts\\python.exe app.py web")
    except Exception:
        pass


def run_web():
    print_environment()
    print("网页地址：http://%s:%d" % (WEB_HOST, WEB_PORT))
    app.run(host=WEB_HOST, port=WEB_PORT, debug=False)


if __name__ == "__main__":
    import sys

    ensure_feature_db()

    if len(sys.argv) > 1:
        mode = sys.argv[1].strip().lower()
        if mode in ("web", "1"):
            run_web()
        elif mode in ("console", "cli", "2"):
            run_console()
        else:
            print("参数只能是 web 或 console")
    else:
        print("1：网页版")
        print("2：控制台版")
        try:
            m = input("选择（默认 1）：").strip() or "1"
        except EOFError:
            # PyCharm 里直接点 Run 时没有标准输入，默认进网页版，别直接崩
            m = "1"
            print("（未读到输入，默认进入网页版）")
        if m == "1":
            run_web()
        else:
            run_console()