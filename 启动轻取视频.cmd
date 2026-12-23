@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 22 或更新版本。
  echo 下载地址 https://nodejs.org/zh-cn/download
  echo 安装完成后，重新双击本文件。
  pause
  exit /b 1
)

node -e "if (Number(process.versions.node.split('.')[0]) < 22) process.exit(1)"
if errorlevel 1 (
  echo 当前 Node.js 版本过低，请安装 Node.js 22 或更新版本。
  pause
  exit /b 1
)

echo 轻取视频正在启动。
echo 请在浏览器打开 http://localhost:3081/
echo 使用期间请保持此窗口开启，按 Ctrl+C 可停止服务。
echo.
node server.mjs
if errorlevel 1 (
  echo.
  echo 服务启动失败，请查看上面的错误信息。
  echo 如果显示 EADDRINUSE，可能已启动过服务，请先打开网页检查。
  pause
)
