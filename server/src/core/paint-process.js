import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { BASE, DATA } from '../config.js';
import { setting, setSetting } from '../db.js';

// Paintboard runs as a long-lived child process managed by the Node server.
// Disabling only stops the process; on-disk board data is always preserved.
const PAINT_PORT = parseInt(process.env.HYWOJ_PAINT_PORT || '8775', 10);
export const PAINT_DATA_DIR = path.join(DATA, 'paintboard');
const PID_FILE = path.join(DATA, 'paintboard.pid');
const LOG_FILE = path.join(DATA, 'paintboard.log');
const ENABLED_KEY = 'paint_enabled';
const INIT_KEY = 'paint_initialized';

const BOARD_W = 2500;
const BOARD_H = 500;
const WS_PACKET_LIMIT = 128 * 1024;
const BOARD_SIZE_KEY = 'paint_board_size';

function binaryPath() {
  const name = process.platform === 'win32' ? 'paintboard.exe' : 'paintboard';
  return path.join(BASE, 'paintboard', 'target', 'release', name);
}

function readPid() {
  try {
    const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

function processAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; }
}

function probe(timeoutMs = 1200) {
  return new Promise(resolve => {
    const req = http.get(
      { host: '127.0.0.1', port: PAINT_PORT, path: '/api', timeout: timeoutMs },
      res => { res.resume(); resolve(res.statusCode >= 200 && res.statusCode < 500); }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Kill a process and all of its children. taskkill /T handles the Windows
// process tree; process.kill is a portable fallback for single processes.
function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); }
    catch { /* ignore; fall through to process.kill */ }
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
}

export function paintEnabled() {
  return setting(ENABLED_KEY, '0') === '1';
}

export function setPaintEnabled(value) {
  setSetting(ENABLED_KEY, value ? '1' : '0');
}

function resetInitializedFlag() {
  setSetting(INIT_KEY, '0');
}

function initializedOnce() {
  return setting(INIT_KEY, '0') === '1';
}

// Wipe the board data directory before the very first start so the Rust backend
// initialises a brand-new database and paints the starter image.
function ensureFreshFirstInit() {
  if (initializedOnce()) return;
  try { fs.rmSync(PAINT_DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  setSetting(INIT_KEY, '1');
}

// Snapshots store raw RGB24 without a dimension header. When the board is
// rotated, stale files have the same byte length but a different layout, so
// drop them and let the backend paint a fresh board with the starter image.
export function ensureBoardSize() {
  const size = `${BOARD_W}x${BOARD_H}`;
  if (setting(BOARD_SIZE_KEY, '') === size) return;
  try {
    for (const name of fs.readdirSync(PAINT_DATA_DIR)) {
      if (/^(snapshot-|wal-).*\.bin$/.test(name)) {
        fs.unlinkSync(path.join(PAINT_DATA_DIR, name));
      }
    }
  } catch { /* ignore */ }
  setSetting(BOARD_SIZE_KEY, size);
}

export async function paintStatus() {
  const pid = readPid();
  const serving = await probe();
  let dataBytes = 0;
  let fileCount = 0;
  try {
    if (fs.existsSync(PAINT_DATA_DIR)) {
      for (const entry of fs.readdirSync(PAINT_DATA_DIR, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const st = fs.statSync(path.join(PAINT_DATA_DIR, entry.name));
        dataBytes += st.size;
        fileCount += 1;
      }
    }
  } catch { /* ignore */ }
  return {
    enabled: paintEnabled(),
    running: serving,
    process_alive: processAlive(pid) || serving,
    pid: serving ? pid : null,
    binary_exists: fs.existsSync(binaryPath()),
    port: PAINT_PORT,
    initialized: initializedOnce(),
    data_dir: path.relative(BASE, PAINT_DATA_DIR).replace(/\\/g, '/'),
    data_bytes: dataBytes,
    data_files: fileCount,
    memory: memoryEstimate(),
  };
}

// Static estimate of the resident memory used by the paintboard.
// The Rust board keeps two full-size buffers plus transient snapshot/codec copies.
export function memoryEstimate() {
  const pixels = BOARD_W * BOARD_H;
  const rgba = pixels * 4;                 // Vec<AtomicU32> in Board
  const shadowRgb = pixels * 3;            // RGB24 shadow copy in Board
  const snapshotCopy = pixels * 3;         // one getboard / snapshot buffer
  const serverResident = rgba + shadowRgb + snapshotCopy + 6 * 1024 * 1024; // + runtime, shards, caches
  const browserBoard = pixels * 3;         // Uint8Array in the SPA
  const browserImage = pixels * 4;         // ImageData / canvas backing store
  const mib = n => Math.round((n / 1048576) * 10) / 10;
  return {
    board: { width: BOARD_W, height: BOARD_H, pixels },
    ws_packet_limit_bytes: WS_PACKET_LIMIT,
    server: {
      rgba_bytes: rgba,
      shadow_rgb_bytes: shadowRgb,
      transient_snapshot_bytes: snapshotCopy,
      estimated_resident_mib: mib(serverResident),
      note: '常驻约 20 MiB；每次取画板/快照另需约 3.6 MiB 临时缓冲，随连接数小幅上升',
    },
    browser: {
      buffer_bytes: browserBoard,
      imagedata_bytes: browserImage,
      estimated_mib: mib(browserBoard + browserImage),
      note: '每个打开的画板标签页约 9 MiB',
    },
    disk: { note: '快照保留 8 份，每份 3.6 MiB，约 29 MiB；WAL 与 tokens.db 视使用量增长' },
  };
}

function spawnOnce(bin) {
  // Use piped stdio and forward to our own log file. Passing a file descriptor
  // directly can make the child exit early on Windows, so pipes are portable.
  const child = spawn(bin, [], {
    cwd: BASE,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env },
  });
  const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
  if (child.stdout) child.stdout.pipe(logStream);
  if (child.stderr) child.stderr.pipe(logStream);
  let earlyExit = null;
  child.on('error', err => {
    earlyExit = String(err);
    try { fs.appendFileSync(LOG_FILE, `[spawn error] ${String(err)}\n`); } catch { /* ignore */ }
  });
  child.on('exit', (code, sig) => {
    if (code !== 0) earlyExit = `exit code=${code} signal=${sig}`;
    try { fs.appendFileSync(LOG_FILE, `[child exit] code=${code} signal=${sig}\n`); } catch { /* ignore */ }
    try { logStream.end(); } catch { /* ignore */ }
  });
  try { child.unref(); } catch { /* ignore */ }
  fs.writeFileSync(PID_FILE, String(child.pid));
  return { child, getEarlyExit: () => earlyExit };
}

export async function startPaint() {
  if (await probe()) return { started: false, already_running: true, ...(await paintStatus()) };
  const bin = binaryPath();
  if (!fs.existsSync(bin)) {
    return { started: false, error: '画板后端未编译，请先运行 bash build-paintboard.sh' };
  }
  const pid = readPid();
  if (processAlive(pid)) {
    // A stale process may be starting up; give it a moment before spawning again.
    for (let i = 0; i < 10 && !(await probe()); i++) await sleep(300);
    if (await probe()) return { started: false, already_running: true, ...(await paintStatus()) };
  }

  ensureFreshFirstInit();
  ensureBoardSize();
  fs.mkdirSync(DATA, { recursive: true });

  // A just-stopped process may leave the listening socket in a transient state
  // (TIME_WAIT / graceful shutdown), causing an immediate respawn to fail with
  // EADDRINUSE. Retry a few times with a short backoff.
  let lastError = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await probe()) return { started: false, already_running: true, ...(await paintStatus()) };
    const { child, getEarlyExit } = spawnOnce(bin);
    let ready = false;
    for (let i = 0; i < 24 && !(await probe(400)); i++) {
      if (getEarlyExit()) break;
      await sleep(250);
    }
    ready = await probe();
    if (ready) return { started: true, attempts: attempt + 1, ...(await paintStatus()) };
    lastError = getEarlyExit() || '启动超时';
    // Ensure a half-started process is gone before retrying.
    try { killProcessTree(child.pid); } catch { /* ignore */ }
    for (let i = 0; i < 10 && !(await probe()); i++) await sleep(200);
    await sleep(300);
  }
  return { started: false, error: `画板后端启动失败：${lastError}（详见 data/paintboard.log）`, ...(await paintStatus()) };
}

export async function stopPaint({ updateSetting = true } = {}) {
  const pid = readPid();
  if (updateSetting) setPaintEnabled(false);
  if (!pid) {
    try { fs.rmSync(PID_FILE, { force: true }); } catch { /* ignore */ }
    return { stopped: false, reason: 'no pid' };
  }
  killProcessTree(pid);
  for (let i = 0; i < 20 && processAlive(pid); i++) await sleep(150);
  // Wait until the listening socket is actually released so an immediate
  // re-enable does not fail with EADDRINUSE.
  for (let i = 0; i < 20 && await probe(200); i++) await sleep(150);
  try { fs.rmSync(PID_FILE, { force: true }); } catch { /* ignore */ }
  return { stopped: true, pid };
}

// Clear the board completely: stop the process, delete only paintboard data,
// and mark it uninitialised so the next start rebuilds a fresh database.
// The enabled setting is deliberately left untouched; the caller decides
// whether to restart based on the previous state.
export async function resetPaintData() {
  const wasRunning = await probe();
  const pid = readPid();
  if (pid) {
    killProcessTree(pid);
    for (let i = 0; i < 20 && processAlive(pid); i++) await sleep(150);
  }
  try { fs.rmSync(PID_FILE, { force: true }); } catch { /* ignore */ }
  try { fs.rmSync(PAINT_DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  resetInitializedFlag();
  return { cleared: true, was_running: wasRunning };
}
