@echo off
title FaceID 人脸识别平台
cd /d "%~dp0"

if exist "venv\Scripts\python.exe" (
    set "PY=venv\Scripts\python.exe"
) else (
    set "PY=python"
)

echo ============================================
echo   FaceID 人脸识别平台
echo   启动后浏览器访问 http://127.0.0.1:5000
echo   关闭本窗口即停止服务
echo ============================================
echo.

start "" cmd /c "timeout /t 4 /nobreak >nul && start http://127.0.0.1:5000"

"%PY%" app.py web

echo.
echo 服务已停止。按任意键关闭窗口。
pause >nul