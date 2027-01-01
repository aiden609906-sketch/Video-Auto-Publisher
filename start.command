#!/bin/bash
set -e
cd -- "$(dirname -- "$0")"
export PATH="$PWD/runtime/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo '未检测到 Node.js，请安装 Node.js 24 LTS：https://nodejs.org/'
  read -r -p '按回车关闭窗口……'
  exit 1
fi
if ! node scripts/macos-launcher.mjs start; then
  read -r -p '按回车关闭窗口……'
  exit 1
fi
