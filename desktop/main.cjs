const {app, BrowserWindow, ipcMain, shell, Menu, screen} = require('electron');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const BOOT_LOG = path.resolve(__dirname, '..', 'logs', 'desktop-supervisor.log');
function bootLog(message) {
  try { fs.appendFileSync(BOOT_LOG, `${new Date().toISOString()} ${message}\n`); } catch {}
}
process.on('uncaughtException', error => bootLog(`uncaughtException ${error?.stack ?? error}`));
process.on('unhandledRejection', error => bootLog(`unhandledRejection ${error?.stack ?? error}`));
bootLog('main.cjs loaded');

const ROOT = path.resolve(__dirname, '..');
const USER_DATA = process.env.FAKE_USER_DATA || path.join(ROOT, 'data', 'fake-desktop');
fs.mkdirSync(USER_DATA, {recursive: true});
app.setPath('userData', USER_DATA);
const bundledNode = [
  path.join(ROOT, 'runtime', 'node', 'node.exe'),
  path.join(ROOT, 'runtime', 'node', 'bin', 'node.exe'),
].find(candidate => fs.existsSync(candidate));
const NODE = process.env.FAKE_NODE || bundledNode || 'node';
const bundledPython = path.join(ROOT, 'runtime', 'python', 'python.exe');
const PYTHON = process.env.FAKE_PYTHON || (fs.existsSync(bundledPython) ? bundledPython : 'python');
const MAUS_CLI = path.join(ROOT, 'tooling', 'mausbot', 'node_modules', '.pnpm', 'openmausbot@0.1.161', 'node_modules', 'openmausbot');
const URL = 'http://127.0.0.1:4185/';
let mainWindow = null;
let dragTimer = null;
let dragOffset = null;
let loadRetryTimer = null;
let loadAttempts = 0;

app.setName('FAKE');
if (process.env.FAKE_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.FAKE_DEBUG_PORT);
Menu.setApplicationMenu(null);
if (!app.requestSingleInstanceLock()) app.quit();

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function httpUp(port, pathname = '/api/v3/health') {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => { if (!settled) { settled = true; resolve(value); } };
    const request = http.get({host: '127.0.0.1', port, path: pathname, timeout: 2000}, response => {
      response.resume();
      finish(Number(response.statusCode) < 500);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => finish(false));
  });
}
const upPage = () => httpUp(4185, '/workbench.html');
const upApi = () => httpUp(4188, '/api/v3/health');
const upMausbot = () => httpUp(18819, '/api/paused');
function logStart(message) {
  try { fs.appendFileSync(path.join(ROOT, 'logs', 'desktop-supervisor.log'), `${new Date().toISOString()} ${message}\n`); } catch {}
}
function start(name, command, args, options = {}) {
  const out = fs.openSync(path.join(ROOT, 'logs', `${name}-desktop.log`), 'a');
  const err = fs.openSync(path.join(ROOT, 'logs', `${name}-desktop.err.log`), 'a');
  const child = spawn(command, args, {
    cwd: options.cwd ?? ROOT,
    detached: options.detached !== false,
    stdio: ['ignore', out, err],
    env: {...process.env, ...(options.env ?? {})},
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(out); fs.closeSync(err);
  logStart(`spawn ${name} pid=${child.pid ?? 'unknown'}`);
  return child;
}
async function waitFor(check, timeoutMs = 30000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(intervalMs);
  }
  return false;
}
let recovering = false;
async function ensureServices() {
  if (recovering) return false;
  recovering = true;
  try {
    // MausBot and the API are independent; start both before the page proxy.
    let maus = await upMausbot();
    let api = await upApi();
    if (process.env.FAKE_START_MAUSBOT !== '0' && !maus) {
      const portable = path.join(ROOT, 'scripts', 'start-mausbot.mjs');
      const hidden = path.join(ROOT, 'scripts', 'start-mausbot-hidden.vbs');
      if (fs.existsSync(portable)) start('mausbot', NODE, [portable], {detached: true});
      else if (fs.existsSync(hidden)) start('mausbot', 'wscript.exe', [hidden], {detached: true});
    }
    if (!api) start('api', NODE, ['server/api.mjs']);
    const [mausReady, apiReady] = await Promise.all([
      waitFor(upMausbot, 30000),
      waitFor(upApi, 30000),
    ]);
    if (!apiReady) {
      logStart(`api failed readiness maus=${mausReady}`);
      return false;
    }
    if (!(await upPage())) start('page', PYTHON, ['start.py']);
    const pageReady = await waitFor(upPage, 30000);
    logStart(`ready page=${pageReady} api=${apiReady} maus=${mausReady}`);
    return pageReady && mausReady;
  } finally {
    recovering = false;
  }
}
let watchdogTimer = null;
let watchdogBusy = false;
function startWatchdog() {
  clearInterval(watchdogTimer);
  watchdogTimer = setInterval(async () => {
    if (watchdogBusy) return;
    watchdogBusy = true;
    try {
      const [page, api, maus] = await Promise.all([upPage(), upApi(), upMausbot()]);
      if (!page || !api || !maus) {
        logStart(`watchdog missing page=${page} api=${api} maus=${maus}`);
        await ensureServices();
        if (mainWindow && !mainWindow.isDestroyed() && await upPage()) await loadWorkbench();
      }
    } finally { watchdogBusy = false; }
  }, 15000);
}

function bounds() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'window.json'), 'utf8'));
    if (Number.isFinite(saved.width) && Number.isFinite(saved.height)) return saved;
  } catch {}
  return {width: 1440, height: 960, x: undefined, y: undefined};
}
function saveBounds() {
  if (!mainWindow) return;
  const [width, height] = mainWindow.getSize();
  const [x, y] = mainWindow.getPosition();
  try { fs.writeFileSync(path.join(app.getPath('userData'), 'window.json'), JSON.stringify({width, height, x, y})); } catch {}
}

