#!/bin/bash
set -e
cd -- "$(dirname -- "$0")"
export PATH="$PWD/runtime/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo '未检测到 Node.js，请恢复 Node.js 运行环境后重试。'
  read -r -p '按回车关闭窗口……'
  exit 1
fi
if ! node scripts/macos-launcher.mjs stop; then
  read -r -p '按回车关闭窗口……'
  exit 1
fi
