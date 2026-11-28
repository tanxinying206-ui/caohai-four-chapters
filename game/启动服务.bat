@echo off
chcp 65001 >nul
cd /d %~dp0
echo 启动草海四章 · 房间服务（关闭本窗口即停止）
echo.
node server\server.js
echo.
echo 服务已退出。按任意键关闭。
pause >nul
