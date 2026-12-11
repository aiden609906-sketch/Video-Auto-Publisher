import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const run = promisify(execFile);
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Mac launcher serializes concurrent starts and stops only its recorded service', {skip:process.platform !== 'darwin',timeout:20000}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), '发布工具 launcher '));
  let serverPid;
  let unrelated;
  const launch = action => run(process.execPath, ['scripts/macos-launcher.mjs', action], {cwd:root,env:{...process.env,PUBLISHER_NO_OPEN:'1'},timeout:10000});
  const portProbe = net.createServer();
  await new Promise(resolve => portProbe.listen(0,'127.0.0.1',resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  try {
    await mkdir(path.join(root,'scripts'),{recursive:true});
    await mkdir(path.join(root,'src/server'),{recursive:true});
    await symlink(path.join(project,'node_modules'),path.join(root,'node_modules'),'dir');
    await copyFile(path.join(project,'scripts/macos-launcher.mjs'),path.join(root,'scripts/macos-launcher.mjs'));
    await writeFile(path.join(root,'.env.example'),`SERVER_PORT="${port}" # quoted dotenv port\n`);
    await writeFile(path.join(root,'package.json'),JSON.stringify({type:'module',scripts:{build:'node -e "setTimeout(()=>{},500)"'}}));
    await writeFile(path.join(root,'src/server/index.ts'),`import http from 'node:http';http.createServer((q,s)=>{s.setHeader('content-type','application/json');s.end('{"ok":true}');}).listen(${port},'127.0.0.1');`);
    const results = await Promise.allSettled([launch('start'),launch('start')]);
    serverPid = JSON.parse(await readFile(path.join(root,'data/mac-server.json'),'utf8')).pid;
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1,'a simultaneous second start must be rejected');
    assert.ok(results.find(r=>r.status==='rejected').reason.stderr.includes('正在启动或停止'));
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status,200);
    assert.match((await launch('start')).stdout,/已经运行/);
    assert.equal(JSON.parse(await readFile(path.join(root,'data/mac-server.json'),'utf8')).pid,serverPid);
    await launch('stop');
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`));
    serverPid = undefined;
    unrelated = spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
    await writeFile(path.join(root,'data/mac-server.json'),JSON.stringify({pid:unrelated.pid}));
    await launch('stop');
    process.kill(unrelated.pid,0);
  } finally {
    if(serverPid) try {process.kill(serverPid);} catch {}
    unrelated?.kill();
    await rm(root,{recursive:true,force:true});
  }
});
