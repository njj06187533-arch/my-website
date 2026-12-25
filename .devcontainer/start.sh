#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if node --input-type=module -e 'try { const response = await fetch("http://127.0.0.1:3081/api/health"); if (!response.ok) process.exit(1); } catch { process.exit(1); }'; then
  echo '轻取视频服务已在运行。'
  exit 0
fi

nohup node server.mjs > /tmp/qingqu-video.log 2>&1 < /dev/null &
echo '轻取视频已在后台启动。请在 Ports 面板查看 3081 端口。'
echo '运行日志位于 /tmp/qingqu-video.log。'
