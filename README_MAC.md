# Mac 使用说明

此版本由原 Windows 项目适配，保留同一套发布界面及业务逻辑。

## 使用

1. 安装适合电脑架构的 Node.js 24 LTS，以及 Google Chrome 或 Microsoft Edge。当前这台 Mac 已具备 Node.js 和 Chrome，依赖已安装。
2. 双击本目录的 `启动工具.command`，等待构建完成并打开 http://127.0.0.1:8787 。
3. 把视频和封面放到 `data/inbox`，点击页面“扫描”。
4. 初次打开平台发布页时登录账号。检查自动填写结果后，手动点击平台最终发布按钮。
5. 使用结束后双击 `停止工具.command`。关闭网页或终端窗口不会停止后台服务。

如果 Finder 未能执行，进入项目目录，在终端运行 `bash start.command`；停止用 `bash stop.command`。

首次运行的源码副本会自动执行 `npm ci` 安装依赖，每次启动会重新构建网页；需要可用网络才能首次安装。配置写在 `.env`，日志为 `server.out.log` 和 `server.err.log`。端口冲突时可修改 `.env` 中的 `SERVER_PORT`。

## 兼容范围

- macOS 的 `/Applications` 和 `~/Applications` 中的 Chrome、Edge 均可检测和启动。
- 编辑器全选和粘贴在 Mac 使用 Command，在 Windows 使用 Control。
- 小红书使用单独的浏览器实例及账号资料目录，并在 Finder 打开素材目录。
- 停止入口只结束当前目录由 Mac 启动器记录且核实命令的服务进程。
- Windows `.bat` 入口继续保留。两种系统共用源码，但 `node_modules` 应在各自系统重新安装，登录资料应分别登录。
- Mac mini 休眠后服务及上传可能暂停，请在上传期间保持系统唤醒。

## 命令行

```bash
npm ci
npm run build
npm test
bash start.command
bash stop.command
```

本版本是本地网页工具，提供可双击的 `.command` 入口，不包含签名或公证的 `.app` / `.dmg` 安装包。

## 来源

上游：https://github.com/aiden609906-sketch/Video-Auto-Publisher

下载基线：main / `6b717966aa0488febae8b8dc1559dd70a5d6f8e3`（2026-11-16 下载的源码快照）。原始下载 ZIP 保留在上一级目录。
