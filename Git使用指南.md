# Git 与 GitHub 使用指南

> 本文件记录本机 Git 环境、日常上传流程，以及 2026-12-28 首次把本项目推上 GitHub 时踩过的坑。
> 换电脑、隔几个月忘了流程，翻这一份就够。

---

## 一、本机当前环境（已配置好，直接用）

| 项目 | 值 |
| --- | --- |
| Git 版本 | 2.56.1.windows.2 |
| Git 安装目录 | `C:\Program Files\Git` |
| 命令入口 | `C:\Program Files\Git\cmd\git.exe` |
| 用户名 | 刘智如 |
| 邮箱 | 1593357625@qq.com |
| GitHub 账号 | [lzr2004](https://github.com/lzr2004) |
| 本项目远端 | `git@github.com:lzr2004/face_web.git` |
| 远端协议 | SSH（走 443 端口） |
| SSH 私钥 | `C:\Users\Administrator\.ssh\id_ed25519_github` |

全局配置文件：`C:\Users\Administrator\.gitconfig`

```ini
[user]
    name = 刘智如
    email = 1593357625@qq.com
[init]
    defaultbranch = main
[core]
    quotepath = false
    sshCommand = "C:/Program Files/Git/usr/bin/ssh.exe"
```

`core.quotepath = false` 让中文文件名在 `git status` 里正常显示，而不是 `\346\265\213` 这种八进制。

### SSH 走 443 端口的配置

文件：`C:\Users\Administrator\.ssh\config`

```
Host github.com
  HostName ssh.github.com
  Port 443
  User git
  IdentityFile ~/.ssh/id_ed25519_github
  StrictHostKeyChecking no
```

这样写 `git@github.com:...` 的地址时，实际连的是 `ssh.github.com` 的 **443 端口**。国内直连 GitHub 的 22 端口和 443 HTTPS 都容易被重置，走这条通道稳定得多。

---

## 二、日常上传三步

改完代码后：

```bash
cd C:\face_web
git add -A
git commit -m "一句话说明改了什么"
git push
```

带 SSH 密钥，全程免密码、不弹授权窗口。

### 常用查看命令

```bash
git status              # 看哪些文件改了、哪些没提交
git log --oneline -10   # 最近 10 次提交
git diff                # 看这次具体改了哪几行
git diff --stat         # 只看改了哪些文件、加删多少行
```

### 想撤销

```bash
git checkout -- 文件名        # 丢弃某个文件还没提交的改动
git reset --soft HEAD~1      # 撤销上一次提交，但改动还留在文件里
git reset --hard HEAD~1      # 撤销上一次提交，改动也一起丢掉（慎用）
git checkout 提交号 -- 文件名  # 把某个文件还原到某次提交的样子
```

---

## 三、新建一个项目推上 GitHub 的标准流程

### 1. 先在 GitHub 网页建空仓库

打开 <https://github.com/new>：

- Repository name 填英文名，如 `my-project`
- 可见性选 Public
- **不要**勾选 Add README / .gitignore / license，保持完全空仓

### 2. 本地初始化并推送

```bash
cd 你的项目目录
git init -b main
git add -A
git commit -m "first commit"
git remote add origin git@github.com:lzr2004/仓库名.git
git push -u origin main
```

`-u` 的作用是把本地 main 和远端 main 关联起来，以后直接 `git push` 就行，不用再写 `origin main`。

### 3. 换电脑时把项目拉下来

```bash
git clone git@github.com:lzr2004/face_web.git
```

新电脑上需要先做两件准备：

1. 装 Git（见第五节）
2. 把私钥 `id_ed25519_github` 拷到新电脑的 `C:\Users\你的用户名\.ssh\` 下，并写同样的 `config`

或者在新电脑上重新生成一对密钥，把新的公钥加到 GitHub（见第五节第 4 步）。

---

## 四、哪些文件绝对不能提交

这个项目已经用 `.gitignore` 挡掉了下面这些，新项目同样要挡：

| 类型 | 例子 | 为什么 |
| --- | --- | --- |
| 虚拟环境 | `venv/` | 240 MB，而且和具体电脑绑定 |
| 人脸样本 | `face_database/` | 真实人脸，涉及隐私 |
| 账号密码 | `admins.json` | 里面有密码哈希 |
| 运行数据 | `*_log.json`、`config.json`、`face_features.npz` | 本机运行时产物，可重新生成 |
| IDE 配置 | `.idea/`、.vscode/ | 每个人的编辑器设置不同 |
| 旧备份 | `_backup_*/` | 冗余 |
| 第三方人物照片 | `明星样本对照_*.png` | 肖像权风险 |
| 缓存 | `__pycache__/`、`*.pyc` | 编译产物 |

参考写法（本项目 `.gitignore`）：

```gitignore
venv/
.venv/
__pycache__/
*.py[cod]
.idea/
.vscode/
face_database/
face_features.npz
admins.json
config.json
*_log.json
_backup_*/
明星样本对照_*.png
人员库_50张验收.png
Thumbs.db
.DS_Store
```

### 判断标准

- **能被重新生成的东西**不要提交（依赖、缓存、特征库）
- **别人不该看到的东西**不要提交（真人照片、密码、密钥、日志）
- **单文件超过 50 MB** 要谨慎，GitHub 会在 50 MB 时警告，超过 **100 MB 直接拒绝**；仓库长期建议控制在 1 GB 以内

本项目 `models/sface.onnx` 是 36.9 MB，属于刚好能接受的范围，所以保留了，克隆下来就能直接跑。

### 万一手滑提交了敏感文件

```bash
git rm --cached 文件名
echo "文件名" >> .gitignore
git commit -m "移除误提交的文件"
git push
```

注意：这只能让它在**之后的提交**里消失，历史提交里还在。真要彻底抹掉得用 `git filter-repo`，或者干脆删仓库重建。

---

## 五、踩坑记录（2026-12-28 首次上传）

这些都是当天实际遇到的，不是假设。

### 坑 1：winget 装 Git 下载失败

现象：

```
正在下载 https://github.com/git-for-windows/git/releases/download/...
执行此命令时发生意外错误： InternetOpenUrl() failed.
0x80072efd : 无法与服务器建立连接
```

原因：`github.com/…/releases/download/` 这个下载 CDN 在国内直连经常连不上。

解决：换国内镜像下载同一个安装包，校验字节数一致后再安装。

```powershell
# 镜像（与官方包同样大小）
https://registry.npmmirror.com/-/binary/git-for-windows/v2.56.1.windows.2/Git-2.56.1.2-64-bit.exe
https://mirrors.tuna.tsinghua.edu.cn/github-release/git-for-windows/git/LatestRelease/Git-2.56.1.2-64-bit.exe

# 静默安装
Start-Process -FilePath "安装包路径" -ArgumentList '/VERYSILENT','/NORESTART','/NOCANCEL','/SP-','/SUPPRESSMSGBOXES' -Wait
```

装完 `git --version` 能出版本号即成功。**已经开着的终端要关掉重开**，PATH 才会刷新。

### 坑 2：GitHub 注册页「Create account」按钮点不动

现象：按钮是灰的，怎么点都没反应。

原因：按钮上带着 `disabled`，只有人机验证组件（octocaptcha + datadome）跑通、回传令牌后才会解禁。页面里会留一个隐藏标记 `error_loading_captcha = 1`，表示验证组件加载失败。控制台能看到：

```
Failed to load resource: 403
net::ERR_CONNECTION_RESET
net::ERR_CONNECTION_TIMED_OUT
```

解决（按有效程度排序）：

1. **换到本机 Chrome**，用真实鼠标点击 + Tab 键操作触发风控判定，按钮通常会解禁（当天就是这样过的）
2. 换网络：手机开热点给电脑连，移动网络 IP 评分通常更好
3. 开代理，并确认是全局模式 / TUN 模式

豆包内置浏览器访问 GitHub 容易出现页面空白、连接重置，注册这类需要加载第三方验证脚本的页面，优先用自己的 Chrome。

### 坑 3：`git push` 报 Failed to connect 但浏览器能打开 GitHub

现象：

```
fatal: unable to access 'https://github.com/lzr2004/face_web.git/':
Failed to connect to github.com:443 after 21087 ms: Could not connect to server
```

同时刻浏览器能正常打开 github.com，`Test-NetConnection github.com -Port 443` 也显示可连接。

原因：GitHub 的 HTTPS（TLS + SNI）在国内线路上是**时通时不通**，被间歇性重置。git 走 HTTPS 需要一次完整的连接，撞上重置就失败。

解决：改用 SSH，并且让 SSH 走 443 端口。

```powershell
# 1. 生成密钥（-N 为空字符串表示不设口令）
ssh-keygen -t ed25519 -f "$env:USERPROFILE\.ssh\id_ed25519_github" -N "" -C "1593357625@qq.com"

# 2. 写 ~/.ssh/config，把 github.com 指向 ssh.github.com:443（内容见第一节）

# 3. 把公钥内容（id_ed25519_github.pub）加到
#    https://github.com/settings/ssh/new
#    Title 随便填，Key 粘贴公钥全文

# 4. 验证
ssh -T git@github.com
# 成功会显示：Hi lzr2004! You've successfully authenticated...

# 5. 远端改成 SSH 地址
git remote set-url origin git@github.com:lzr2004/face_web.git
git push -u origin main
```

### 坑 4：SSH 一定要确认口令为空

如果 `ssh-keygen` 时口令参数传错（比如传了字面量 `""` 两个引号），密钥就带了口令，免密登录会失效。检查方法：

```bash
ssh -o BatchMode=yes -T git@github.com
```

不加 `-o BatchMode=yes` 也能判断——如果它提示 `Enter passphrase`，说明密钥带了口令，重新生成一次即可。

### 坑 5：`git push` 卡住不返回

当天用 HTTPS 推送时，命令长时间无输出。可能是连接在半开状态挂着。处理：

```powershell
Get-Process -Name git,git-credential-manager,git-remote-https -ErrorAction SilentlyContinue | Stop-Process -Force
```

换成 SSH 后没再出现。

### 坑 6：中文用户名显示成乱码

设置：

```bash
git config --global core.quotepath false
```

之后 `git status` 里中文文件名直接显示中文。

---

## 六、排错速查

| 症状 | 先查什么 | 处理 |
| --- | --- | --- |
| `git: 无法将"git"项识别为...` | PATH 没生效 | 关掉终端重开；`where.exe git` 看能否找到 |
| `Permission denied (publickey)` | 公钥没加到 GitHub，或密钥路径不对 | 把 `id_ed25519_github.pub` 加到 GitHub；核对 config 里 IdentityFile |
| `Enter passphrase for key` | 密钥带了口令 | 重新 `ssh-keygen -N ""` 生成 |
| `Failed to connect to github.com:443` | HTTPS 被重置 | 换 SSH over 443 |
| `remote: Support for password authentication was removed` | 用了账号密码 | 改 SSH；或用 Personal Access Token |
| `src refspec main does not match any` | 本地还没有提交 | 先 `git add -A && git commit -m "..."` |
| `Updates were rejected because the remote contains work` | 远端有你本地没有的提交 | `git pull --rebase origin main` 后再 push |
| `file is 105.00 MB; this exceeds GitHub's file size limit of 100.00 MB` | 提交了大文件 | `git rm --cached` 后加进 `.gitignore`，再提交 |
| 提交作者显示不对/不计入贡献图 | 邮箱和 GitHub 账号不一致 | 到 GitHub → Settings → Emails 把该邮箱加进去 |

---

## 七、值得知道的几条

- **提交信息写清楚**：`fix: 摄像头释放后画面卡住` 比 `update` 有用得多，将来自己看历史也省事
- **一个功能一次提交**：改主题、修 bug、加页面分开提交，出问题好回滚
- **push 之前先 `git status`**：确认没有把不该提交的文件带上去
- **远程仓库是备份不是唯一**：本地也要留一份，别把 `git reset --hard` 当日常操作
- 想给别人看效果，纯前端项目可以开 **GitHub Pages**（Settings → Pages），自动生成公网网址，不用买服务器

---

*最后更新：2026-12-28*
