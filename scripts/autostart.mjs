import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_SCRIPT = path.join(ROOT_DIR, 'server.js');
const SCRIPT_PATH = fileURLToPath(import.meta.url);

const BASE_PORT = Number.parseInt(process.env.PORT || '3210', 10) || 3210;
const PORT_SPAN = 30;
const DATA_DIR = process.env.PHOTOFLOW_DATA_DIR
  ? path.resolve(process.env.PHOTOFLOW_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const SERVER_LOG = path.join(LOG_DIR, 'server.log');
const LAUNCHER_LOG = path.join(LOG_DIR, 'launcher.log');
const PID_FILE = path.join(DATA_DIR, 'server.pid');

const IS_WIN = process.platform === 'win32';
const LEGACY_DIR = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'PhotoFlow')
  : path.join(os.homedir(), 'AppData', 'Local', 'PhotoFlow');
const LEGACY_VBS = path.join(LEGACY_DIR, 'autostart.vbs');

function resolveStartupDir() {
  const fallback = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
    : '';
  if (fallback && fs.existsSync(fallback)) return fallback;
  try {
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Startup')"],
      { encoding: 'utf8', windowsHide: true }
    );
    const out = String(res.stdout || '').replace(/^\uFEFF/, '').trim();
    if (res.status === 0 && out && fs.existsSync(out)) return out;
  } catch {
    /* fall through */
  }
  return fallback || path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

const STARTUP_DIR = resolveStartupDir();
const STARTUP_VBS = path.join(STARTUP_DIR, 'PhotoFlow.vbs');

function rotateLog(file, limit) {
  try {
    const stat = fs.statSync(file);
    if (stat.size < limit) return;
    const old = `${file}.old`;
    fs.rmSync(old, { force: true });
    fs.renameSync(file, old);
  } catch {
    /* missing file or rename failure */
  }
}

function appendLauncherLog(message) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    rotateLog(LAUNCHER_LOG, 1024 * 1024);
    fs.appendFileSync(LAUNCHER_LOG, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    /* logging must never block startup */
  }
}

function probePort(port, timeout = 350) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/stats', timeout },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 65536) body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) return finish(null);
          try {
            const data = JSON.parse(body);
            const isPhotoFlow =
              data &&
              typeof data.totalImages === 'number' &&
              typeof data.totalFolders === 'number' &&
              data.ocr &&
              typeof data.ocr === 'object';
            finish(isPhotoFlow ? { port, data } : null);
          } catch {
            finish(null);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish(null));
  });
}

async function findRunning() {
  for (let port = BASE_PORT; port < BASE_PORT + PORT_SPAN; port += 1) {
    const hit = await probePort(port);
    if (hit) return hit;
  }
  return null;
}