async function loadWorkbench() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  clearTimeout(loadRetryTimer);
  loadAttempts += 1;
  try {
    await mainWindow.loadURL(URL);
    loadAttempts = 0;
    logStart('workbench loaded');
  } catch (error) {
    logStart(`workbench load failed attempt=${loadAttempts}: ${String(error?.message ?? error)}`);
    if (loadAttempts < 30) loadRetryTimer = setTimeout(loadWorkbench, 1500);
  }
}

async function createWindow() {
  const ok = await ensureServices();
  mainWindow = new BrowserWindow({
    ...bounds(),
    minWidth: 980,
    minHeight: 640,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#050608',
    backgroundMaterial: 'acrylic',
    roundedCorners: true,
    thickFrame: true,
    show: false,
    title: 'FAKE',
    icon: path.join(ROOT, 'assets', 'fake.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  mainWindow.webContents.on('did-fail-load', (event, code, description, failedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    logStart(`did-fail-load code=${code} desc=${description} url=${failedUrl}`);
    if (loadAttempts < 30) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = setTimeout(loadWorkbench, 1500);
    }
  });
  mainWindow.webContents.on('did-finish-load', () => {
    loadAttempts = 0;
    logStart(`did-finish-load url=${mainWindow?.webContents?.getURL() ?? ''}`);
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', () => { stopDrag(); saveBounds(); });
  mainWindow.on('blur', stopDrag);
  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    try {
      const target = new URL(url);
      if (target.origin === 'http://127.0.0.1:4185') return {action: 'allow'};
    } catch { /* non-http links fall through to the OS handler */ }
    shell.openExternal(url).catch(() => {});
    return {action: 'deny'};
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url);
      if (target.origin === 'http://127.0.0.1:4185') return;
    } catch { /* fall through */ }
    event.preventDefault();
    shell.openExternal(url).catch(() => {});
  });
  if (!ok) {
    await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="background:#050608;color:#e9eaf0;font-family:sans-serif;padding:40px"><h2>FAKE 服务启动失败</h2><p>正在后台重试，请查看 logs/desktop-supervisor.log 与各服务日志。</p></body>'));
    startWatchdog();
    return;
  }
  await loadWorkbench();
  startWatchdog();
}

function stopDrag() {
  if (dragTimer) clearInterval(dragTimer);
  dragTimer = null;
  dragOffset = null;
}
ipcMain.on('fake:drag-start', () => {
  if (!mainWindow) return;
  const cursor = screen.getCursorScreenPoint();
  const [x, y] = mainWindow.getPosition();
  dragOffset = {x: cursor.x - x, y: cursor.y - y};
  if (dragTimer) clearInterval(dragTimer);
  dragTimer = setInterval(() => {
    if (!mainWindow || !dragOffset) return;
    const point = screen.getCursorScreenPoint();
    mainWindow.setPosition(Math.round(point.x - dragOffset.x), Math.round(point.y - dragOffset.y));
  }, 16);
});
ipcMain.on('fake:drag-end', stopDrag);
ipcMain.on('fake:minimize', () => mainWindow?.minimize());
ipcMain.on('fake:toggle-maximize', () => { if (!mainWindow) return; if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize(); });
ipcMain.on('fake:close', () => mainWindow?.close());

app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
app.whenReady().then(createWindow).catch(error => {
  bootLog(`createWindow failed ${error?.stack ?? error}`);
});
app.on('window-all-closed', () => app.quit());
