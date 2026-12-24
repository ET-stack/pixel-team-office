@echo off
chcp 65001 >nul
cd /d %~dp0
if not exist "src\web\dist\index.html" (
  echo 前端尚未构建，正在安装依赖并构建...
  call pnpm --dir src\web install
  call pnpm --dir src\web build
)
start "pixel-team-office-backend" cmd /k "node src\backend\src\server.js"
timeout /t 2 >nul
start http://localhost:7900