async function waitForServer(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = await findRunning();
    if (hit) return hit;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

function isInstalled() {
  return IS_WIN && fs.existsSync(STARTUP_VBS);
}

function vbsLiteral(value) {
  return String(value).replace(/"/g, '""');
}

function buildVbs() {
  const lines = [
    'Option Explicit',
    'On Error Resume Next',
    'Dim shell, fso, nodeExe, launcher',
    'Set shell = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    `nodeExe = "${vbsLiteral(process.execPath)}"`,
    'If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"',
    `launcher = "${vbsLiteral(SCRIPT_PATH)}"`,
    'If Not fso.FileExists(launcher) Then WScript.Quit 1',
    'shell.Run Chr(34) & nodeExe & Chr(34) & " " & Chr(34) & launcher & Chr(34) & " start", 0, False',
    '',
  ];
  const text = lines.join('\r\n');
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

function removeLegacyLauncher() {
  try {
    fs.rmSync(LEGACY_VBS, { force: true });
    if (fs.existsSync(LEGACY_DIR) && fs.readdirSync(LEGACY_DIR).length === 0) fs.rmdirSync(LEGACY_DIR);
  } catch {
    /* ignore */
  }
}

function install() {
  if (!IS_WIN) {
    console.error('开机静默启动目前仅支持 Windows。');
    return 1;
  }
  if (!fs.existsSync(SERVER_SCRIPT)) {
    console.error(`找不到服务入口：${SERVER_SCRIPT}`);
    return 1;
  }
  try {
    fs.mkdirSync(STARTUP_DIR, { recursive: true });
    fs.writeFileSync(STARTUP_VBS, buildVbs());
  } catch (err) {
    console.error(`写入启动文件夹失败：${err?.message || err}`);
    return 1;
  }
  removeLegacyLauncher();

  console.log('已添加开机登录静默启动项：');
  console.log(`  启动脚本：${STARTUP_VBS}`);
  console.log(`  执行内容：隐藏运行 node "${SCRIPT_PATH}" start`);
  console.log('  下次登录 Windows 后会在后台静默启动，不弹出命令行窗口，也不会自动打开浏览器。');
  console.log('  如需立即切换到静默模式：先关闭当前前台服务，再运行 node scripts/autostart.mjs start');
  return 0;
}

function uninstall() {
  if (!IS_WIN) {
    console.error('开机静默启动目前仅支持 Windows。');
    return 1;
  }
  const hadEntry = isInstalled();
  fs.rmSync(STARTUP_VBS, { force: true });
  removeLegacyLauncher();
  console.log(hadEntry ? '已移除开机登录静默启动项（不会停止当前正在运行的服务）。' : '尚未安装开机登录静默启动项。');
  return 0;
}

async function start() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  appendLauncherLog(`start requested (basePort=${BASE_PORT}, data=${DATA_DIR})`);

  const existing = await findRunning();
  if (existing) {
    appendLauncherLog(`already running at http://127.0.0.1:${existing.port}, skip`);
    return 0;
  }
  if (!fs.existsSync(SERVER_SCRIPT)) {
    appendLauncherLog(`server entry not found: ${SERVER_SCRIPT}`);
    return 1;
  }

  rotateLog(SERVER_LOG, 2 * 1024 * 1024);
  const outFd = fs.openSync(SERVER_LOG, 'a');
  let child;
  try {
    child = spawn(
      process.execPath,
      [SERVER_SCRIPT, '--no-open', '--port', String(BASE_PORT)],
      {
        cwd: ROOT_DIR,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, outFd],
        env: { ...process.env, PHOTOFLOW_LAUNCHED_BY: 'autostart' },
      }
    );
    child.on('error', (err) => appendLauncherLog(`spawn error: ${err.message}`));
    child.unref();
    if (child.pid) {
      try {
        fs.writeFileSync(PID_FILE, `${child.pid}\n`);
      } catch {
        /* ignore */
      }
    }
  } finally {
    fs.closeSync(outFd);
  }

  appendLauncherLog(`spawned server pid=${child.pid ?? 'unknown'}`);
  const ready = await waitForServer(15000);
  if (!ready) {
    appendLauncherLog(`server did not respond within 15s; see ${SERVER_LOG}`);
    return 1;
  }
  appendLauncherLog(`server ready at http://127.0.0.1:${ready.port} pid=${child.pid ?? 'unknown'}`);
  return 0;
}

async function status() {
  console.log(`运行平台：${process.platform}`);
  if (IS_WIN) {
    const installed = isInstalled();
    console.log(`开机登录静默启动：${installed ? '已启用' : '未启用'}`);
    if (installed) {
      console.log(`  启动脚本：${STARTUP_VBS}`);
    }
    console.log(`  启动文件夹：${STARTUP_DIR}`);
  } else {
    console.log('开机登录静默启动：仅支持 Windows');
  }
  const running = await findRunning();
  if (running) {
    console.log(`服务状态：运行中 http://127.0.0.1:${running.port}`);
    console.log(`  可见图片 ${running.data.totalImages} 张 · 已隐藏 ${running.data.hiddenImages ?? 0} 张`);
  } else {
    console.log(`服务状态：未运行（端口范围 ${BASE_PORT}-${BASE_PORT + PORT_SPAN - 1}）`);
  }
  console.log(`日志目录：${LOG_DIR}`);
  return 0;
}

const command = process.argv[2] || 'status';
let exitCode = 0;
if (command === 'install') exitCode = install();
else if (command === 'uninstall') exitCode = uninstall();
else if (command === 'start') exitCode = await start();
else if (command === 'status') exitCode = await status();
else {
  console.log('用法：node scripts/autostart.mjs <install|uninstall|status|start>');
  exitCode = command === 'help' || command === '--help' ? 0 : 1;
}
process.exit(exitCode);
