import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile, open, unlink } from 'node:fs/promises';
import { existsSync, mkdirSync, openSync, writeFileSync, closeSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const stateDir = path.join(root, 'data');
const pidFile = path.join(stateDir, 'mac-server.json');
const entry = path.join(root, 'src/server/index.ts');
const action = process.argv[2] || 'start';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function health(url) {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
    return response.ok && (await response.json()).ok === true;
  } catch { return false; }
}

function ownsProcess(pid) {
  if (!Number.isInteger(pid) || pid < 2) return false;
  const command = spawnSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='],
    { encoding: 'utf8', env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
  if (command.status === 0) return command.stdout.trimEnd().endsWith(' --import tsx ' + entry);
  // When ps is unavailable require all three paths set by this launcher.
  const files = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'cwd,1,2', '-Fpcfn'],
    { encoding: 'utf8', timeout: 2000 });
  if (files.status !== 0) return false;
  const lines = files.stdout.split('\n');
  return lines.includes('cnode') && lines.includes('n' + root) &&
    ['server.out.log', 'server.err.log'].every(name => lines.includes('n' + path.join(root, name)));
}

async function readState() {
  try { return JSON.parse(await readFile(pidFile, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('无法读取服务进程记录，未操作任何进程。');
  }
}

function portFree(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function terminate(pid, signal, timeout) {
  // Recheck the exact launcher identity immediately before each signal.
  if (!ownsProcess(pid)) return;
  try { process.kill(pid, signal); }
  catch (error) {
    if (error.code === 'ESRCH') return;
    if (error.code === 'EPERM') throw new Error(`没有权限停止进程 ${pid}，已保留进程记录。请在访达中双击停止工具.command。`);
    throw error;
  }
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await pause(100);
    if (!ownsProcess(pid)) return;
  }
}

async function configuredPort() {
  const { parse } = await import('dotenv');
  const env = existsSync('.env') ? parse(await readFile('.env')) : {};
  const port = Number(process.env.SERVER_PORT || env.SERVER_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SERVER_PORT 必须为 1–65535。');
  return port;
}

async function stop() {
  const state = await readState();
  const match = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(state?.url ?? '');
  const port = match ? Number(match[1]) : await configuredPort();
  const pid = state?.pid;
  const owned = ownsProcess(pid);
  if (owned) {
    await terminate(pid, 'SIGTERM', 5000);
    if (ownsProcess(pid)) {
      console.log('服务未在 5 秒内退出，正在强制停止本项目服务……');
      await terminate(pid, 'SIGKILL', 2500);
    }
    if (ownsProcess(pid)) throw new Error(`进程 ${pid} 仍在运行，已保留进程记录。`);
  }
  if (!await portFree(port)) {
    throw new Error(`端口 ${port} 仍被占用，无法确认工具已停止。已保留进程记录，未终止其他程序。`);
  }
  if (state) await unlink(pidFile);
  console.log(owned ? `工具已停止，端口 ${port} 已释放。` : `未发现本项目服务，端口 ${port} 空闲。`);
}

function runNpm(args) {
  const result = spawnSync('npm', args, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`npm ${args.join(' ')} 失败，请检查上方错误和网络连接。`);
}

async function start() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major >= 24)) {
    throw new Error('请安装 Node.js 24 LTS（或 20.19+ / 22.12+），当前版本为 ' + process.version);
  }
  if (!existsSync('.env')) await copyFile('.env.example', '.env');
  // Parse .env without sourcing shell code. dotenv is loaded after dependency setup below.
  if (!existsSync('node_modules/tsx/package.json') || !existsSync('node_modules/dotenv/package.json')) {
    console.log('首次启动，正在安装依赖……');
    runNpm(['ci', '--no-audit', '--no-fund']);
  }
  const port = await configuredPort();
  const url = `http://127.0.0.1:${port}`;
  const state = await readState();
  if (state && ownsProcess(state.pid) && state.url === url && await health(url)) {
    console.log(`工具已经运行：${url}`);
    openPage(url);
    return;
  }
  if (state && ownsProcess(state.pid)) throw new Error('本目录已有服务运行，请先双击停止工具.command。');
  if (!await portFree(port)) throw new Error(`端口 ${port} 已被占用，请修改 .env 中的 SERVER_PORT。`);
  console.log('正在构建网页……');
  runNpm(['run', 'build']);
  await mkdir(stateDir, { recursive: true });
  const stdout = await open(path.join(root, 'server.out.log'), 'a');
  const stderr = await open(path.join(root, 'server.err.log'), 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', entry], {
    cwd: root, detached: true, stdio: ['ignore', stdout.fd, stderr.fd],
    env: { ...process.env, NODE_ENV: 'production' }
  });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  await stdout.close();
  await stderr.close();
  child.unref();
  await writeFile(pidFile, JSON.stringify({ pid: child.pid, url }, null, 2), { mode: 0o600 });
  for (let i = 0; i < 30; i++) {
    if (ownsProcess(child.pid) && await health(url)) {
      console.log(`工具已启动：${url}`);
      openPage(url);
      return;
    }
    if (!ownsProcess(child.pid)) break;
    await pause(500);
  }
  await stop();
  throw new Error('服务启动失败，请查看 server.err.log。');
}

function openPage(url) {
  if (process.env.PUBLISHER_NO_OPEN === '1') return;
  const result = spawnSync('/usr/bin/open', [url], { stdio: 'inherit' });
  if (result.status !== 0) console.log(`请手动打开 ${url}`);
}

// A file created with wx serializes all launchers for this project directory.
function acquireLock() {
  mkdirSync(stateDir, { recursive: true });
  const lockFile = path.join(stateDir, 'mac-launcher.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, 'wx', 0o600);
      try { writeFileSync(fd, String(process.pid)); } finally { closeSync(fd); }
      return () => { try { unlinkSync(lockFile); } catch {} };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(readFileSync(lockFile, 'utf8'));
      if (!Number.isInteger(pid) || pid < 2) throw new Error('工具正在启动或停止，请稍后重试。');
      try { process.kill(pid, 0); }
      catch (probeError) {
        if (probeError.code === 'ESRCH') {
          try { unlinkSync(lockFile); } catch {}
          continue;
        }
      }
      throw new Error('工具正在启动或停止，请稍后重试。');
    }
  }
  throw new Error('无法取得启动锁，请重试。');
}

let releaseLock;
try {
  releaseLock = acquireLock();
  if (action === 'start') await start();
  else if (action === 'stop') await stop();
  else throw new Error('用法：node scripts/macos-launcher.mjs start|stop');
} catch (error) {
  console.error('[错误]', error.message);
  process.exitCode = 1;
} finally { releaseLock?.(); }
