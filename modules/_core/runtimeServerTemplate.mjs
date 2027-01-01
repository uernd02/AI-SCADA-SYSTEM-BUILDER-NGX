// Standalone SCADA Runtime Project Template Builders.
// Generates pure-Node.js runnable runtime files (zero Vite, zero React, optional PostgreSQL 16 + TimescaleDB).
// Strictly uses Node.js built-ins ONLY.

import crypto from 'node:crypto';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 1. Windows launcher script: START_RUNTIME.cmd
 * @param {{ needsPg?: boolean }} [options]
 * @returns {string}
 */
export function buildStartRuntimeCmd({ needsPg = false } = {}) {
  const requirePg = needsPg === true;
  const driverInstallMsg = requirePg
    ? 'Installing real industrial protocol drivers and PostgreSQL driver ^(modbus-serial, mqtt, node-opcua, serialport, pg^)...'
    : 'Installing real industrial protocol drivers ^(modbus-serial, mqtt, node-opcua, serialport^)...';
  const driverWarnMsg = requirePg
    ? 'External PLC/PostgreSQL drivers ^(modbus-serial, mqtt, node-opcua, serialport, pg^) could not be fetched yet.'
    : 'External PLC drivers ^(modbus-serial, mqtt, node-opcua, serialport^) could not be fetched yet.';
  const lines = [
    '@echo off',
    'setlocal EnableExtensions',
    'cd /d "%~dp0"',
    'title MERGE AI SCADA Standalone Runtime',
    '',
    'echo ====================================================================',
    'echo   MERGE AI SCADA - Standalone Industrial Runtime (Node.js + SQLite)',
    'echo ====================================================================',
    '',
    'where node >nul 2>&1',
    'if errorlevel 1 (',
    '  echo [ERROR] Node.js was not found in PATH.',
    '  echo Please install Node.js 22.13+ or 24 LTS from https://nodejs.org/',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'for /f "delims=" %%V in (\'node -p "process.versions.node"\') do set NODE_VER=%%V',
    'node -e "const [maj,min]=process.versions.node.split(\'.\').map(Number); if(maj<22||(maj===22&&min<13)||maj>=25){process.exit(1)}"',
    'if errorlevel 1 (',
    '  echo [ERROR] Unsupported Node.js version: v%NODE_VER%',
    '  echo MERGE AI SCADA Runtime requires Node.js 22.13+ or 24 LTS ^(built-in node:sqlite^).',
    '  pause',
    '  exit /b 1',
    ')',
    'echo [OK] Detected Node.js v%NODE_VER%',
    '',
    'set "NEED_INSTALL="',
    'if not exist "node_modules\\modbus-serial" set NEED_INSTALL=1',
    ...(requirePg ? ['if not exist "node_modules\\pg" set NEED_INSTALL=1'] : []),
    'if defined NEED_INSTALL (',
    `  echo [SETUP] ${driverInstallMsg}`,
    '  call npm install --omit=dev',
    '  if errorlevel 1 (',
    '    echo [WARN] npm install could not complete ^(offline or no internet access^).',
    `    echo [WARN] ${driverWarnMsg}`,
    '    echo [WARN] Continuing startup in offline-safe mode ^(SQLite WAL, 2D/3D Design Studio, and Workstation UI run on built-in Node.js^).',
    '    echo [WARN] To use external PLC drivers offline, re-export in Offline-Ready mode or run "npm install --omit=dev" when internet is available.',
    '  )',
    ')',
    '',
    'if exist ".env" (',
    '  echo [OK] Found .env configuration ^(optional PostgreSQL 16 + TimescaleDB / Ask AI / Redundancy settings^)',
    '  if "%PORT%"=="" (',
    '    for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (',
    '      if /i "%%A"=="PORT" for /f "tokens=1 delims=# " %%P in ("%%~B") do set "PORT=%%P"',
    '    )',
    '  )',
    '  if "%HOST%"=="" (',
    '    for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (',
    '      if /i "%%A"=="HOST" for /f "tokens=1 delims=# " %%H in ("%%~B") do set "HOST=%%H"',
    '    )',
    '  )',
    ') else (',
    '  echo [INFO] Running in local SQLite WAL mode. Copy .env.example to .env to enable PostgreSQL 16.',
    ')',
    '',
    'if "%PORT%"=="" set "PORT=4800"',
    'set "OPEN_HOST=127.0.0.1"',
    'if not "%HOST%"=="" if not "%HOST%"=="0.0.0.0" set "OPEN_HOST=%HOST%"',
    'set "RUNTIME_URL=http://%OPEN_HOST%:%PORT%/"',
    'REM Probe Edge or Chrome for chromeless HMI Kiosk App Mode (--app --start-maximized --start-fullscreen).',
    'REM Avoid parenthesized if-blocks around paths containing "(x86)" to keep CMD parsing rock-solid.',
    'set "KIOSK_BROWSER="',
    'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "KIOSK_BROWSER=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined KIOSK_BROWSER if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "KIOSK_BROWSER=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined KIOSK_BROWSER for /f "delims=" %%B in (\'where msedge.exe 2^>nul\') do if not defined KIOSK_BROWSER set "KIOSK_BROWSER=%%B"',
    'if not defined KIOSK_BROWSER if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "KIOSK_BROWSER=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined KIOSK_BROWSER if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "KIOSK_BROWSER=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined KIOSK_BROWSER for /f "delims=" %%B in (\'where chrome.exe 2^>nul\') do if not defined KIOSK_BROWSER set "KIOSK_BROWSER=%%B"',
    'echo [START] Launching MERGE SCADA Runtime on %RUNTIME_URL%',
    'if defined KIOSK_BROWSER goto :launch_kiosk',
    'start "" cmd /s /c "ping -n 3 127.0.0.1 >nul && start "" "%RUNTIME_URL%""',
    'goto :run_server',
    ':launch_kiosk',
    'echo [UI] Opening standalone HMI Kiosk App Mode (Fullscreen) via "%KIOSK_BROWSER%"',
    'start "" cmd /s /c "ping -n 3 127.0.0.1 >nul && start "" "%KIOSK_BROWSER%" --app="%RUNTIME_URL%" --start-maximized --start-fullscreen"',
    ':run_server',
    'node server/runtime-server.mjs',
    'set EXIT_CODE=%ERRORLEVEL%',
    'if not "%EXIT_CODE%"=="0" (',
    '  echo [EXIT] Runtime stopped with code %EXIT_CODE%.',
    '  pause',
    ')',
    'exit /b %EXIT_CODE%',
    '',
  ];
  return lines.join('\r\n');
}

/**
 * 2. Linux / macOS launcher script: start-runtime.sh
 * @param {{ needsPg?: boolean }} [options]
 * @returns {string}
 */
export function buildStartRuntimeSh({ needsPg = false } = {}) {
  const requirePg = needsPg === true;
  const checkCondition = requirePg
    ? 'if [ ! -d "node_modules/modbus-serial" ] || [ ! -d "node_modules/pg" ]; then'
    : 'if [ ! -d "node_modules/modbus-serial" ]; then';
  const setupMsg = requirePg
    ? '  echo "[SETUP] Installing real industrial protocol drivers & pg driver..."'
    : '  echo "[SETUP] Installing real industrial protocol drivers..."';
  const warnDriversMsg = requirePg
    ? '    echo "[WARN] External PLC/PostgreSQL drivers (modbus-serial, mqtt, node-opcua, serialport, pg) could not be fetched yet."'
    : '    echo "[WARN] External PLC drivers (modbus-serial, mqtt, node-opcua, serialport) could not be fetched yet."';

  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'cd "$(dirname "$0")"',
    '',
    'echo "===================================================================="',
    'echo "  MERGE AI SCADA - Standalone Industrial Runtime (Node.js + SQLite)"',
    'echo "===================================================================="',
    '',
    'if ! command -v node >/dev/null 2>&1; then',
    '  echo "[ERROR] Node.js was not found in PATH."',
    '  echo "Please install Node.js 22.13+ or 24 LTS from https://nodejs.org/"',
    '  exit 1',
    'fi',
    '',
    'NODE_VER="$(node -p "process.versions.node")"',
    'if ! node -e "const [maj,min]=process.versions.node.split(\'.\').map(Number); if(maj<22||(maj===22&&min<13)||maj>=25){process.exit(1)}"; then',
    '  echo "[ERROR] Unsupported Node.js version: v${NODE_VER}"',
    '  echo "MERGE AI SCADA Runtime requires Node.js 22.13+ or 24 LTS (built-in node:sqlite)."',
    '  exit 1',
    'fi',
    'echo "[OK] Detected Node.js v${NODE_VER}"',
    '',
    checkCondition,
    setupMsg,
    '  if ! npm install --omit=dev; then',
    '    echo "[WARN] npm install could not complete (offline or no internet access)."',
    warnDriversMsg,
    '    echo "[WARN] Continuing startup in offline-safe mode (SQLite WAL, 2D/3D Design Studio, and Workstation UI run on built-in Node.js)."',
    '    echo "[WARN] To use external PLC drivers offline, re-export in Offline-Ready mode or run \\"npm install --omit=dev\\" when internet is available."',
    '  fi',
    'fi',
    '',
    'if [ -f ".env" ]; then',
    '  echo "[OK] Found .env configuration (optional PostgreSQL 16 + TimescaleDB / Ask AI settings)"',
    'else',
    '  echo "[INFO] Running in local SQLite WAL mode. Copy .env.example to .env to enable PostgreSQL 16."',
    'fi',
    '',
    'DISPLAY_PORT="${PORT:-}"',
    'if [ -z "${DISPLAY_PORT}" ] && [ -f ".env" ]; then',
    '  DISPLAY_PORT="$(grep -E "^[[:space:]]*PORT=" .env | tail -n 1 | cut -d= -f2- | tr -d " \\r\\t\\"" || true)"',
    'fi',
    'DISPLAY_PORT="${DISPLAY_PORT:-4800}"',
    'RUNTIME_URL="http://127.0.0.1:${DISPLAY_PORT}/"',
    'echo "[START] Launching MERGE SCADA Runtime on ${RUNTIME_URL}"',
    '# Headless-safe by default; set MERGE_OPEN_KIOSK=1 on desktop plant PCs to launch chromeless HMI App Mode.',
    'if [ "${MERGE_OPEN_KIOSK:-0}" = "1" ]; then',
    '  KIOSK_BROWSER=""',
    '  for cand in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable; do',
    '    if command -v "${cand}" >/dev/null 2>&1; then',
    '      KIOSK_BROWSER="${cand}"',
    '      break',
    '    fi',
    '  done',
    '  if [ -n "${KIOSK_BROWSER}" ]; then',
    '    echo "[UI] Launching HMI Kiosk App Mode (Fullscreen) via ${KIOSK_BROWSER}"',
    '    (sleep 2 && "${KIOSK_BROWSER}" --app="${RUNTIME_URL}" --start-maximized --start-fullscreen >/dev/null 2>&1 &) || true',
    '  fi',
    'fi',
    'exec node server/runtime-server.mjs',
    '',
  ].join('\n');
}

/**
 * 2b. Deterministic `.env.example` template for standalone runtime (ZERO credentials or builder keys!).
 *
 * @param {{ projectId?: string, projectName?: string, askAiDbEngine?: 'sqlite' | 'postgres', hasAskAi?: boolean }} [options]
 * @returns {string}
 */
export function buildRuntimeEnvExample({
  projectId = 'runtime-project',
  projectName = 'MERGE SCADA Project',
  askAiDbEngine = 'sqlite',
  hasAskAi = false,
} = {}) {
  const hash16 = crypto
    .createHash('sha256')
    .update(String(projectId || 'runtime-project').trim(), 'utf8')
    .digest('hex')
    .slice(0, 16);
  const dbName = `ngx_runtime_${hash16}`;
  const usePostgres = String(askAiDbEngine || 'sqlite').trim().toLowerCase() === 'postgres';

  const dbSectionLines = usePostgres
    ? [
        '# Enterprise PostgreSQL 16 + TimescaleDB runtime database (selected for Ask AI / Enterprise mode)',
        '# Create the dedicated per-project database below and fill in PGPASSWORD before starting.',
        'RUNTIME_DB_ENGINE=postgres',
        '# RUNTIME_PG_REQUIRED=false',
        '',
        '# Dedicated per-project PostgreSQL 16 database (never share with Builder or another project)',
        'PGHOST=127.0.0.1',
        'PGPORT=5432',
        'PGUSER=postgres',
        'PGPASSWORD=',
        `PGDATABASE=${dbName}`,
        'PGSSLMODE=disable',
      ]
    : [
        '# Database engine: local SQLite WAL by default (zero database setup required).',
        ...(hasAskAi
          ? ['# Ask AI runs out-of-the-box on local `data/ask-ai.sqlite` (zero PostgreSQL setup required).']
          : ['# Core SCADA runtime persists locally in `data/runtime.sqlite` (zero PostgreSQL setup required).']),
        '# RUNTIME_DB_ENGINE=sqlite',
        '# RUNTIME_PG_REQUIRED=false',
        '',
        '# Optional: Uncomment below ONLY if connecting a dedicated per-project PostgreSQL 16 database',
        '# (Never share with Builder or another project; keep PGPASSWORD empty in templates.)',
        '# PGHOST=127.0.0.1',
        '# PGPORT=5432',
        '# PGUSER=postgres',
        '# PGPASSWORD=',
        `# PGDATABASE=${dbName}`,
        '# PGSSLMODE=disable',
      ];

  return [
    `# MERGE AI SCADA Standalone Runtime Configuration (${String(projectName || 'SCADA Project').replace(/[\r\n]+/g, ' ').trim()})`,
    '# Copy this file to `.env` on the target plant PC and fill in site-local settings as needed.',
    '# NEVER share `.env` or commit real passwords/API keys.',
    '',
    ...dbSectionLines,
    '',
    '# Optional 32+ char master secret for AES-256-GCM encryption of AI provider API keys & webhooks',
    'RUNTIME_ENCRYPTION_MASTER_KEY=',
    '',
    '# Optional bind host (auto-defaults to 0.0.0.0 when Redundancy HA is enabled, otherwise 127.0.0.1)',
    '# HOST=0.0.0.0',
    'HOST=',
    '',
    '# Optional High Availability & N-Node Redundancy (IEC 62443: NEVER store secrets in project.json)',
    'REDUNDANCY_NODE_ID=',
    'REDUNDANCY_CLUSTER_SECRET=',
    'REDUNDANCY_WITNESS_SECRET=',
    'REDUNDANCY_WITNESS_PORT=',
    '',
  ].join('\n');
}

/**
 * 2e. Windows Witness Server launcher: START_WITNESS.cmd (ONLY packaged when redundancy is enabled!).
 * Runs the zero-dependency HMAC-SHA256 Witness / Arbiter server on a 3rd host / VMware Host PC.
 *
 * @returns {string}
 */
export function buildStartWitnessCmd() {
  const lines = [
    '@echo off',
    'setlocal EnableExtensions',
    'cd /d "%~dp0"',
    'title MERGE AI SCADA - High Availability Witness Server',
    '',
    'echo ====================================================================',
    'echo   MERGE AI SCADA - High Availability Witness / Arbiter Server',
    'echo ====================================================================',
    '',
    'where node >nul 2>&1',
    'if errorlevel 1 (',
    '  echo [ERROR] Node.js was not found in PATH.',
    '  echo Please install Node.js 22.13+ or 24 LTS from https://nodejs.org/',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'for /f "delims=" %%V in (\'node -p "process.versions.node"\') do set NODE_VER=%%V',
    'node -e "const [maj,min]=process.versions.node.split(\'.\').map(Number); if(maj<22||(maj===22&&min<13)||maj>=25){process.exit(1)}"',
    'if errorlevel 1 (',
    '  echo [ERROR] Unsupported Node.js version: v%NODE_VER%',
    '  echo MERGE AI SCADA Witness requires Node.js 22.13+ or 24 LTS.',
    '  pause',
    '  exit /b 1',
    ')',
    'echo [OK] Detected Node.js v%NODE_VER%',
    '',
    'if exist ".env" (',
    '  echo [OK] Loading configuration from .env',
    '  node --env-file-if-exists=.env modules/redundancy/transport/witnessServer.mjs',
    ') else (',
    '  echo [INFO] No .env found in current directory. Ensure REDUNDANCY_WITNESS_SECRET is set in environment.',
    '  node modules/redundancy/transport/witnessServer.mjs',
    ')',
    'set EXIT_CODE=%ERRORLEVEL%',
    'if not "%EXIT_CODE%"=="0" (',
    '  echo [EXIT] Witness server stopped with code %EXIT_CODE%.',
    '  pause',
    ')',
    'exit /b %EXIT_CODE%',
    '',
  ];
  return lines.join('\r\n');
}

/**
 * 2f. Linux / macOS Witness Server launcher: start-witness.sh (ONLY packaged when redundancy is enabled!).
 *
 * @returns {string}
 */
export function buildStartWitnessSh() {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'cd "$(dirname "$0")"',
    '',
    'echo "===================================================================="',
    'echo "  MERGE AI SCADA - High Availability Witness / Arbiter Server"',
    'echo "===================================================================="',
    '',
    'if ! command -v node >/dev/null 2>&1; then',
    '  echo "[ERROR] Node.js was not found in PATH."',
    '  echo "Please install Node.js 22.13+ or 24 LTS from https://nodejs.org/"',
    '  exit 1',
    'fi',
    '',
    'NODE_VER="$(node -p "process.versions.node")"',
    'if ! node -e "const [maj,min]=process.versions.node.split(\'.\').map(Number); if(maj<22||(maj===22&&min<13)||maj>=25){process.exit(1)}"; then',
    '  echo "[ERROR] Unsupported Node.js version: v${NODE_VER}"',
    '  echo "MERGE AI SCADA Witness requires Node.js 22.13+ or 24 LTS."',
    '  exit 1',
    'fi',
    'echo "[OK] Detected Node.js v${NODE_VER}"',
    '',
    'if [ -f ".env" ]; then',
    '  echo "[OK] Loading configuration from .env"',
    '  exec node --env-file-if-exists=.env modules/redundancy/transport/witnessServer.mjs',
    'else',
    '  echo "[INFO] No .env found in current directory. Ensure REDUNDANCY_WITNESS_SECRET is set in environment."',
    '  exec node modules/redundancy/transport/witnessServer.mjs',
    'fi',
    '',
  ].join('\n');
}

/**
 * 2c. Safe Client Handover Cleanup Launcher: CLEAN_RUNTIME_DATA.cmd (ONLY packaged when ask-ai is enabled!).
 * Delegates cleanly to pure-Node `server/clean-runtime-data.mjs` (no EnableDelayedExpansion hazard!).
 *
 * @returns {string}
 */
export function buildCleanRuntimeDataCmd() {
  const lines = [
    '@echo off',
    'setlocal EnableExtensions',
    'cd /d "%~dp0"',
    'title MERGE AI SCADA - Ask AI Client Handover Cleanup',
    '',
    'where node >nul 2>&1',
    'if errorlevel 1 (',
    '  echo [ERROR] Node.js was not found in PATH.',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'node server/clean-runtime-data.mjs %*',
    'set EXIT_CODE=%ERRORLEVEL%',
    'if not "%EXIT_CODE%"=="0" (',
    '  echo [EXIT] Handover cleanup exited with code %EXIT_CODE%.',
    ')',
    'pause',
    'exit /b %EXIT_CODE%',
    '',
  ];
  return lines.join('\r\n');
}

/**
 * 2d. Pure-Node CLI Handover Cleanup Tool: `server/clean-runtime-data.mjs`
 * (ONLY packaged when `ask-ai` is enabled!).
 * Supports:
 *   node server/clean-runtime-data.mjs --telemetry --confirm [--keep-notes] [--url=http://127.0.0.1:4800]
 *   node server/clean-runtime-data.mjs --factory   --confirm [--keep-notes] [--url=http://127.0.0.1:4800]
 *   or interactive prompt when flags are omitted (zero Admin PIN required).
 *
 * @returns {string}
 */
export function buildCleanRuntimeDataScript() {
  return `// MERGE AI SCADA — Ask AI Safe Client Handover Cleanup CLI
// Pure Node.js ESM (zero external dependencies, zero Ask AI PIN required).

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

import { loadDotEnvFile } from '../modules/_core/pgRuntimeBridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

loadDotEnvFile(path.join(ROOT_DIR, '.env'), { override: false, targetEnv: process.env });

function readProjectIdFromDisk() {
  try {
    const raw = readFileSync(path.join(ROOT_DIR, 'project.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return String(parsed?.project?.id || parsed?.projectId || '').trim();
  } catch {
    return '';
  }
}

async function loadDefaultAdminCreds() {
  try {
    const rbacDomainPath = path.join(ROOT_DIR, 'modules', 'rbac-admin', 'domain.mjs');
    if (existsSync(rbacDomainPath)) {
      const mod = await import('../modules/rbac-admin/domain.mjs');
      if (mod?.DEFAULT_ADMIN_USERNAME && mod?.DEFAULT_ADMIN_PASSWORD) {
        return {
          username: String(mod.DEFAULT_ADMIN_USERNAME),
          password: String(mod.DEFAULT_ADMIN_PASSWORD),
        };
      }
    }
  } catch {
    // Optional: standalone runtime may not bundle rbac-admin domain.
  }
  return null;
}

function parseArgs(argv) {
  let mode = '';
  let confirm = false;
  let sessionToken = '';
  let username = '';
  let password = '';
  let baseUrl = '';
  let keepNotes;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '').trim();
    if (arg === '--telemetry') mode = 'telemetry';
    else if (arg === '--factory') mode = 'factory';
    else if (arg === '--confirm') confirm = true;
    else if (arg === '--keep-notes') keepNotes = true;
    else if (arg === '--no-keep-notes') keepNotes = false;
    else if (arg.startsWith('--keep-notes=')) {
      const val = arg.slice('--keep-notes='.length).trim().toLowerCase();
      keepNotes = val === 'true' || val === '1' || val === 'yes';
    }
    else if (arg.startsWith('--mode=')) mode = arg.slice('--mode='.length).trim().toLowerCase();
    else if (arg.startsWith('--session-token=')) sessionToken = arg.slice('--session-token='.length).trim();
    else if (arg.startsWith('--username=')) username = arg.slice('--username='.length).trim();
    else if (arg.startsWith('--password=')) password = arg.slice('--password='.length).trim();
    else if (arg.startsWith('--url=')) baseUrl = arg.slice('--url='.length).trim();
    else if (arg === '--session-token' && argv[i + 1]) { sessionToken = String(argv[++i]).trim(); }
    else if (arg === '--username' && argv[i + 1]) { username = String(argv[++i]).trim(); }
    else if (arg === '--password' && argv[i + 1]) { password = String(argv[++i]).trim(); }
    else if (arg === '--url' && argv[i + 1]) { baseUrl = String(argv[++i]).trim(); }
  }

  return { mode, confirm, sessionToken, username, password, baseUrl, keepNotes };
}

async function loginRbacAdmin(baseUrl, projectId, username, password) {
  const loginRes = await fetch(\`\${baseUrl}/api/modules/rbac-admin/auth/login\`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
    },
    body: JSON.stringify({
      ...(projectId ? { projectId } : {}),
      username,
      password,
    }),
  });
  const loginJson = await loginRes.json().catch(() => ({}));
  if (!loginRes.ok || loginJson?.ok === false) {
    return { ok: false, status: loginRes.status, error: loginJson?.error || \`HTTP \${loginRes.status}\` };
  }
  const cookie = String(loginRes.headers.get('set-cookie') || '').split(';')[0].trim();
  const bearer = typeof loginJson?.token === 'string' ? loginJson.token.trim() : '';
  return { ok: true, cookie, bearer };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = Number(process.env.PORT || 4800);
  const baseUrl = (args.baseUrl || \`http://127.0.0.1:\${port}\`).replace(/\\/+$/, '');
  const projectId = readProjectIdFromDisk();

  let mode = args.mode;
  let confirm = args.confirm;
  const keepNotes = args.keepNotes;
  const sessionToken = args.sessionToken || String(process.env.SCADA_SESSION_TOKEN || '').trim();
  let username = args.username || String(process.env.SCADA_ADMIN_USER || '').trim();
  let password = args.password || String(process.env.SCADA_ADMIN_PASSWORD || '').trim();

  if (!mode || !confirm) {
    if (!input.isTTY) {
      console.error('[ERROR] Non-interactive usage requires: --telemetry|--factory --confirm.');
      process.exit(1);
    }

    const rl = readline.createInterface({ input, output });
    try {
      console.log('====================================================================');
      console.log('  MERGE AI SCADA - Safe Client Handover Cleanup (Ask AI Module)');
      console.log('====================================================================');
      if (!mode) {
        const ans = (await rl.question('Cleanup mode [telemetry / factory] (default: telemetry): ')).trim().toLowerCase();
        mode = ans === 'factory' ? 'factory' : 'telemetry';
      }
      if (!confirm) {
        const word = (await rl.question(\`Type CLEAN to confirm \${mode.toUpperCase()} cleanup: \`)).trim();
        confirm = word.toUpperCase() === 'CLEAN';
      }
    } finally {
      rl.close();
    }
  }

  if (mode !== 'telemetry' && mode !== 'factory') {
    console.error(\`[ERROR] Invalid cleanup mode "\${mode}". Choose --telemetry or --factory.\`);
    process.exit(1);
  }
  if (!confirm) {
    console.log('[ABORTED] Cleanup cancelled.');
    process.exit(0);
  }

  const payload = {
    mode,
    confirm: true,
    ...(keepNotes !== undefined ? { keepNotes } : {}),
  };

  const postClean = async (extraHeaders = {}) => {
    const res = await fetch(\`\${baseUrl}/api/modules/ask-ai/clean\`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        'Sec-Fetch-Site': 'same-origin',
        ...extraHeaders,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  const initialHeaders = {};
  if (sessionToken) {
    initialHeaders.Authorization = \`Bearer \${sessionToken}\`;
  }

  let { res: cleanRes, data: cleanJson } = await postClean(initialHeaders);

  // If standalone RBAC session is required, authenticate cleanly as SCADA Admin (no Ask AI PIN!)
  if (cleanRes.status === 401 && !sessionToken) {
    let authAttempt = null;
    if (username && password) {
      authAttempt = await loginRbacAdmin(baseUrl, projectId, username, password);
    } else {
      const defaults = await loadDefaultAdminCreds();
      if (defaults) {
        authAttempt = await loginRbacAdmin(baseUrl, projectId, defaults.username, defaults.password);
      }
      if ((!authAttempt || !authAttempt.ok) && input.isTTY) {
        const rl = readline.createInterface({ input, output });
        try {
          console.log('[AUTH] Standalone SCADA Admin sign-in is required to run handover cleanup.');
          username = (await rl.question('SCADA Admin username (default: admin): ')).trim() || 'admin';
          password = (await rl.question('SCADA Admin password: ')).trim();
        } finally {
          rl.close();
        }
        if (password) {
          authAttempt = await loginRbacAdmin(baseUrl, projectId, username, password);
        }
      }
    }

    if (authAttempt && authAttempt.ok) {
      const authHeaders = {};
      if (authAttempt.cookie) authHeaders.Cookie = authAttempt.cookie;
      if (authAttempt.bearer) authHeaders.Authorization = \`Bearer \${authAttempt.bearer}\`;
      ({ res: cleanRes, data: cleanJson } = await postClean(authHeaders));
    }
  }

  if (!cleanRes.ok || cleanJson?.ok === false) {
    console.error('[ERROR] Cleanup request failed:', cleanJson?.error || \`HTTP \${cleanRes.status}\`);
    process.exit(1);
  }

  console.log(\`[OK] Ask AI \${mode} cleanup completed:\`, JSON.stringify(cleanJson));
}

main().catch((err) => {
  console.error('[ERROR]', err?.message || err);
  process.exit(1);
});
`;
}

/**
 * 3. Plant deployment README.md
 *
 * @param {{ project?: Record<string, any>, enabledModules?: Array<string | { id: string, name?: string }>, exportMode?: string, askAiDbEngine?: 'sqlite' | 'postgres' }} options
 * @returns {string}
 */
export function buildRuntimeReadme({
  project = {},
  enabledModules = [],
  exportMode = 'standard',
  askAiDbEngine = 'sqlite',
} = {}) {
  const projName = String(project?.name || 'MERGE SCADA Project').trim();
  const projId = String(project?.id || 'runtime-project').trim();
  const projType = String(project?.type || 'industrial').trim();
  const modeLabel = exportMode === 'offline'
    ? 'Offline-Ready (node_modules pre-bundled — zero internet required)'
    : 'Standard (runs `npm install --omit=dev` once on first start)';

  const modLines = enabledModules.length
    ? enabledModules.map((m) => {
        if (typeof m === 'string') return `- \`${m}\``;
        return `- **${m.name || m.id}** (\`${m.id}\`)`;
      }).join('\n')
    : '- _(Connectivity-only runtime — no optional SCADA modules selected)_';

  const hasAskAi = enabledModules.some((m) => (typeof m === 'string' ? m === 'ask-ai' : m?.id === 'ask-ai'));
  const askAiUsesPg = hasAskAi && String(askAiDbEngine || 'sqlite').trim().toLowerCase() === 'postgres';
  const hasRedundancy = enabledModules.some((m) => (typeof m === 'string' ? m === 'redundancy' : m?.id === 'redundancy'));

  const dbEngineLine = hasAskAi
    ? (askAiUsesPg
        ? 'Built-in Node.js SQLite WAL (`data/runtime.sqlite`) + **PostgreSQL 16** configured for Ask AI Enterprise storage (via `.env`)'
        : 'Built-in Node.js SQLite WAL (`data/runtime.sqlite` + `data/ask-ai.sqlite`, zero database setup required) + Optional Enterprise PostgreSQL 16 (via `.env`)')
    : 'Built-in Node.js SQLite WAL (`data/runtime.sqlite`) + **Optional Enterprise PostgreSQL 16 + TimescaleDB** (via `.env`)';

  const pgRequirementLine = askAiUsesPg
    ? '- **PostgreSQL 16** (with optional TimescaleDB extension) — selected for Ask AI enterprise storage'
    : `- Optional: **PostgreSQL 16** (with optional TimescaleDB extension) for enterprise time-series scale${hasAskAi ? ' (Ask AI runs out-of-the-box on built-in local `data/ask-ai.sqlite` with zero setup)' : ''}`;

  const askAiDataLines = hasAskAi
    ? (askAiUsesPg
        ? '\n- **Ask AI Storage:** Configured for **PostgreSQL 16** (copy `.env.example` to `.env`, create the dedicated `PGDATABASE`, and set `PGPASSWORD`).\n- `CLEAN_RUNTIME_DATA.cmd` — Safe Ask AI client handover cleanup script (clears developer chat history, provider API keys, and test sessions before client delivery; no Admin PIN required).'
        : '\n- `data/ask-ai.sqlite` — Dedicated built-in Node.js SQLite WAL database for Ask AI (zero setup; stores encrypted AI provider settings, tag knowledge notes, and chat history).\n- `CLEAN_RUNTIME_DATA.cmd` — Safe Ask AI client handover cleanup script (clears developer chat history, provider API keys, and test sessions before client delivery; no Admin PIN required).')
    : '';

  return `# ${projName} — Standalone MERGE AI SCADA Runtime

- **Project ID:** \`${projId}\`
- **Project Type:** \`${projType}\`
- **Package Mode:** ${modeLabel}
- **Database Engine:** ${dbEngineLine}
- **Build Tools Required:** **None** (pure Node.js ESM + HTML/CSS/JS)

## Enabled SCADA Modules

${modLines}

## System Requirements

- **Node.js 22.13+ or 24 LTS** (includes built-in \`node:sqlite\`)
- Windows 10/11/Server, Linux, or macOS
${pgRequirementLine}
- No Docker and no Vite/React build step required

## Quick Start (Plant PC)

### Windows
1. Extract this ZIP archive to any folder (for example \`C:\\SCADA\\${projId}\`).
2. ${askAiUsesPg ? 'Copy `.env.example` to `.env`, create the dedicated PostgreSQL 16 database shown in `PGDATABASE`, and enter your local PostgreSQL password.' : '*(Optional — Enterprise PostgreSQL 16)* Copy `.env.example` to `.env`, uncomment the PostgreSQL lines, create the dedicated database shown in `PGDATABASE`, and enter your local PostgreSQL password.'}
3. Double-click **\`START_RUNTIME.cmd\`**.
   - Checks Node.js 22.13+/24 LTS automatically.
   - ${exportMode === 'offline' ? 'Uses bundled `node_modules` immediately without internet.' : (askAiUsesPg ? 'Installs protocol drivers and `pg` (`npm install --omit=dev`) on first launch only.' : 'Installs protocol drivers (`npm install --omit=dev`) on first launch only (SQLite runs on built-in Node.js).')}
   - Starts the runtime server on \`http://127.0.0.1:4800/\` (override with \`set PORT=5000\`) and opens your browser.

### Linux / macOS
\`\`\`bash
chmod +x start-runtime.sh
./start-runtime.sh
\`\`\`

## Data & Persistence

All runtime data is stored locally inside the \`data/\` folder next to this README (and optionally mirrored/persisted in PostgreSQL 16 when \`.env\` is configured):
- \`data/runtime.sqlite\` — WAL-mode SQLite database storing Historian samples, ISA-18.2 Alarms, Event Log, Schedules, Real-Time pins, and your local Device/Tag edits.
- \`data/merge-catalog.sqlite\` — Auto-seeded Device Knowledge Catalog and verified \`.ngxdriver\` protocol packages.
- \`data/runtime-project.json\` — Local override snapshot written automatically whenever you edit devices/tags on-site, preserving your changes across restarts.
- \`.env.example\` — Safe template for site-local settings and optional PostgreSQL 16 connection (copy to \`.env\`; never share credentials).${askAiDataLines}${hasRedundancy ? '\n- `START_WITNESS.cmd` / `start-witness.sh` — 1-click standalone Witness / Arbiter server launcher for 2-node split-brain quorum protection (deploy on a 3rd host / VMware host PC with `REDUNDANCY_WITNESS_SECRET` in `.env`).' : ''}

## On-Site Commissioning & Editing Devices

You do **not** need to re-export this project to adjust field parameters on-site:
1. Open **Communication & Tags** in the left sidebar to:
   - Update COM ports (\`COM3\`, \`/dev/ttyUSB0\`), baud rates, parity, Slave IDs, or PLC IP addresses/ports.
   - Add new real industrial devices (Modbus TCP/RTU/ASCII, Siemens S7, OPC UA, MQTT, BACnet MS/TP, SLMP TCP, Raw TCP, EtherCAT, and all bundled \`.ngxdriver\` plugins).
   - Register/edit tags, run **Ping / Port / Read Test**, execute **Confirmed Write**, and inspect **Live Monitor**.
2. Open **Device Config** in the left sidebar to edit device tables, tag limits, and custom site columns (Panel ID, Zone, Cabinet, etc.).
3. Every change persists immediately in \`data/runtime.sqlite\` and survives server restarts.
`;
}

/**
 * 4. Standalone server/runtime-server.mjs source code.
 * Pure Node.js ESM with node:sqlite, untouched merge-comm-api.mjs, untouched merge-sqlite-catalog.mjs,
 * and modular SCADA runtime (modules/_core/registry.mjs) loading ONLY packaged enabled modules.
 *
 * @returns {string}
 */
export function buildRuntimeServerSource() {
  return `// MERGE AI SCADA Standalone Runtime Server (Pure Node.js ESM + node:sqlite WAL)
// Runs on any Windows/Linux/macOS PC with Node 22.13+/24 LTS. Zero PostgreSQL, zero build step.

import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { readJsonRequest } from './readJsonRequest.mjs';
import {
  initMergeCatalogDb,
  getCatalogOverview,
  searchCatalogProfiles,
  getCatalogProfileDetail,
  getProtocolCatalogList,
} from './merge-sqlite-catalog.mjs';
import { createMergeCommunicationHandler, mapCatalogPointToMapping } from './merge-comm-api.mjs';
import { createModularRuntime } from '../modules/_core/registry.mjs';
import { MODULE_CATALOG, normalizeFeatureConfig } from '../modules/_core/moduleContracts.mjs';
import { getPublicKeyFingerprint } from '../modules/_core/entitlementCrypto.mjs';
import { loadDotEnvFile } from '../modules/_core/pgRuntimeBridge.mjs';
import { checkBrowserCsrf, sendJson } from '../modules/_core/httpUtils.mjs';

// Phase 6 (C-1): Defensive unhandledRejection handler so malformed client traffic can never crash live PLC polling.
process.on('unhandledRejection', (reason) => {
  console.error('[MERGE SCADA RUNTIME] Unhandled promise rejection:', reason?.message || reason);
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_FILE_PATH = path.join(ROOT_DIR, '.env');

// Auto-load local .env next to project.json (pure Node.js, never overrides existing process.env)
loadDotEnvFile(ENV_FILE_PATH, { override: false, targetEnv: process.env });

const DATA_DIR = process.env.NGX_DATA_DIR
  ? path.resolve(String(process.env.NGX_DATA_DIR).trim())
  : path.join(ROOT_DIR, 'data');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CSS_DIR = path.join(ROOT_DIR, 'css');
const MODULES_DIR = path.join(ROOT_DIR, 'modules');
const PROJECT_JSON_PATH = path.join(ROOT_DIR, 'project.json');
const RUNTIME_LICENSE_POLICY_PATH = path.join(ROOT_DIR, 'config', 'runtime-license-policy.json');
const RUNTIME_INTEGRITY_MANIFEST_PATH = path.join(ROOT_DIR, '.ngx-runtime-integrity.json');
const NATIVE_ENFORCER_ADDON_PATH = path.join(ROOT_DIR, 'native', 'ngx-license-enforcer.win32-x64-msvc.node');
const OVERRIDE_JSON_PATH = path.join(DATA_DIR, 'runtime-project.json');
const DESIGN_SCENE_JSON_PATH = path.join(DATA_DIR, 'design-scene.json');
const DESIGN_ASSETS_DIR = path.join(DATA_DIR, 'component-assets');
const SUB_SCADAS_DIR = path.join(DATA_DIR, 'sub-scadas');
const RUNTIME_DB_PATH = path.join(DATA_DIR, 'runtime.sqlite');

const PORT = Number(process.env.PORT || 4800);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const DESIGN_ASSET_KINDS = new Set(['2d', '3d', 'thumb']);
const DESIGN_ASSET_FILE_RE = /^[a-f0-9]{64}\\.(glb|svg|png|jpg|jpeg|webp)$/i;

const SERIAL_PROTOCOLS = new Set(['modbus-rtu', 'modbus-ascii', 'bacnet-mstp', 'dnp3-serial', 'modbus-rtu-rs485']);

function nowIso() {
  return new Date().toISOString();
}

function safeParseJson(text, fallback) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function loadBaseProjectBundle() {
  if (!existsSync(PROJECT_JSON_PATH)) {
    throw new Error(\`Missing project.json at \${PROJECT_JSON_PATH}\`);
  }
  return JSON.parse(readFileSync(PROJECT_JSON_PATH, 'utf8'));
}

function loadInitialProjectBundle(base) {
  const override = existsSync(OVERRIDE_JSON_PATH)
    ? safeParseJson(readFileSync(OVERRIDE_JSON_PATH, 'utf8'), null)
    : null;
  if (override && typeof override === 'object') {
    return {
      ...base,
      project: { ...(base.project || {}), ...(override.project || {}) },
      communication: override.communication || base.communication || { version: 1, devices: [], mappings: [] },
      deviceConfigs: Array.isArray(override.deviceConfigs) ? override.deviceConfigs : (base.deviceConfigs || []),
    };
  }
  return base;
}

function computeConfigStatus(row) {
  const proto = String(row.protocol || '').trim().toLowerCase();
  if (!proto) return 'incomplete';
  if (SERIAL_PROTOCOLS.has(proto)) {
    return row.com_port && row.baud_rate ? 'complete' : 'incomplete';
  }
  if (proto === 'ethercat') return 'complete';
  if (proto === 'opc-ua' || proto === 'opc-ua-native' || proto === 'mqtt') {
    return row.device_host ? 'complete' : 'incomplete';
  }
  return row.device_host ? 'complete' : 'incomplete';
}

function commDeviceToConfigRow(projectId, dev, existing = null) {
  const ts = nowIso();
  const isSerial = SERIAL_PROTOCOLS.has(String(dev?.protocol || '').toLowerCase());
  const rawHost = dev?.host ?? dev?.brokerUrl ?? dev?.endpointUrl ?? existing?.device_host ?? null;
  return {
    id: String(dev.id || existing?.id || crypto.randomUUID()),
    project_id: projectId,
    device_name: String(dev.name || existing?.device_name || 'Device').trim(),
    device_type: dev.deviceType ?? existing?.device_type ?? null,
    brand: dev.brand ?? existing?.brand ?? null,
    model: dev.model ?? existing?.model ?? null,
    protocol: dev.protocol ?? existing?.protocol ?? null,
    protocol_version: dev.protocolVersion ?? existing?.protocol_version ?? null,
    slave_id: Number.isInteger(Number(dev.unitId)) ? Number(dev.unitId) : (existing?.slave_id ?? null),
    baud_rate: isSerial && Number.isInteger(Number(dev.baudRate)) ? Number(dev.baudRate) : (existing?.baud_rate ?? null),
    parity: isSerial ? (dev.parity ?? existing?.parity ?? null) : (existing?.parity ?? null),
    stop_bits: isSerial && Number.isInteger(Number(dev.stopBits)) ? Number(dev.stopBits) : (existing?.stop_bits ?? null),
    data_bits: isSerial && Number.isInteger(Number(dev.dataBits)) ? Number(dev.dataBits) : (existing?.data_bits ?? null),
    com_port: dev.serialPath ?? existing?.com_port ?? null,
    device_host: rawHost ? String(rawHost) : null,
    port: Number.isInteger(Number(dev.port)) ? Number(dev.port) : (existing?.port ?? null),
    enabled: dev.enabled === false ? 0 : 1,
    response_timeout_ms: Number.isInteger(Number(dev.timeoutMs)) ? Number(dev.timeoutMs) : (existing?.response_timeout_ms ?? null),
    inter_request_gap_ms: Number.isInteger(Number(dev.interRequestGapMs)) ? Number(dev.interRequestGapMs) : (existing?.inter_request_gap_ms ?? null),
    read_retries: Number.isInteger(Number(dev.retries)) ? Number(dev.retries) : (existing?.read_retries ?? null),
    backoff_ms: Number.isInteger(Number(dev.backoffMs)) ? Number(dev.backoffMs) : (existing?.backoff_ms ?? null),
    catalog_model_id: dev.modelId ?? existing?.catalog_model_id ?? null,
    catalog_profile_id: dev.profileId ?? existing?.catalog_profile_id ?? null,
    custom_values_json: existing?.custom_values_json || '{}',
    revision: Number(existing?.revision || 0) + 1,
    created_at: existing?.created_at || ts,
    updated_at: ts,
  };
}

function applyConfigRowToCommDevice(existingDev, cfg) {
  const next = { ...(existingDev || {}), id: cfg.id, name: cfg.device_name };
  if (cfg.device_type !== null) next.deviceType = cfg.device_type;
  if (cfg.brand !== null) next.brand = cfg.brand;
  if (cfg.model !== null) next.model = cfg.model;
  if (cfg.protocol !== null) next.protocol = cfg.protocol;
  if (cfg.protocol_version !== null) next.protocolVersion = cfg.protocol_version;
  if (cfg.catalog_model_id !== null) next.modelId = cfg.catalog_model_id;
  if (cfg.catalog_profile_id !== null) next.profileId = cfg.catalog_profile_id;
  if (cfg.device_host !== null) next.host = cfg.device_host;
  if (cfg.port !== null) next.port = Number(cfg.port);
  if (cfg.slave_id !== null) next.unitId = Number(cfg.slave_id);
  if (cfg.com_port !== null) next.serialPath = cfg.com_port;
  if (cfg.baud_rate !== null) next.baudRate = Number(cfg.baud_rate);
  if (cfg.parity !== null) next.parity = cfg.parity;
  if (cfg.data_bits !== null) next.dataBits = Number(cfg.data_bits);
  if (cfg.stop_bits !== null) next.stopBits = Number(cfg.stop_bits);
  if (cfg.response_timeout_ms !== null) next.timeoutMs = Number(cfg.response_timeout_ms);
  if (cfg.inter_request_gap_ms !== null) next.interRequestGapMs = Number(cfg.inter_request_gap_ms);
  if (cfg.read_retries !== null) next.retries = Number(cfg.read_retries);
  if (cfg.backoff_ms !== null) next.backoffMs = Number(cfg.backoff_ms);
  next.enabled = cfg.enabled !== 0 && cfg.enabled !== false;
  return next;
}

// ==================== INITIALIZE STORAGE & CATALOG ====================
mkdirSync(DATA_DIR, { recursive: true });
const BASE_PROJECT_BUNDLE = loadBaseProjectBundle();
const initialBundle = loadInitialProjectBundle(BASE_PROJECT_BUNDLE);
const PROJECT_ID = String(BASE_PROJECT_BUNDLE?.project?.id || initialBundle?.project?.id || 'runtime-project').trim();
// Target HMI display profile bundled in project.json so standalone UI auto-fits every SCADA view.
const PROJECT_DISPLAY_PROFILE = (() => {
  const raw = BASE_PROJECT_BUNDLE?.displayProfile ?? initialBundle?.displayProfile ?? null;
  if (!raw || typeof raw !== 'object') return null;
  return raw.profile && typeof raw.profile === 'object' ? raw.profile : raw;
})();
const normalizedInitialFeatures = normalizeFeatureConfig(initialBundle?.featureConfig || {});
let modularRuntime = null;

const storeDb = new DatabaseSync(RUNTIME_DB_PATH);
storeDb.exec(\`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS runtime_project_meta (
    project_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'industrial',
    design_mode TEXT,
    tag_limit INTEGER,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runtime_project_comm (
    project_id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runtime_device_configs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    device_type TEXT,
    brand TEXT,
    model TEXT,
    protocol TEXT,
    protocol_version TEXT,
    slave_id INTEGER,
    baud_rate INTEGER,
    parity TEXT,
    stop_bits INTEGER,
    data_bits INTEGER,
    com_port TEXT,
    device_host TEXT,
    port INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    response_timeout_ms INTEGER,
    inter_request_gap_ms INTEGER,
    read_retries INTEGER,
    backoff_ms INTEGER,
    catalog_model_id INTEGER,
    catalog_profile_id INTEGER,
    custom_values_json TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runtime_device_custom_columns (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    col_key TEXT NOT NULL,
    label TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ngx_feature_configs (
    project_id TEXT PRIMARY KEY,
    config_revision INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ngx_runtime_meta_integrity (
    project_id TEXT PRIMARY KEY,
    tag_limit_val INTEGER,
    mac_hex TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
\`);

// Phase 6.1: Authoritative bundled tag limit baseline + machine-isolated HMAC key for runtime_project_meta.tag_limit
const INITIAL_BUNDLE_TAG_LIMIT = (() => {
  const raw = BASE_PROJECT_BUNDLE?.project?.tagLimit ?? initialBundle?.project?.tagLimit ?? null;
  return raw !== null && raw !== '' && Number.isInteger(Number(raw)) && Number(raw) > 0 ? Number(raw) : null;
})();

const RUNTIME_META_HMAC_KEY = (() => {
  const privDir = path.join(DATA_DIR, 'private');
  mkdirSync(privDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(privDir, 'runtime-meta.key');
  const dpapiKeyPath = path.join(privDir, 'runtime-meta.key.dpapi');
  const lockWinAcl = (target, isDir) => {
    try { chmodSync(target, isDir ? 0o700 : 0o600); } catch {}
    if (process.platform === 'win32') {
      try {
        const u = process.env.USERDOMAIN && process.env.USERNAME
          ? \`\${process.env.USERDOMAIN}\\\\\${process.env.USERNAME}\`
          : process.env.USERNAME;
        if (u && /^[A-Za-z0-9._\\\\\\- ]{1,128}$/.test(u)) {
          execFileSync('icacls', [target, '/inheritance:r', '/grant:r', isDir ? \`\${u}:(OI)(CI)F\` : \`\${u}:F\`], {
            shell: false, stdio: 'ignore', timeout: 3000, windowsHide: true,
          });
        }
      } catch {}
    }
  };
  const shredLegacy = (target) => {
    try {
      if (!existsSync(target)) return;
      const sz = Math.max(1, statSync(target).size);
      writeFileSync(target, Buffer.alloc(sz, 0));
      rmSync(target, { force: true });
    } catch {
      try { rmSync(target, { force: true }); } catch {}
    }
  };
  let nativeDpapi = null;
  if (process.platform === 'win32') {
    const addonCandidates = [
      NATIVE_ENFORCER_ADDON_PATH,
      path.join(ROOT_DIR, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
    ];
    for (const cand of addonCandidates) {
      try {
        if (!existsSync(cand)) continue;
        const loaded = createRequire(import.meta.url)(cand);
        if (typeof loaded?.dpapiProtectJson === 'function' && typeof loaded?.dpapiUnprotectJson === 'function') {
          nativeDpapi = loaded;
          break;
        }
      } catch {}
    }
  }
  const DPAPI_SCOPE = 'ngx-runtime-meta-hmac-key';
  const DPAPI_BIND = \`runtime-meta|\${PROJECT_ID}\`;
  lockWinAcl(privDir, true);
  if (nativeDpapi && existsSync(dpapiKeyPath)) {
    try {
      const sealedB64 = readFileSync(dpapiKeyPath, 'utf8').trim();
      const dec = JSON.parse(nativeDpapi.dpapiUnprotectJson(JSON.stringify({
        ciphertextB64: sealedB64,
        scopeLabel: DPAPI_SCOPE,
        extraBinding: DPAPI_BIND,
      })));
      if (typeof dec?.plaintextB64 === 'string' && dec.plaintextB64) {
        const keyBuf = Buffer.from(dec.plaintextB64, 'base64');
        if (keyBuf.length >= 32) {
          if (existsSync(keyPath)) shredLegacy(keyPath);
          return keyBuf;
        }
      }
    } catch {}
  }
  if (existsSync(keyPath)) {
    const existing = readFileSync(keyPath);
    if (existing.length >= 32) {
      if (nativeDpapi) {
        try {
          const enc = JSON.parse(nativeDpapi.dpapiProtectJson(JSON.stringify({
            plaintextB64: existing.toString('base64'),
            scopeLabel: DPAPI_SCOPE,
            extraBinding: DPAPI_BIND,
            machineScope: false,
          })));
          if (typeof enc?.ciphertextB64 === 'string' && enc.ciphertextB64) {
            const tmp = \`\${dpapiKeyPath}.\${process.pid}.\${crypto.randomBytes(5).toString('hex')}.tmp\`;
            writeFileSync(tmp, enc.ciphertextB64, { mode: 0o600 });
            lockWinAcl(tmp, false);
            renameSync(tmp, dpapiKeyPath);
            lockWinAcl(dpapiKeyPath, false);
            shredLegacy(keyPath);
          }
        } catch {}
      }
      return existing;
    }
  }
  const fresh = crypto.randomBytes(32);
  if (nativeDpapi) {
    try {
      const enc = JSON.parse(nativeDpapi.dpapiProtectJson(JSON.stringify({
        plaintextB64: fresh.toString('base64'),
        scopeLabel: DPAPI_SCOPE,
        extraBinding: DPAPI_BIND,
        machineScope: false,
      })));
      if (typeof enc?.ciphertextB64 === 'string' && enc.ciphertextB64) {
        const tmp = \`\${dpapiKeyPath}.\${process.pid}.\${crypto.randomBytes(5).toString('hex')}.tmp\`;
        writeFileSync(tmp, enc.ciphertextB64, { mode: 0o600 });
        lockWinAcl(tmp, false);
        renameSync(tmp, dpapiKeyPath);
        lockWinAcl(dpapiKeyPath, false);
        return fresh;
      }
    } catch {}
  }
  writeFileSync(keyPath, fresh, { mode: 0o600 });
  lockWinAcl(keyPath, false);
  return fresh;
})();

function computeMetaTagLimitMac(projectId, tagLimitVal) {
  const canonical = \`ngx.runtime_meta_tag_limit.v1|\${projectId}|\${tagLimitVal === null || tagLimitVal === undefined ? 'NULL' : String(Number(tagLimitVal))}\`;
  return crypto.createHmac('sha256', RUNTIME_META_HMAC_KEY).update(canonical, 'utf8').digest('hex');
}

function sealProjectMetaTagLimitMac(tagLimitVal, ts = nowIso()) {
  const normVal = tagLimitVal !== null && tagLimitVal !== undefined && Number.isInteger(Number(tagLimitVal)) && Number(tagLimitVal) > 0
    ? Number(tagLimitVal)
    : null;
  const macHex = computeMetaTagLimitMac(PROJECT_ID, normVal);
  storeDb.prepare(\`
    INSERT INTO ngx_runtime_meta_integrity (project_id, tag_limit_val, mac_hex, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      tag_limit_val = excluded.tag_limit_val,
      mac_hex = excluded.mac_hex,
      updated_at = excluded.updated_at
  \`).run(PROJECT_ID, normVal, macHex, ts);
}

function verifyProjectMetaTagLimitMac(rawTagLimit) {
  const macRow = storeDb.prepare('SELECT tag_limit_val, mac_hex FROM ngx_runtime_meta_integrity WHERE project_id = ?').get(PROJECT_ID);
  if (!macRow) {
    // First upgrade of legacy SQLite DB: seal if consistent with bundle baseline, otherwise flag tamper
    const norm = rawTagLimit !== null && rawTagLimit !== undefined && Number.isInteger(Number(rawTagLimit)) && Number(rawTagLimit) > 0
      ? Number(rawTagLimit)
      : null;
    if (INITIAL_BUNDLE_TAG_LIMIT !== null && (norm === null || norm > INITIAL_BUNDLE_TAG_LIMIT)) {
      return { valid: false, expectedLimit: INITIAL_BUNDLE_TAG_LIMIT };
    }
    sealProjectMetaTagLimitMac(norm);
    return { valid: true, expectedLimit: norm };
  }
  const normRaw = rawTagLimit !== null && rawTagLimit !== undefined && Number.isInteger(Number(rawTagLimit)) && Number(rawTagLimit) > 0
    ? Number(rawTagLimit)
    : null;
  const normStored = macRow.tag_limit_val !== null && macRow.tag_limit_val !== undefined ? Number(macRow.tag_limit_val) : null;
  const expectedMac = computeMetaTagLimitMac(PROJECT_ID, normRaw);
  let macMatches = false;
  try {
    const a = Buffer.from(String(macRow.mac_hex || ''), 'hex');
    const b = Buffer.from(expectedMac, 'hex');
    macMatches = a.length === b.length && a.length === 32 && crypto.timingSafeEqual(a, b);
  } catch {
    macMatches = false;
  }
  if (!macMatches || normRaw !== normStored) {
    const safeCap = INITIAL_BUNDLE_TAG_LIMIT !== null
      ? (normStored !== null ? Math.min(normStored, INITIAL_BUNDLE_TAG_LIMIT) : INITIAL_BUNDLE_TAG_LIMIT)
      : normStored;
    return { valid: false, expectedLimit: safeCap };
  }
  if (INITIAL_BUNDLE_TAG_LIMIT !== null && (normRaw === null || normRaw > INITIAL_BUNDLE_TAG_LIMIT)) {
    return { valid: false, expectedLimit: INITIAL_BUNDLE_TAG_LIMIT };
  }
  return { valid: true, expectedLimit: normRaw };
}

const upsertDeviceCfgStmt = storeDb.prepare(\`
  INSERT INTO runtime_device_configs (
    id, project_id, device_name, device_type, brand, model, protocol, protocol_version,
    slave_id, baud_rate, parity, stop_bits, data_bits, com_port, device_host, port,
    enabled, response_timeout_ms, inter_request_gap_ms, read_retries, backoff_ms,
    catalog_model_id, catalog_profile_id, custom_values_json, revision, created_at, updated_at
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?, ?
  )
  ON CONFLICT(id) DO UPDATE SET
    device_name = excluded.device_name,
    device_type = excluded.device_type,
    brand = excluded.brand,
    model = excluded.model,
    protocol = excluded.protocol,
    protocol_version = excluded.protocol_version,
    slave_id = excluded.slave_id,
    baud_rate = excluded.baud_rate,
    parity = excluded.parity,
    stop_bits = excluded.stop_bits,
    data_bits = excluded.data_bits,
    com_port = excluded.com_port,
    device_host = excluded.device_host,
    port = excluded.port,
    enabled = excluded.enabled,
    response_timeout_ms = excluded.response_timeout_ms,
    inter_request_gap_ms = excluded.inter_request_gap_ms,
    read_retries = excluded.read_retries,
    backoff_ms = excluded.backoff_ms,
    catalog_model_id = excluded.catalog_model_id,
    catalog_profile_id = excluded.catalog_profile_id,
    custom_values_json = excluded.custom_values_json,
    revision = excluded.revision,
    updated_at = excluded.updated_at
\`);

function saveDeviceCfgRow(r) {
  upsertDeviceCfgStmt.run(
    r.id, r.project_id, r.device_name, r.device_type, r.brand, r.model, r.protocol, r.protocol_version,
    r.slave_id, r.baud_rate, r.parity, r.stop_bits, r.data_bits, r.com_port, r.device_host, r.port,
    r.enabled ? 1 : 0, r.response_timeout_ms, r.inter_request_gap_ms, r.read_retries, r.backoff_ms,
    r.catalog_model_id, r.catalog_profile_id, r.custom_values_json || '{}', r.revision || 1, r.created_at, r.updated_at,
  );
}

// Seed once from project.json if runtime.sqlite does not yet have records for PROJECT_ID
function seedRuntimeStoreOnce() {
  const ts = nowIso();
  const existingMeta = storeDb.prepare('SELECT project_id FROM runtime_project_meta WHERE project_id = ?').get(PROJECT_ID);
  if (!existingMeta) {
    const p = initialBundle.project || {};
    const tagLimit = Number.isInteger(Number(p.tagLimit)) && Number(p.tagLimit) > 0 ? Number(p.tagLimit) : null;
    storeDb.prepare(\`
      INSERT INTO runtime_project_meta (project_id, name, type, design_mode, tag_limit, revision, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    \`).run(PROJECT_ID, String(p.name || 'MERGE SCADA Project'), String(p.type || 'industrial'), p.designMode || 'modular', tagLimit, ts);
    sealProjectMetaTagLimitMac(tagLimit, ts);
  } else {
    const curRow = storeDb.prepare('SELECT tag_limit FROM runtime_project_meta WHERE project_id = ?').get(PROJECT_ID);
    const macRow = storeDb.prepare('SELECT project_id FROM ngx_runtime_meta_integrity WHERE project_id = ?').get(PROJECT_ID);
    if (!macRow) {
      const curLim = curRow?.tag_limit !== null && curRow?.tag_limit !== undefined ? Number(curRow.tag_limit) : null;
      if (INITIAL_BUNDLE_TAG_LIMIT === null || (curLim !== null && curLim <= INITIAL_BUNDLE_TAG_LIMIT)) {
        sealProjectMetaTagLimitMac(curLim, ts);
      }
    }
  }

  const existingComm = storeDb.prepare('SELECT project_id FROM runtime_project_comm WHERE project_id = ?').get(PROJECT_ID);
  if (!existingComm) {
    const comm = {
      version: 1,
      devices: Array.isArray(initialBundle?.communication?.devices) ? initialBundle.communication.devices : [],
      mappings: Array.isArray(initialBundle?.communication?.mappings) ? initialBundle.communication.mappings : [],
    };
    storeDb.prepare(\`
      INSERT INTO runtime_project_comm (project_id, config_json, revision, updated_at)
      VALUES (?, ?, 1, ?)
    \`).run(PROJECT_ID, JSON.stringify(comm), ts);

    const cfgSeed = Array.isArray(initialBundle.deviceConfigs) && initialBundle.deviceConfigs.length
      ? initialBundle.deviceConfigs
      : comm.devices.map((d) => commDeviceToConfigRow(PROJECT_ID, d));

    for (const raw of cfgSeed) {
      const row = {
        id: String(raw.id || crypto.randomUUID()),
        project_id: PROJECT_ID,
        device_name: String(raw.device_name || raw.name || 'Device'),
        device_type: raw.device_type ?? raw.deviceType ?? null,
        brand: raw.brand ?? null,
        model: raw.model ?? null,
        protocol: raw.protocol ?? null,
        protocol_version: raw.protocol_version ?? raw.protocolVersion ?? null,
        slave_id: raw.slave_id ?? raw.unitId ?? null,
        baud_rate: raw.baud_rate ?? raw.baudRate ?? null,
        parity: raw.parity ?? null,
        stop_bits: raw.stop_bits ?? raw.stopBits ?? null,
        data_bits: raw.data_bits ?? raw.dataBits ?? null,
        com_port: raw.com_port ?? raw.serialPath ?? null,
        device_host: raw.device_host ?? raw.host ?? null,
        port: raw.port ?? null,
        enabled: raw.enabled === false || raw.enabled === 0 ? 0 : 1,
        response_timeout_ms: raw.response_timeout_ms ?? raw.timeoutMs ?? null,
        inter_request_gap_ms: raw.inter_request_gap_ms ?? raw.interRequestGapMs ?? null,
        read_retries: raw.read_retries ?? raw.retries ?? null,
        backoff_ms: raw.backoff_ms ?? raw.backoffMs ?? null,
        catalog_model_id: raw.catalog_model_id ?? raw.modelId ?? null,
        catalog_profile_id: raw.catalog_profile_id ?? raw.profileId ?? null,
        custom_values_json: typeof raw.custom_values_json === 'string'
          ? raw.custom_values_json
          : JSON.stringify(raw.custom_values || {}),
        revision: Number(raw.revision || 1),
        created_at: raw.created_at || ts,
        updated_at: raw.updated_at || ts,
      };
      saveDeviceCfgRow(row);
    }
  }

  const existingFeat = storeDb.prepare('SELECT project_id, config_revision, config_json FROM ngx_feature_configs WHERE project_id = ?').get(PROJECT_ID);
  if (!existingFeat) {
    storeDb.prepare(\`
      INSERT INTO ngx_feature_configs (project_id, config_revision, config_json, updated_at)
      VALUES (?, 1, ?, ?)
    \`).run(PROJECT_ID, JSON.stringify(normalizedInitialFeatures), ts);
  } else if (existingFeat.config_json) {
    const storedParsed = safeParseJson(existingFeat.config_json, null);
    if (storedParsed && typeof storedParsed === 'object') {
      const storedNorm = normalizeFeatureConfig(storedParsed);
      const nextAskAiDbEngine = normalizedInitialFeatures?.askAi?.dbEngine;
      if (nextAskAiDbEngine && storedNorm?.askAi?.dbEngine !== nextAskAiDbEngine) {
        const mergedCfg = normalizeFeatureConfig({
          ...storedNorm,
          askAi: {
            ...(storedNorm.askAi || {}),
            enabled: storedNorm.modules?.['ask-ai'] === true,
            dbEngine: nextAskAiDbEngine,
          },
        });
        storeDb.prepare(\`
          UPDATE ngx_feature_configs
          SET config_json = ?, config_revision = config_revision + 1, updated_at = ?
          WHERE project_id = ?
        \`).run(JSON.stringify(mergedCfg), ts, PROJECT_ID);
      }
    }
  }
}

seedRuntimeStoreOnce();

function getPersistedFeatureConfig() {
  try {
    const row = storeDb.prepare('SELECT config_json FROM ngx_feature_configs WHERE project_id = ?').get(PROJECT_ID);
    if (row?.config_json) {
      const parsed = safeParseJson(row.config_json, null);
      if (parsed && typeof parsed === 'object') {
        return normalizeFeatureConfig(parsed);
      }
    }
  } catch {
    // Fall back to project.json initial featureConfig
  }
  return normalizedInitialFeatures;
}

const projectFeatureConfig = getPersistedFeatureConfig();
// Bind to 0.0.0.0 by default whenever the Redundancy module is installed on this project
// (unless process.env.HOST is explicitly set) so Client Admin can enable redundancy and
// detect the host LAN IP right after activation without being trapped on 127.0.0.1.
const redundancyCapable = Boolean(projectFeatureConfig?.modules?.redundancy === true);
const HOST = String(process.env.HOST || (redundancyCapable ? '0.0.0.0' : '127.0.0.1')).trim() || '127.0.0.1';

function getRawProjectMetaTagLimit() {
  const row = storeDb.prepare('SELECT tag_limit FROM runtime_project_meta WHERE project_id = ?').get(PROJECT_ID);
  if (!row || row.tag_limit === null || row.tag_limit === undefined) return null;
  const num = Number(row.tag_limit);
  return Number.isFinite(num) ? num : null;
}

function getProjectMetaRecord() {
  const row = storeDb.prepare('SELECT * FROM runtime_project_meta WHERE project_id = ?').get(PROJECT_ID);
  const rawTagLimit = !row || row.tag_limit === null || row.tag_limit === undefined ? null : Number(row.tag_limit);

  // Phase 6.1 (H-7): Never trust unsigned runtime_project_meta.tag_limit blindly!
  let authoritativeTagLimit = rawTagLimit;
  let tagLimitTampered = false;
  const verifiedLicCap = runtimeLicense?.isEnforced() && runtimeLicense?.isActivated()
    ? runtimeLicense.getVerifiedTagLimit()
    : null;

  if (verifiedLicCap !== null && Number.isInteger(verifiedLicCap) && verifiedLicCap > 0) {
    if (rawTagLimit === null || !Number.isInteger(rawTagLimit) || rawTagLimit > verifiedLicCap) {
      tagLimitTampered = true;
      authoritativeTagLimit = verifiedLicCap;
    } else if (rawTagLimit > 0 && rawTagLimit < verifiedLicCap) {
      authoritativeTagLimit = rawTagLimit;
    } else {
      authoritativeTagLimit = verifiedLicCap;
    }
  } else if (!runtimeLicense?.isEnforced()) {
    const macCheck = verifyProjectMetaTagLimitMac(rawTagLimit);
    if (!macCheck.valid) {
      tagLimitTampered = true;
      authoritativeTagLimit = macCheck.expectedLimit;
    }
  }

  if (!row) {
    return {
      id: PROJECT_ID,
      name: String(initialBundle?.project?.name || 'MERGE SCADA Project'),
      type: String(initialBundle?.project?.type || 'industrial'),
      designMode: initialBundle?.project?.designMode || 'modular',
      tagLimit: authoritativeTagLimit,
      tagLimitTampered,
      revision: 1,
      updatedAt: nowIso(),
    };
  }
  return {
    id: row.project_id,
    name: row.name,
    type: row.type,
    designMode: row.design_mode || 'modular',
    tagLimit: authoritativeTagLimit,
    tagLimitTampered,
    revision: Number(row.revision || 1),
    updatedAt: row.updated_at,
  };
}

function getRawCommConfigRecord() {
  const row = storeDb.prepare('SELECT config_json, revision, updated_at FROM runtime_project_comm WHERE project_id = ?').get(PROJECT_ID);
  const parsed = safeParseJson(row?.config_json, { version: 1, devices: [], mappings: [] });
  return {
    config: {
      version: 1,
      devices: Array.isArray(parsed.devices) ? parsed.devices : [],
      mappings: Array.isArray(parsed.mappings) ? parsed.mappings : [],
    },
    revision: Number(row?.revision || 1),
    updatedAt: row?.updated_at || nowIso(),
  };
}

function getCommConfigRecord() {
  const raw = getRawCommConfigRecord();
  let cfg = raw.config;
  // Phase 5.2 Append-Only Committed Tag Registry & Tamper Guard:
  // Strips SQLite-injected excess/uncommitted tags & restores tampered committed bindings BEFORE polling/modules!
  if (runtimeLicense?.isEnforced() && runtimeLicense?.isActivated() && runtimeLicense.tagExpansion) {
    const audited = runtimeLicense.tagExpansion.auditAndFilterCommConfig(cfg);
    cfg = audited.filteredConfig;
  }
  if (modularRuntime?.entitlementStore?.hasEntitlements(PROJECT_ID)) {
    const sanitized = sanitizeCommConfigAgainstEntitlements(cfg);
    cfg = sanitized.config;
  }
  return {
    ...raw,
    config: cfg,
  };
}

function getTagSummaryRecord(currentDeviceId = null) {
  const meta = getProjectMetaRecord();
  const { config } = getCommConfigRecord();
  const totalTags = config.mappings.length;
  const currentDeviceTags = currentDeviceId
    ? config.mappings.filter((m) => m.deviceId === currentDeviceId).length
    : 0;
  const verifiedLicCap = runtimeLicense?.isEnforced() && runtimeLicense?.isActivated()
    ? runtimeLicense.getVerifiedTagLimit()
    : null;
  const effectiveTagLimit = verifiedLicCap !== null
    ? (meta.tagLimit !== null && meta.tagLimit > 0 ? Math.min(meta.tagLimit, verifiedLicCap) : verifiedLicCap)
    : meta.tagLimit;
  return {
    projectId: PROJECT_ID,
    tagLimit: effectiveTagLimit,
    verifiedTagLimit: verifiedLicCap,
    tagLimitTampered: Boolean(meta.tagLimitTampered),
    totalTags,
    currentDeviceTags,
    otherDevicesTags: Math.max(0, totalTags - currentDeviceTags),
    remainingSlots: effectiveTagLimit !== null ? Math.max(0, effectiveTagLimit - totalTags) : null,
    revision: meta.revision,
  };
}

function listDeviceConfigRecords() {
  const { config } = getCommConfigRecord();
  const tagCounts = new Map();
  for (const m of config.mappings) {
    tagCounts.set(m.deviceId, (tagCounts.get(m.deviceId) || 0) + 1);
  }
  const rows = storeDb.prepare('SELECT * FROM runtime_device_configs WHERE project_id = ? ORDER BY created_at ASC, device_name ASC').all(PROJECT_ID);
  const devices = rows.map((r) => ({
    ...r,
    enabled: Boolean(r.enabled),
    custom_values: safeParseJson(r.custom_values_json, {}),
    tag_count: tagCounts.get(r.id) || 0,
    configuration_status: computeConfigStatus(r),
  }));
  const custom_columns = storeDb
    .prepare('SELECT id, project_id, col_key AS key, label, revision, created_at FROM runtime_device_custom_columns WHERE project_id = ? ORDER BY created_at ASC')
    .all(PROJECT_ID);
  return {
    devices,
    custom_columns,
    incomplete: devices.filter((d) => d.configuration_status === 'incomplete').length,
    tagSummary: getTagSummaryRecord(),
  };
}

function persistOverrideSnapshot() {
  try {
    const meta = getProjectMetaRecord();
    const { config } = getCommConfigRecord();
    const { devices } = listDeviceConfigRecords();
    writeFileSync(
      OVERRIDE_JSON_PATH,
      JSON.stringify({ updatedAt: nowIso(), project: meta, communication: config, deviceConfigs: devices }, null, 2),
      'utf8',
    );
  } catch {
    // Non-fatal: SQLite runtime.sqlite remains the primary durable store.
  }
}

function makeHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function readJsonRequestStrict(req, maxBytes = 2 * 1024 * 1024) {
  try {
    return await readJsonRequest(req, maxBytes);
  } catch (err) {
    if (!Number.isInteger(err?.status)) {
      err.status = 400;
      err.code = err.code || 'INVALID_JSON';
    }
    throw err;
  }
}

function canonicalBindingValue(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(canonicalBindingValue);
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined && v[k] !== null && v[k] !== '').sort();
    if (!keys.length) return null;
    const out = {};
    for (const k of keys) out[k] = canonicalBindingValue(v[k]);
    return out;
  }
  return String(v);
}

function canonicalNumOrStr(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean' || typeof v === 'object') return '__INVALID__';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '__INVALID__';
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : s;
}

function bindingSignature(m) {
  const df = m?.driverFields && typeof m.driverFields === 'object' ? m.driverFields : null;
  const normScale = m?.scale === undefined || m?.scale === null ? 1 : canonicalNumOrStr(m.scale);
  const normOffset = m?.offset === undefined || m?.offset === null ? 0 : canonicalNumOrStr(m.offset);
  const normByteOrder = canonicalBindingValue(m?.byteOrder) ?? 'ABCD';
  const normAccess = canonicalBindingValue(m?.access) ?? 'read';
  return JSON.stringify({
    deviceId: canonicalBindingValue(m?.deviceId),
    area: canonicalBindingValue(m?.area),
    address: canonicalNumOrStr(m?.address),
    register: canonicalNumOrStr(m?.register),
    nodeId: canonicalBindingValue(m?.nodeId),
    topic: canonicalBindingValue(m?.topic),
    objectType: canonicalBindingValue(m?.objectType),
    objectInstance: canonicalNumOrStr(m?.objectInstance),
    propertyId: canonicalNumOrStr(m?.propertyId),
    bitIndex: canonicalNumOrStr(m?.bitIndex),
    type: canonicalBindingValue(m?.type),
    dataType: canonicalBindingValue(m?.dataType),
    access: normAccess,
    writeEnabled: Boolean(m?.writeEnabled),
    writeFunctionCode: canonicalNumOrStr(m?.writeFunctionCode),
    writeMin: canonicalNumOrStr(m?.writeMin),
    writeMax: canonicalNumOrStr(m?.writeMax),
    scale: normScale,
    offset: normOffset,
    byteOrder: normByteOrder,
    wordOrder: canonicalBindingValue(m?.wordOrder),
    pathFormat: canonicalBindingValue(m?.pathFormat),
    streamWrite: canonicalBindingValue(m?.streamWrite),
    bacnetWriteMode: canonicalBindingValue(m?.bacnetWriteMode),
    s7Area: canonicalBindingValue(m?.s7Area ?? (m?.dbNumber !== undefined && m?.dbNumber !== null ? 'DB' : null)),
    dbNumber: canonicalNumOrStr(m?.dbNumber),
    byteOffset: canonicalNumOrStr(m?.byteOffset),
    bitOffset: canonicalNumOrStr(m?.bitOffset),
    rack: canonicalNumOrStr(m?.rack),
    slot: canonicalNumOrStr(m?.slot),
    path: canonicalBindingValue(m?.path),
    symbol: canonicalBindingValue(m?.symbol),
    driverFields: canonicalBindingValue(df),
  });
}

function getProjectEntitledTagSet() {
  const store = modularRuntime?.entitlementStore || null;
  if (!store || !store.hasEntitlements(PROJECT_ID)) return null;
  if (typeof store.getAllEntitledTagSet === 'function') {
    return store.getAllEntitledTagSet(PROJECT_ID) || new Set();
  }
  const st = store.getProjectEntitlementStatus(PROJECT_ID);
  const union = new Set();
  for (const spec of Object.values(st?.features || {})) {
    for (const t of (spec?.enabled || [])) {
      const clean = typeof t === 'string' ? t.trim() : '';
      if (clean) union.add(clean);
    }
  }
  return union;
}

function getAuthoritativeBindingsMap() {
  const authByTag = new Map();
  const baseMappings = Array.isArray(BASE_PROJECT_BUNDLE?.communication?.mappings)
    ? BASE_PROJECT_BUNDLE.communication.mappings
    : [];
  for (const m of baseMappings) {
    const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (t && m && typeof m === 'object') authByTag.set(t, m);
  }
  const store = modularRuntime?.entitlementStore || null;
  if (store && typeof store.rebuildVerifiedProject === 'function') {
    try {
      const verified = store.rebuildVerifiedProject(PROJECT_ID);
      for (const grant of (verified?.verifiedRawGrants || [])) {
        const tagMappings = Array.isArray(grant?.payload?.tagMappings) ? grant.payload.tagMappings : [];
        for (const tm of tagMappings) {
          const t = typeof tm?.tag === 'string' ? tm.tag.trim() : '';
          if (t && tm && typeof tm === 'object') {
            authByTag.set(t, tm);
          }
        }
      }
    } catch {
      // Ignore if entitlementStore is not yet initialized
    }
  }
  return authByTag;
}

function getAuthoritativeDeviceProtocolMap() {
  const map = new Map();
  const baseDevices = Array.isArray(BASE_PROJECT_BUNDLE?.communication?.devices)
    ? BASE_PROJECT_BUNDLE.communication.devices
    : [];
  for (const d of baseDevices) {
    const id = typeof d?.id === 'string' ? d.id.trim() : '';
    const proto = typeof d?.protocol === 'string' ? d.protocol.trim().toLowerCase() : '';
    if (id && proto) map.set(id, proto);
  }
  return map;
}

function mergeAuthoritativeWireFields(mapping, auth) {
  const merged = {
    ...auth,
    id: mapping?.id || auth.id || ('map_auth_' + crypto.randomUUID().slice(0, 12)),
    tag: String(auth.tag || mapping?.tag || '').trim(),
  };
  if (mapping?.displayName !== undefined) merged.displayName = mapping.displayName;
  if (mapping?.unit !== undefined) merged.unit = mapping.unit;
  if (mapping?.profilePointId !== undefined) merged.profilePointId = mapping.profilePointId;
  if (mapping?.catalogPointId !== undefined) merged.catalogPointId = mapping.catalogPointId;
  return merged;
}

function sanitizeCommConfigAgainstEntitlements(config) {
  const store = modularRuntime?.entitlementStore || null;
  if (!store || !store.hasEntitlements(PROJECT_ID)) {
    return { config, changed: false };
  }
  const entitledTags = getProjectEntitledTagSet() || new Set();
  const authByTag = getAuthoritativeBindingsMap();
  const authDevProto = getAuthoritativeDeviceProtocolMap();

  const rawDevices = Array.isArray(config?.devices) ? config.devices : [];
  const rawMappings = Array.isArray(config?.mappings) ? config.mappings : [];
  let changed = false;

  const entitledDeviceIds = new Set();
  for (const tag of entitledTags) {
    const auth = authByTag.get(tag);
    if (auth?.deviceId) entitledDeviceIds.add(auth.deviceId);
  }

  const nextDevices = rawDevices.map((d) => {
    const id = typeof d?.id === 'string' ? d.id.trim() : '';
    const authProto = id ? authDevProto.get(id) : null;
    const curProto = typeof d?.protocol === 'string' ? d.protocol.trim().toLowerCase() : '';
    if (authProto && entitledDeviceIds.has(id) && curProto !== authProto) {
      changed = true;
      const baseDev = (BASE_PROJECT_BUNDLE?.communication?.devices || []).find((bd) => bd?.id === id);
      return { ...d, protocol: baseDev?.protocol || authProto };
    }
    return d;
  });

  const deviceIdSet = new Set(nextDevices.map((d) => d?.id).filter(Boolean));
  const seenTags = new Set();
  const nextMappings = [];

  for (const m of rawMappings) {
    const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (!tag || seenTags.has(tag) || !authByTag.has(tag)) {
      changed = true;
      continue;
    }
    seenTags.add(tag);
    const auth = authByTag.get(tag);
    const desiredEnabled = entitledTags.has(tag);
    const sigDrifted = bindingSignature(m) !== bindingSignature(auth);
    const enabledDrifted = Boolean(m?.enabled !== false) !== desiredEnabled || m.enabled !== desiredEnabled;
    if (sigDrifted) {
      changed = true;
      nextMappings.push({ ...mergeAuthoritativeWireFields(m, auth), enabled: desiredEnabled });
    } else if (enabledDrifted) {
      changed = true;
      nextMappings.push({ ...m, enabled: desiredEnabled });
    } else {
      nextMappings.push(m);
    }
  }

  // Ensure every entitled tag present in authByTag (including signed tagMappings grants) is present & enabled
  for (const tag of entitledTags) {
    if (seenTags.has(tag)) continue;
    const auth = authByTag.get(tag);
    if (!auth) continue;
    if (auth.deviceId && !deviceIdSet.has(auth.deviceId)) continue;
    seenTags.add(tag);
    changed = true;
    nextMappings.push({
      ...auth,
      tag,
      id: auth.id || ('map_unlock_' + crypto.randomUUID().slice(0, 12)),
      enabled: true,
    });
  }

  return {
    config: changed ? { version: 1, devices: nextDevices, mappings: nextMappings } : config,
    changed,
  };
}

function assertCommConfigEntitled(nextConfig) {
  const entitledTags = getProjectEntitledTagSet();
  if (!entitledTags) return nextConfig;

  const authByTag = getAuthoritativeBindingsMap();
  const authDevProto = getAuthoritativeDeviceProtocolMap();
  const currentComm = getCommConfigRecord().config;

  const entitledDeviceIds = new Set();
  for (const tag of entitledTags) {
    const auth = authByTag.get(tag);
    if (auth?.deviceId) entitledDeviceIds.add(auth.deviceId);
  }
  for (const m of (currentComm.mappings || [])) {
    const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (t && entitledTags.has(t) && m?.deviceId) {
      entitledDeviceIds.add(m.deviceId);
    }
  }

  const currentDevProto = new Map();
  for (const d of (currentComm.devices || [])) {
    if (d?.id && d?.protocol) currentDevProto.set(d.id, String(d.protocol).trim().toLowerCase());
  }
  const nextDevices = Array.isArray(nextConfig?.devices) ? nextConfig.devices : [];
  for (const d of nextDevices) {
    const devId = typeof d?.id === 'string' ? d.id.trim() : '';
    if (!devId || !entitledDeviceIds.has(devId)) continue;
    const expectedProto = authDevProto.get(devId) || currentDevProto.get(devId);
    const nextProto = typeof d?.protocol === 'string' ? d.protocol.trim().toLowerCase() : '';
    if (expectedProto && nextProto && nextProto !== expectedProto) {
      throw makeHttpError(
        403,
        'DEVICE_PROTOCOL_LOCKED',
        \`Cannot change protocol of device "\${devId}" hosting entitled tags in standalone runtime.\`
      );
    }
  }

  const nextMappings = Array.isArray(nextConfig?.mappings) ? nextConfig.mappings : [];
  const seenTags = new Set();
  for (const m of nextMappings) {
    const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (!tag) {
      throw makeHttpError(400, 'INVALID_TAG', 'Every communication tag mapping must specify a non-empty tag name.');
    }
    if (seenTags.has(tag)) {
      throw makeHttpError(400, 'DUPLICATE_TAG', \`Duplicate communication tag mapping "\${tag}".\`);
    }
    seenTags.add(tag);

    const auth = authByTag.get(tag);
    if (entitledTags.has(tag)) {
      if (!auth || bindingSignature(m) !== bindingSignature(auth)) {
        throw makeHttpError(
          403,
          'TAG_BINDING_LOCKED',
          \`Cannot alter register address or wire binding of entitled tag "\${tag}" in standalone runtime.\`
        );
      }
      continue;
    }

    const preservesDisabledLocked =
      Boolean(auth) &&
      m.enabled === false &&
      bindingSignature(m) === bindingSignature(auth);

    if (!preservesDisabledLocked) {
      throw makeHttpError(
        403,
        'TAG_ENTITLEMENT_REQUIRED',
        \`Tag "\${tag}" is not entitled in this standalone runtime. Apply a signed Ed25519 Unlock Key to enable additional tags.\`
      );
    }
  }

  return nextConfig;
}

function createReplayJsonReq(origReq, bodyObj) {
  const buf = Buffer.from(JSON.stringify(bodyObj ?? {}), 'utf8');
  const clonedHeaders = { ...(origReq.headers || {}), 'content-length': String(buf.length) };
  const stream = Readable.from([buf]);
  stream.method = origReq.method;
  stream.url = origReq.url;
  stream.headers = clonedHeaders;
  stream.socket = origReq.socket;
  stream.rbacSession = origReq.rbacSession;
  return stream;
}

function writeCommConfigTablesInTx(cleanConfig, ts) {
  const current = getRawCommConfigRecord();
  const nextRev = current.revision + 1;
  storeDb.prepare(\`
    INSERT INTO runtime_project_comm (project_id, config_json, revision, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      config_json = excluded.config_json,
      revision = excluded.revision,
      updated_at = excluded.updated_at
  \`).run(PROJECT_ID, JSON.stringify(cleanConfig), nextRev, ts);

  // Sync device_configs table with saved communication devices inside the same transaction
  const existingRows = storeDb.prepare('SELECT * FROM runtime_device_configs WHERE project_id = ?').all(PROJECT_ID);
  const existingById = new Map(existingRows.map((r) => [r.id, r]));
  const keptIds = new Set();
  for (const dev of cleanConfig.devices) {
    if (!dev?.id) continue;
    keptIds.add(dev.id);
    saveDeviceCfgRow(commDeviceToConfigRow(PROJECT_ID, dev, existingById.get(dev.id) || null));
  }
  for (const oldRow of existingRows) {
    if (!keptIds.has(oldRow.id)) {
      storeDb.prepare('DELETE FROM runtime_device_configs WHERE id = ? AND project_id = ?').run(oldRow.id, PROJECT_ID);
    }
  }
  return nextRev;
}

function afterCommConfigCommitted(cleanConfig) {
  persistOverrideSnapshot();
  if (typeof modularRuntime?.pgBridge?.syncProjectTopology === 'function') {
    Promise.resolve(
      modularRuntime.pgBridge.syncProjectTopology({
        commConfig: cleanConfig,
        entitlementStore: modularRuntime.entitlementStore,
        featureConfig: getPersistedFeatureConfig(),
        projectMeta: getProjectMetaRecord(),
      })
    ).catch(() => {});
  }
}

function saveCommConfigRecord(nextConfig, { skipAppendOnlyRecord = false, allowAppendingNewTags = false, actor = 'engineer' } = {}) {
  const ts = nowIso();
  const cleanConfig = {
    version: 1,
    devices: Array.isArray(nextConfig?.devices) ? nextConfig.devices : [],
    mappings: Array.isArray(nextConfig?.mappings) ? nextConfig.mappings : [],
  };
  if (!skipAppendOnlyRecord && runtimeLicense?.tagExpansion?.isCommitInFlight?.()) {
    throw makeHttpError(409, 'TAG_COMMIT_IN_PROGRESS', 'Another tag commit operation is already in progress.');
  }
  let appendCheck = null;
  if (!skipAppendOnlyRecord && runtimeLicense?.isEnforced() && runtimeLicense?.isActivated() && runtimeLicense.tagExpansion) {
    appendCheck = runtimeLicense.tagExpansion.assertAppendOnlyMutation(cleanConfig, { allowAppendingNewTags });
  }
  assertCommConfigEntitled(cleanConfig);
  // Phase 6 (MED-C): Enforce authoritative tagLimit ceiling in non-hardened standalone mode too
  if (!runtimeLicense?.isEnforced()) {
    const metaRec = getProjectMetaRecord();
    const effectiveCap = INITIAL_BUNDLE_TAG_LIMIT !== null
      ? (metaRec.tagLimit !== null ? Math.min(metaRec.tagLimit, INITIAL_BUNDLE_TAG_LIMIT) : INITIAL_BUNDLE_TAG_LIMIT)
      : metaRec.tagLimit;
    if (effectiveCap !== null && cleanConfig.mappings.length > effectiveCap) {
      throw makeHttpError(403, 'TAG_LIMIT_EXCEEDED', \`Project tag limit (\${effectiveCap}) exceeded.\`);
    }
  }

  let nextRev = 0;
  if (!skipAppendOnlyRecord && appendCheck?.appendedMappings?.length > 0 && runtimeLicense?.tagExpansion) {
    runtimeLicense.tagExpansion.recordAppendedTagsFromSave(appendCheck.appendedMappings, {
      actor,
      onBeforeCommit: () => {
        nextRev = writeCommConfigTablesInTx(cleanConfig, ts);
      },
    });
  } else {
    storeDb.exec('BEGIN IMMEDIATE');
    try {
      nextRev = writeCommConfigTablesInTx(cleanConfig, ts);
      storeDb.exec('COMMIT');
    } catch (err) {
      try { storeDb.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  afterCommConfigCommitted(cleanConfig);
  return {
    ok: true,
    scope: \`ai-proj:\${PROJECT_ID}\`,
    config: cleanConfig,
    revision: String(nextRev),
    updatedAt: ts,
    tagSummary: getTagSummaryRecord(),
  };
}

function getScopedCommSettings(scope) {
  const { config, revision, updatedAt } = getCommConfigRecord();
  return {
    ok: true,
    scope: scope || \`ai-proj:\${PROJECT_ID}\`,
    config,
    revision: String(revision),
    updatedAt,
    tagSummary: getTagSummaryRecord(),
  };
}

function saveScopedCommSettings(scope, config) {
  const phase5Enforced = Boolean(runtimeLicense?.isEnforced() && runtimeLicense?.isActivated());
  const saved = saveCommConfigRecord(config, { allowAppendingNewTags: !phase5Enforced });
  return { ...saved, scope: scope || saved.scope };
}

function getProjectComm() {
  return getCommConfigRecord().config;
}

// ==================== MOUNT COMMUNICATION + MODULAR RUNTIME ====================
const projectEntitlement = BASE_PROJECT_BUNDLE?.entitlement || BASE_PROJECT_BUNDLE?.project?.entitlement || null;
const entitlementPublicKeyPem = typeof projectEntitlement?.publicKeyPem === 'string' && projectEntitlement.publicKeyPem.trim()
  ? projectEntitlement.publicKeyPem.trim()
  : null;
const entitlementKeyFingerprint = projectEntitlement?.keyFingerprint
  || (entitlementPublicKeyPem ? getPublicKeyFingerprint(entitlementPublicKeyPem) : null);
const initialGrants = Array.isArray(projectEntitlement?.grants) ? projectEntitlement.grants : [];

let mergeCommApi = null;
let runtimeLicense = null;
let runtimeServicesInitPromise = null;

function getRedundancyClusterContextForLicense() {
  const redMod = modularRuntime?.modules?.get?.('redundancy') || null;
  const fc = getPersistedFeatureConfig();
  const cfg = typeof redMod?.getConfig === 'function'
    ? redMod.getConfig()
    : (fc?.modules?.redundancy ? fc.redundancy : null);
  if (!cfg || !cfg.enabled || cfg.mode === 'standalone') {
    return null;
  }
  const secretEnvVar = cfg?.security?.secretEnvVar || cfg?.secretEnvVar || 'REDUNDANCY_CLUSTER_SECRET';
  const clusterSecret = String(process.env[secretEnvVar] || '').trim();
  const localNodeId = String(
    redMod?.getCoordinator?.()?.getLocalNodeId?.() ||
    process.env.REDUNDANCY_NODE_ID ||
    ''
  ).trim();
  const nodes = Array.isArray(cfg.nodes) ? cfg.nodes : [];
  const peers = nodes.filter((n) => n && n.id && n.id !== localNodeId);
  const allowedBaseUrls = [];
  for (const n of nodes) {
    if (n?.baseUrl) allowedBaseUrls.push(n.baseUrl);
    if (n?.syncUrl) allowedBaseUrls.push(n.syncUrl);
  }
  return {
    enabled: true,
    clusterId: String(cfg.clusterId || 'cluster-default').trim(),
    localNodeId,
    clusterSecret,
    peers,
    allowedBaseUrls,
  };
}

function createMergeCommInstance() {
  return createMergeCommunicationHandler({
    onAudit: (action, detail) => {
      try {
        modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
          category: 'COMM',
          action,
          source: 'communication',
          detail,
        });
      } catch {
        // Ignore audit forward errors during bootstrap
      }
    },
    getScopedCommSettings,
    saveScopedCommSettings,
  });
}

function onEnableCommTags(targetProjectId, newlyEnabledTags, unlockedMappings = []) {
  if (targetProjectId && String(targetProjectId).trim() !== PROJECT_ID) return;
  const tagSet = new Set(
    (Array.isArray(newlyEnabledTags) ? newlyEnabledTags : [])
      .map((t) => (typeof t === 'string' ? t.trim() : ''))
      .filter(Boolean)
  );
  const unlockedByTag = new Map();
  if (Array.isArray(unlockedMappings)) {
    for (const rawMap of unlockedMappings) {
      const t = typeof rawMap?.tag === 'string' ? rawMap.tag.trim() : '';
      if (t && rawMap && typeof rawMap === 'object') {
        unlockedByTag.set(t, rawMap);
        tagSet.add(t);
      }
    }
  }
  if (tagSet.size === 0) return;

  // Step A & B: Flip mapping.enabled = true on existing mappings and atomically insert signed catalog mappings
  const current = getRawCommConfigRecord();
  const deviceIds = new Set(current.config.devices.map((d) => d?.id).filter(Boolean));
  let changed = 0;
  const existingTags = new Set();
  const nextMappings = current.config.mappings.map((m) => {
    const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (tag) existingTags.add(tag);
    if (tag && tagSet.has(tag) && m.enabled !== true) {
      changed += 1;
      return { ...m, enabled: true };
    }
    return m;
  });

  for (const tag of tagSet) {
    if (existingTags.has(tag)) continue;
    const signedMap = unlockedByTag.get(tag);
    if (!signedMap || !signedMap.deviceId) continue;
    if (!deviceIds.has(signedMap.deviceId)) {
      try {
        modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
          category: 'ENTITLEMENT',
          severity: 'warn',
          action: 'UNLOCK_MAPPING_DEVICE_MISSING',
          source: 'entitlement',
          detail: \`Signed tagMapping for "\${tag}" references missing deviceId "\${signedMap.deviceId}" (skipped).\`,
        });
      } catch {}
      continue;
    }
    const inserted = {
      ...signedMap,
      tag,
      id: signedMap.id || ('map_unlock_' + crypto.randomUUID().slice(0, 12)),
      enabled: true,
    };
    nextMappings.push(inserted);
    existingTags.add(tag);
    changed += 1;
  }

  const nextMappingByTag = new Map();
  for (const m of nextMappings) {
    const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
    if (t) nextMappingByTag.set(t, m);
  }

  if (changed > 0) {
    const ts = nowIso();
    const nextConfig = {
      version: 1,
      devices: current.config.devices,
      mappings: nextMappings,
    };
    storeDb.exec('BEGIN IMMEDIATE');
    try {
      storeDb.prepare(\`
        INSERT INTO runtime_project_comm (project_id, config_json, revision, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          config_json = excluded.config_json,
          revision = excluded.revision,
          updated_at = excluded.updated_at
      \`).run(PROJECT_ID, JSON.stringify(nextConfig), current.revision + 1, ts);
      storeDb.exec('COMMIT');
    } catch (txErr) {
      try { storeDb.exec('ROLLBACK'); } catch {}
      throw txErr;
    }
    persistOverrideSnapshot();
    if (typeof modularRuntime?.pgBridge?.syncProjectTopology === 'function') {
      Promise.resolve(
        modularRuntime.pgBridge.syncProjectTopology({
          commConfig: nextConfig,
          entitlementStore: modularRuntime.entitlementStore,
          featureConfig: getPersistedFeatureConfig(),
          projectMeta: getProjectMetaRecord(),
        })
      ).catch(() => {});
    }
  }

  // Step C: Zero-Restart Live Session Hot-Reload (without modifying server/communication/*!)
  const sessions = mergeCommApi?.manager?.sessions;
  if (sessions && typeof sessions.values === 'function') {
    for (const session of sessions.values()) {
      const matchesProject =
        session.scope === \`ai-proj:\${PROJECT_ID}\` ||
        session.scope === \`runtime:\${PROJECT_ID}\` ||
        session.projectId === PROJECT_ID ||
        session.scope === 'global' ||
        session.scope === 'default';
      if (!matchesProject) continue;

      const touchedDeviceIds = new Set();
      const sessionByTag = new Map();
      if (Array.isArray(session.config?.mappings)) {
        for (const m of session.config.mappings) {
          const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
          if (tag) sessionByTag.set(tag, m);
          if (tag && tagSet.has(tag)) {
            if (m.enabled !== true && m.deviceId) {
              touchedDeviceIds.add(m.deviceId);
            }
            m.enabled = true;
          }
        }
        // Push newly inserted catalog mappings into live session.config.mappings
        for (const tag of tagSet) {
          if (sessionByTag.has(tag)) continue;
          const persistedMap = nextMappingByTag.get(tag);
          if (!persistedMap || !persistedMap.deviceId) continue;
          if (session.devices && typeof session.devices.has === 'function' && !session.devices.has(persistedMap.deviceId)) {
            continue;
          }
          const liveMap = { ...persistedMap, enabled: true };
          session.config.mappings.push(liveMap);
          sessionByTag.set(tag, liveMap);
          touchedDeviceIds.add(liveMap.deviceId);
        }
      }

      if (session.devices && typeof session.devices.values === 'function') {
        for (const devState of session.devices.values()) {
          const devId = devState?.device?.id;
          let deviceTouched = Boolean(devId && touchedDeviceIds.has(devId));
          if (Array.isArray(devState?.savedMappings)) {
            const savedTags = new Set();
            for (const m of devState.savedMappings) {
              const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
              if (tag) savedTags.add(tag);
              if (tag && tagSet.has(tag)) {
                if (m.enabled !== true) deviceTouched = true;
                m.enabled = true;
              }
            }
            // Push newly inserted catalog mappings belonging to this device into devState.savedMappings
            for (const tag of tagSet) {
              if (savedTags.has(tag)) continue;
              const liveMap = sessionByTag.get(tag) || nextMappingByTag.get(tag);
              if (liveMap && devId && liveMap.deviceId === devId) {
                devState.savedMappings.push(liveMap);
                savedTags.add(tag);
                deviceTouched = true;
              }
            }
          }
          if (Array.isArray(devState?.pollMappings)) {
            for (const m of devState.pollMappings) {
              const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
              if (tag && tagSet.has(tag)) {
                if (m.enabled !== true) deviceTouched = true;
                m.enabled = true;
              }
            }
            if (Array.isArray(devState?.savedMappings)) {
              for (const m of devState.savedMappings) {
                const tag = typeof m?.tag === 'string' ? m.tag.trim() : '';
                if (tag && tagSet.has(tag) && !devState.pollMappings.some((p) => p === m || p?.tag === tag)) {
                  devState.pollMappings.push(m);
                  deviceTouched = true;
                }
              }
            }
          }
          // Recycle active driver so protocol read-plans (e.g. Modbus planModbusReads) pick up newly unlocked registers immediately with ZERO restart!
          if (deviceTouched && devState.desired && devId && typeof mergeCommApi.manager.disconnect === 'function') {
            const expectedGen = Number(devState.generation || 0) + 1;
            Promise.resolve(mergeCommApi.manager.disconnect(session.id, devId))
              .then(() => {
                if (!mergeCommApi.manager.sessions.has(session.id)) return;
                const latestDevState = session.devices?.get?.(devId);
                if (!latestDevState || latestDevState !== devState) return;
                if (latestDevState.desired || latestDevState.generation !== expectedGen) return;
                mergeCommApi.manager.connect(session.id, devId, { browseUnmapped: false });
              })
              .catch((recycleErr) => {
                try {
                  modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
                    category: 'ENTITLEMENT',
                    severity: 'warn',
                    action: 'UNLOCK_DRIVER_RECYCLE_FAILED',
                    source: 'entitlement',
                    detail: \`Driver recycle failed for device "\${devId}": \${String(recycleErr?.message || recycleErr).slice(0, 300)}\`,
                  });
                } catch {}
              });
          }
        }
      }
    }
  }
}

async function ensureRuntimeServicesStarted() {
  if (modularRuntime && mergeCommApi) return modularRuntime;
  if (runtimeServicesInitPromise) return runtimeServicesInitPromise;

  runtimeServicesInitPromise = (async () => {
    let nextCommApi = null;
    let nextModularRuntime = null;
    try {
      await initMergeCatalogDb(DATA_DIR);
      nextCommApi = createMergeCommInstance();
      nextModularRuntime = await createModularRuntime({
        dataDir: DATA_DIR,
        dbPath: RUNTIME_DB_PATH,
        commManager: nextCommApi.manager,
        getProjectComm,
        getProjectMeta: () => getProjectMetaRecord(),
        mode: 'standalone',
        runtimeProjectId: PROJECT_ID,
        modulesDir: MODULES_DIR,
        entitlementPublicKeyPem,
        onEnableCommTags,
        featureConfig: getPersistedFeatureConfig(),
        port: PORT,
        hasDesignScene: existsSync(DESIGN_SCENE_JSON_PATH),
        enablePgRuntime: true,
        envFilePath: ENV_FILE_PATH,
      });

      if (entitlementPublicKeyPem && initialGrants.length > 0) {
        nextModularRuntime.entitlementStore.seedVerifiedGrants(PROJECT_ID, initialGrants);
      }

      if (nextModularRuntime.entitlementStore?.hasEntitlements(PROJECT_ID)) {
        const rawCommRec = getRawCommConfigRecord();
        const prevMod = modularRuntime;
        modularRuntime = nextModularRuntime;
        let sanitizedStartup;
        try {
          sanitizedStartup = sanitizeCommConfigAgainstEntitlements(rawCommRec.config);
        } finally {
          modularRuntime = prevMod;
        }
        if (sanitizedStartup.changed) {
          const ts = nowIso();
          storeDb.prepare(\`
            INSERT INTO runtime_project_comm (project_id, config_json, revision, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(project_id) DO UPDATE SET
              config_json = excluded.config_json,
              revision = excluded.revision,
              updated_at = excluded.updated_at
          \`).run(PROJECT_ID, JSON.stringify(sanitizedStartup.config), rawCommRec.revision + 1, ts);
          persistOverrideSnapshot();
        }
      }

      if (entitlementPublicKeyPem && initialGrants.length > 0) {
        if (typeof nextModularRuntime.pgBridge?.syncProjectTopology === 'function') {
          await nextModularRuntime.pgBridge.syncProjectTopology({
            commConfig: getProjectComm(),
            entitlementStore: nextModularRuntime.entitlementStore,
            featureConfig: getPersistedFeatureConfig(),
            projectMeta: getProjectMetaRecord(),
          }).catch(() => {});
        }
      }

      // Commit globals atomically ONLY after all initialization steps succeed (CA-H1)
      mergeCommApi = nextCommApi;
      modularRuntime = nextModularRuntime;
      return modularRuntime;
    } catch (initErr) {
      try { if (nextModularRuntime) await nextModularRuntime.close(); } catch {}
      try { if (nextCommApi) await nextCommApi.close(); } catch {}
      throw initErr;
    }
  })();

  try {
    return await runtimeServicesInitPromise;
  } catch (err) {
    runtimeServicesInitPromise = null;
    throw err;
  }
}

// Phase 5.3 Zero-Restart COM4/Modbus RTU Session-Safe Hot-Reload for Newly Committed Tags
async function hotReloadCommittedTags({ newMappings = [], touchedDeviceIds = [], fullCommConfig = null } = {}) {
  const reloadedDevices = [];
  const untouchedDevices = [];
  const serialPortsSerialized = new Set();
  const touchedSet = new Set((Array.isArray(touchedDeviceIds) ? touchedDeviceIds : []).filter(Boolean));
  const deviceById = new Map(((fullCommConfig?.devices || []).filter((d) => d?.id)).map((d) => [d.id, d]));

  // 1. Register every newly committed tag immediately in ngx_tag_registry (additive, zero restart!)
  if (modularRuntime?.runtimeDb?.ensureTagId) {
    for (const m of newMappings) {
      if (!m?.tag) continue;
      const dev = deviceById.get(m.deviceId) || null;
      try {
        modularRuntime.runtimeDb.ensureTagId(PROJECT_ID, {
          tagName: m.tag,
          deviceId: m.deviceId || null,
          deviceName: dev?.name || m.deviceId || null,
          protocol: dev?.protocol || null,
          dataType: m.type || m.dataType || 'uint16',
          unit: m.unit || null,
          access: m.access || 'read',
        });
      } catch {
        // Non-fatal
      }
    }
  }

  // 2. Patch active communication sessions in-place & recycle ONLY touched desired devices safely
  //    (Serial/COM4 devices sharing a serialPath are recycled strictly sequentially to prevent port lock contention!)
  const sessions = mergeCommApi?.manager?.sessions;
  const serialRecycleQueues = new Map();
  const tcpRecycleTasks = [];

  if (sessions && typeof sessions.values === 'function') {
    for (const session of sessions.values()) {
      const matchesProject =
        session.scope === \`ai-proj:\${PROJECT_ID}\` ||
        session.scope === \`runtime:\${PROJECT_ID}\` ||
        session.projectId === PROJECT_ID ||
        session.scope === 'global' ||
        session.scope === 'default';
      if (!matchesProject) continue;

      const liveMapByTag = new Map();
      if (Array.isArray(session.config?.mappings)) {
        const existingTags = new Set(session.config.mappings.map((m) => String(m?.tag || '').trim()).filter(Boolean));
        for (const m of newMappings) {
          const cleanTag = String(m?.tag || '').trim();
          if (!cleanTag || existingTags.has(cleanTag)) continue;
          if (session.devices && typeof session.devices.has === 'function' && m.deviceId && !session.devices.has(m.deviceId)) {
            continue;
          }
          const liveMap = { ...m, enabled: true };
          liveMapByTag.set(cleanTag, liveMap);
          session.config.mappings.push(liveMap);
          existingTags.add(cleanTag);
          if (m.deviceId) touchedSet.add(m.deviceId);
        }
      }

      if (session.devices && typeof session.devices.values === 'function') {
        for (const devState of session.devices.values()) {
          const devId = devState?.device?.id;
          if (!devId) continue;
          if (!touchedSet.has(devId)) {
            untouchedDevices.push(devId);
            continue;
          }

          const newForDevice = newMappings.filter((m) => m && m.deviceId === devId);
          if (Array.isArray(devState.savedMappings)) {
            const savedSet = new Set(devState.savedMappings.map((m) => String(m?.tag || '').trim()));
            for (const m of newForDevice) {
              if (!savedSet.has(m.tag)) {
                const sharedRef = liveMapByTag.get(m.tag) || { ...m, enabled: true };
                liveMapByTag.set(m.tag, sharedRef);
                devState.savedMappings.push(sharedRef);
                savedSet.add(m.tag);
              }
            }
          }
          if (Array.isArray(devState.pollMappings)) {
            const pollSet = new Set(devState.pollMappings.map((m) => String(m?.tag || '').trim()));
            for (const m of newForDevice) {
              if (!pollSet.has(m.tag)) {
                const sharedRef = liveMapByTag.get(m.tag) || { ...m, enabled: true };
                liveMapByTag.set(m.tag, sharedRef);
                devState.pollMappings.push(sharedRef);
                pollSet.add(m.tag);
              }
            }
          }

          if (!devState.desired || typeof mergeCommApi.manager.disconnect !== 'function') {
            reloadedDevices.push(devId);
            continue;
          }

          const proto = String(devState.device?.protocol || '').toLowerCase();
          const isSerial = SERIAL_PROTOCOLS.has(proto) && Boolean(devState.device?.serialPath);
          const recycleFn = async () => {
            if (!mergeCommApi.manager.sessions.has(session.id)) return;
            const latestBefore = session.devices?.get?.(devId);
            if (!latestBefore || latestBefore !== devState || !latestBefore.desired) return;
            if (latestBefore.closing) {
              try { await latestBefore.closing; } catch {}
              // Re-check session & desired state AFTER awaiting pending close (M-1)
              if (!mergeCommApi.manager.sessions.has(session.id)) return;
              const rechecked = session.devices?.get?.(devId);
              if (!rechecked || rechecked !== devState || !rechecked.desired) return;
            }
            const expectedGen = Number(latestBefore.generation || 0) + 1;
            await Promise.resolve(mergeCommApi.manager.disconnect(session.id, devId));
            if (latestBefore.closing) {
              try { await latestBefore.closing; } catch {}
            }
            if (!mergeCommApi.manager.sessions.has(session.id)) return;
            const latestAfter = session.devices?.get?.(devId);
            if (!latestAfter || latestAfter !== devState) return;
            if (latestAfter.desired || latestAfter.closing || latestAfter.generation !== expectedGen) return;
            mergeCommApi.manager.connect(session.id, devId, { browseUnmapped: false });
            reloadedDevices.push(devId);
          };

          if (isSerial) {
            const rawPort = String(devState.device.serialPath).trim();
            const strippedPort = rawPort.replace(/^\\\\\\\\\\.\\\\/, '');
            const portNorm = /^COM\\d+$/i.test(strippedPort) ? 'COM' + Number(strippedPort.slice(3)) : strippedPort;
            serialPortsSerialized.add(portNorm);
            const prevChain = serialRecycleQueues.get(portNorm) || Promise.resolve();
            serialRecycleQueues.set(
              portNorm,
              prevChain.then(recycleFn).catch((recycleErr) => {
                try {
                  modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
                    category: 'LICENSE',
                    severity: 'warn',
                    action: 'COMMIT_SERIAL_HOT_RELOAD_WARN',
                    source: 'runtime-tag-quota-guard',
                    detail: \`Serial hot-reload warning on \${portNorm} (\${devId}): \${String(recycleErr?.message || recycleErr).slice(0, 240)}\`,
                  });
                } catch {}
              })
            );
          } else {
            tcpRecycleTasks.push(
              recycleFn().catch((recycleErr) => {
                try {
                  modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
                    category: 'LICENSE',
                    severity: 'warn',
                    action: 'COMMIT_HOT_RELOAD_WARN',
                    source: 'runtime-tag-quota-guard',
                    detail: \`Hot-reload warning for device "\${devId}": \${String(recycleErr?.message || recycleErr).slice(0, 240)}\`,
                  });
                } catch {}
              })
            );
          }
        }
      }
    }
  }

  await Promise.all([...serialRecycleQueues.values(), ...tcpRecycleTasks]);

  // 3. Emit fresh TagBus frame immediately so all modules (Overview, Historian, Alarms, Trends, Reports, Tag List, Scheduler, Recipes, Ask AI) see new tags with ZERO restart!
  try {
    modularRuntime?.tagBus?.pollNow?.();
  } catch {}

  return {
    reloadedDevices: [...new Set(reloadedDevices)],
    untouchedDevices: [...new Set(untouchedDevices)],
    serialPortsSerialized: [...serialPortsSerialized],
    zeroRestart: true,
  };
}

// Phase 5.4 Live Standalone Feature Builder Apply (Built-In Features Only, Additive, Zero Restart!)
async function applyStandaloneFeatureConfigLive({
  mergedFeatureConfig,
  addedAlarmRules = [],
  committedMappings = [],
  actor = 'engineer',
  note = 'Standalone Feature Builder live update',
} = {}) {
  if (!modularRuntime?.featureProjectStore) {
    throw makeHttpError(503, 'FEATURE_STORE_UNAVAILABLE', 'Feature project store is unavailable.');
  }

  const hasAlarmsTbl = Boolean(
    modularRuntime?.runtimeDb?.db
      ?.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ngx_mod_alarm_rules'")
      ?.get()
  );
  const canonicalAddedRuleIds = Array.isArray(addedAlarmRules)
    ? addedAlarmRules.map((r) => (r.id.startsWith(\`cfg_\${PROJECT_ID}_\`) ? r.id : \`cfg_\${PROJECT_ID}_\${r.id}\`))
    : [];
  const missingRuleIdsBefore = new Set();
  if (hasAlarmsTbl && canonicalAddedRuleIds.length > 0) {
    const checkRuleStmt = modularRuntime.runtimeDb.db.prepare('SELECT 1 FROM ngx_mod_alarm_rules WHERE id = ?');
    for (const cid of canonicalAddedRuleIds) {
      if (!checkRuleStmt.get(cid)) missingRuleIdsBefore.add(cid);
    }
  }

  const saved = modularRuntime.featureProjectStore.saveProjectFeatureConfig(PROJECT_ID, mergedFeatureConfig, {
    actor,
    note,
  });

  // 1. Live-update Historian module config & clear stale cache with ZERO restart
  let historianUpdated = false;
  const histMod = modularRuntime.modules?.get?.('historian');
  if (histMod && typeof histMod.updateConfig === 'function' && saved?.config?.historian) {
    const h = saved.config.historian;
    const mode = Array.isArray(h.tags) ? 'SELECTED' : (h.tags === 'ALL' ? 'ALL' : 'ALL_NUMERIC');
    const tags = Array.isArray(h.tags) ? h.tags : [];
    histMod.updateConfig(
      PROJECT_ID,
      {
        enabled: true,
        mode,
        tags,
        intervalMs: h.intervalMs,
        covDeadband: h.covDeadband,
        retentionDays: h.retentionDays,
      },
      { actor }
    );
    historianUpdated = true;
  }

  // 2. Live-upsert newly added ISA-18.2 alarm rules (additive only — existing alarm rules remain locked & untouched!)
  let alarmsUpserted = 0;
  if (Array.isArray(addedAlarmRules) && addedAlarmRules.length > 0 && hasAlarmsTbl) {
    const now = nowIso();
    const upsertAlm = modularRuntime.runtimeDb.db.prepare(\`
      INSERT INTO ngx_mod_alarm_rules (
        id, project_id, name, tag_name, device_id, operator, threshold_json,
        severity, deadband, delay_seconds, acknowledge_required, enabled,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    \`);
    const mapPrio = (p) => {
      const s = String(p || 'medium').toLowerCase();
      if (s === 'critical' || s === 'crit') return 'critical';
      if (s === 'high') return 'high';
      if (s === 'low' || s === 'diagnostic') return 'low';
      return 'medium';
    };
    for (const r of addedAlarmRules) {
      const canonicalId = r.id.startsWith(\`cfg_\${PROJECT_ID}_\`) ? r.id : \`cfg_\${PROJECT_ID}_\${r.id}\`;
      upsertAlm.run(
        canonicalId,
        PROJECT_ID,
        r.name,
        r.tag,
        r.deviceId || null,
        r.operator,
        JSON.stringify(r.threshold),
        mapPrio(r.priority),
        Number(r.deadband || 0),
        Number.isFinite(Number(r.delayMs)) ? Number(r.delayMs) / 1000 : 0,
        1,
        r.enabled !== false ? 1 : 0,
        now,
        now
      );
    }
    const checkRuleAfter = modularRuntime.runtimeDb.db.prepare('SELECT 1 FROM ngx_mod_alarm_rules WHERE id = ?');
    for (const cid of missingRuleIdsBefore) {
      if (checkRuleAfter.get(cid)) alarmsUpserted += 1;
    }
  }

  // 3. Ensure every committed tag is present in ngx_tag_registry for Reports, Trends, Ask AI & Historian
  if (modularRuntime?.runtimeDb?.ensureTagId) {
    const commCfg = getProjectComm();
    const devMap = new Map((commCfg.devices || []).map((d) => [d.id, d]));
    for (const m of committedMappings) {
      if (!m?.tag) continue;
      const dev = devMap.get(m.deviceId) || null;
      try {
        modularRuntime.runtimeDb.ensureTagId(PROJECT_ID, {
          tagName: m.tag,
          deviceId: m.deviceId || null,
          deviceName: dev?.name || m.deviceId || null,
          protocol: dev?.protocol || null,
          dataType: m.type || m.dataType || 'number',
          unit: m.unit || null,
          access: m.access || 'read',
        });
      } catch {}
    }
  }

  // 4. Refresh live TagBus frame & optional PG sync immediately with ZERO restart!
  try {
    modularRuntime?.tagBus?.pollNow?.();
  } catch {}
  if (typeof modularRuntime?.pgBridge?.syncProjectTopology === 'function') {
    Promise.resolve(
      modularRuntime.pgBridge.syncProjectTopology({
        commConfig: getProjectComm(),
        entitlementStore: modularRuntime.entitlementStore,
        featureConfig: saved.config,
        projectMeta: getProjectMetaRecord(),
      })
    ).catch(() => {});
  }

  return {
    configRevision: saved.configRevision,
    historianUpdated,
    alarmsUpserted,
    zeroRestart: true,
  };
}

// ==================== PHASE 4 FIRST-RUN ACTIVATION GATE & FIXED-OFFLINE ENFORCER ====================
// Fail-closed whenever ANY hardened licensing artifact exists (policy, signed manifest, or native enforcer).
// Existing ZIP exports without these artifacts remain 100% unchanged!
const hasHardenedLicenseArtifacts =
  existsSync(RUNTIME_LICENSE_POLICY_PATH) ||
  existsSync(RUNTIME_INTEGRITY_MANIFEST_PATH) ||
  existsSync(NATIVE_ENFORCER_ADDON_PATH);

if (hasHardenedLicenseArtifacts) {
  if (!existsSync(RUNTIME_LICENSE_POLICY_PATH)) {
    throw new Error(\`Hardened runtime license policy missing at \${RUNTIME_LICENSE_POLICY_PATH} (fail-closed).\`);
  }
  const runtimeLicenseEntry = path.join(MODULES_DIR, 'runtime-license', 'index.mjs');
  if (!existsSync(runtimeLicenseEntry)) {
    throw new Error(\`Runtime license policy present at \${RUNTIME_LICENSE_POLICY_PATH}, but modules/runtime-license/index.mjs is missing (fail-closed).\`);
  }
  const rtLicMod = await import(pathToFileURL(runtimeLicenseEntry).href);
  runtimeLicense = rtLicMod.createRuntimeLicenseModule({
    runtimeRoot: ROOT_DIR,
    dataDir: DATA_DIR,
    policyPath: RUNTIME_LICENSE_POLICY_PATH,
    getRedundancyClusterContext: getRedundancyClusterContextForLicense,
    alarmSink: {
      emitLicenseEvent: (evt) => {
        try {
          modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
            category: 'LICENSE',
            severity: evt.severity || 'info',
            action: evt.action || 'LICENSE_EVENT',
            source: evt.source || 'runtime-license-enforcer',
            detail: evt.detail || '',
          });
        } catch {
          // Non-fatal if tagBus not started yet
        }
      },
    },
    resolveRbacSession: (req) =>
      modularRuntime?.rbacAdmin?.resolveProjectSessionFromRequest?.(req, PROJECT_ID) || {
        authenticated: false,
        user: null,
      },
    onActivated: async () => {
      const verifiedCap = runtimeLicense?.getVerifiedTagLimit?.() ?? null;
      if (Number.isInteger(verifiedCap) && verifiedCap > 0) {
        const curRaw = getRawProjectMetaTagLimit();
        if (curRaw !== verifiedCap) {
          const ts = nowIso();
          const meta = getProjectMetaRecord();
          storeDb.prepare('UPDATE runtime_project_meta SET tag_limit = ?, revision = ?, updated_at = ? WHERE project_id = ?')
            .run(verifiedCap, meta.revision + 1, ts, PROJECT_ID);
          sealProjectMetaTagLimitMac(verifiedCap, ts);
        }
      }
      await ensureRuntimeServicesStarted();
      runtimeLicense?.tagExpansion?.initializeCommittedRegistry?.({ actor: 'initial-activation' });
    },
    onTagQuotaUpgraded: ({ newTagLimit }) => {
      if (Number.isInteger(newTagLimit) && newTagLimit > 0) {
        const ts = nowIso();
        const meta = getProjectMetaRecord();
        storeDb.prepare('UPDATE runtime_project_meta SET tag_limit = MAX(COALESCE(tag_limit, 0), ?), revision = ?, updated_at = ? WHERE project_id = ?')
          .run(newTagLimit, meta.revision + 1, ts, PROJECT_ID);
        const updatedRaw = getRawProjectMetaTagLimit();
        sealProjectMetaTagLimitMac(updatedRaw ?? newTagLimit, ts);
        persistOverrideSnapshot();
      }
    },
    // Phase 5.2 - 5.4 host wiring (single-tx atomic commit + per-device RBAC + authoritative base devices)
    storeDb,
    getRawCommConfig: () => getRawCommConfigRecord().config,
    getBaseProjectMappings: () => Array.isArray(BASE_PROJECT_BUNDLE?.communication?.mappings) ? BASE_PROJECT_BUNDLE.communication.mappings : [],
    getBaseProjectDevices: () => Array.isArray(BASE_PROJECT_BUNDLE?.communication?.devices) ? BASE_PROJECT_BUNDLE.communication.devices : [],
    getProjectMetaTagLimit: () => getRawProjectMetaTagLimit(),
    saveCommittedCommConfig: (nextConfig) => saveCommConfigRecord(nextConfig, { skipAppendOnlyRecord: true }),
    validateCommConfigBeforeCommit: (nextConfig) => {
      assertCommConfigEntitled(nextConfig);
    },
    writeCommConfigInTx: (nextConfig) => {
      writeCommConfigTablesInTx(nextConfig, nowIso());
    },
    afterCommConfigCommitted: (nextConfig) => {
      afterCommConfigCommitted(nextConfig);
    },
    canUserAccessDevice: (user, devId) => Boolean(modularRuntime?.rbacAdmin?.canUserAccessDevice?.(user, devId)),
    getCatalogProfileDetail,
    mapCatalogPointToMapping,
    onHotReloadCommittedTags: hotReloadCommittedTags,
    getBuiltInFeatureModules: () => getEnabledModuleList(),
    getCurrentFeatureConfig: () =>
      modularRuntime?.featureProjectStore?.getProjectFeatureConfig?.(PROJECT_ID)?.config || getPersistedFeatureConfig(),
    applyStandaloneFeatureConfig: applyStandaloneFeatureConfigLive,
  });

  if (!runtimeLicense) {
    throw new Error('Failed to initialize runtime-license module from policy (fail-closed).');
  }
  if (runtimeLicense.service?.policy?.projectId !== PROJECT_ID) {
    throw new Error(\`License policy projectId "\${runtimeLicense.service?.policy?.projectId || ''}" does not match project.json projectId "\${PROJECT_ID}" (fail-closed).\`);
  }

  await runtimeLicense.initializeColdBoot();
  if (runtimeLicense.isRuntimeAllowedToStart()) {
    if (!runtimeLicense.committedRegistry?.hasEverBeenInitialized?.()) {
      const verifiedCap = runtimeLicense.getVerifiedTagLimit?.() ?? null;
      if (Number.isInteger(verifiedCap) && verifiedCap > 0) {
        const curRaw = getRawProjectMetaTagLimit();
        if (curRaw !== verifiedCap) {
          const ts = nowIso();
          const meta = getProjectMetaRecord();
          storeDb.prepare('UPDATE runtime_project_meta SET tag_limit = ?, revision = ?, updated_at = ? WHERE project_id = ?')
            .run(verifiedCap, meta.revision + 1, ts, PROJECT_ID);
          sealProjectMetaTagLimitMac(verifiedCap, ts);
        }
      }
    }
    await ensureRuntimeServicesStarted();
    runtimeLicense.tagExpansion?.initializeCommittedRegistry?.({ actor: 'cold-boot-seed' });
    runtimeLicense.notifyRuntimeServicesReady();
  }
} else {
  await ensureRuntimeServicesStarted();
}

function getEnabledModuleList() {
  if (!modularRuntime) return [];
  return MODULE_CATALOG
    .filter((entry) => modularRuntime.modules.has(entry.id))
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      order: entry.order,
      group: entry.group,
      description: entry.description,
    }));
}

function getBundledSubScadas() {
  const raw = Array.isArray(BASE_PROJECT_BUNDLE?.subScadas) ? BASE_PROJECT_BUNDLE.subScadas : [];
  return raw
    .filter((s) => s && typeof s === 'object' && String(s.id || '').trim())
    .map((s, idx) => {
      const id = String(s.id).trim();
      const fallbackSafe = id.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || \`sub-\${idx + 1}\`;
      const safeId = typeof s.safeId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s.safeId.trim())
        ? s.safeId.trim()
        : fallbackSafe;
      const devices = Array.isArray(s.devices)
        ? s.devices
        : (Array.isArray(s.communication?.devices) ? s.communication.devices : []);
      const mappings = Array.isArray(s.mappings)
        ? s.mappings
        : (Array.isArray(s.communication?.mappings) ? s.communication.mappings : []);
      const enabledModules = Array.isArray(s.enabledModules) ? s.enabledModules : [];
      const sceneFile = path.join(SUB_SCADAS_DIR, safeId, 'design-scene.json');
      const hasDesignScene = Boolean(s.hasDesignScene && existsSync(sceneFile));
      return {
        id,
        safeId,
        name: String(s.name || id).trim(),
        subScadaOrder: Number.isFinite(Number(s.subScadaOrder)) ? Number(s.subScadaOrder) : idx,
        deviceCount: devices.length,
        tagCount: mappings.length,
        devices,
        mappings,
        enabledModules,
        featureConfig: s.featureConfig && typeof s.featureConfig === 'object' ? s.featureConfig : {},
        hasDesignScene,
      };
    })
    .sort((a, b) => a.subScadaOrder - b.subScadaOrder);
}

// ==================== STATIC FILE SERVING (PATH-TRAVERSAL & SYMLINK SAFE) ====================
const RUNTIME_STATIC_WEB_EXTS = new Set(['.html', '.js', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff', '.woff2', '.json']);
const RUNTIME_MODULE_UI_EXTS = new Set(['.js', '.css', '.svg']);

function serveFileFromBase(res, baseDir, relPath, allowedExts = RUNTIME_STATIC_WEB_EXTS, headOnly = false) {
  const cleanRel = relPath.replace(/^\\/+/, '');
  const baseAbs = path.resolve(baseDir);
  const basePrefix = baseAbs.endsWith(path.sep) ? baseAbs : baseAbs + path.sep;
  const fullPath = path.resolve(baseAbs, cleanRel);
  if (fullPath !== baseAbs && !fullPath.startsWith(basePrefix)) {
    sendJson(res, 403, { ok: false, error: 'Forbidden path.' });
    return true;
  }
  if (!existsSync(fullPath)) return false;
  let realBase;
  let realFull;
  try {
    realBase = realpathSync(baseAbs);
    realFull = realpathSync(fullPath);
  } catch {
    return false;
  }
  const realPrefix = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;
  const insideReal = process.platform === 'win32'
    ? realFull.toLowerCase().startsWith(realPrefix.toLowerCase())
    : realFull.startsWith(realPrefix);
  if (!insideReal) {
    sendJson(res, 403, { ok: false, error: 'Forbidden symlink path.' });
    return true;
  }
  const st = statSync(realFull);
  if (!st.isFile()) return false;
  const ext = path.extname(realFull).toLowerCase();
  if (allowedExts && !allowedExts.has(ext)) {
    sendJson(res, 403, { ok: false, error: 'Asset type not accessible.' });
    return true;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Content-Length', st.size);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (headOnly) {
    res.end();
    return true;
  }
  const rs = createReadStream(realFull);
  rs.on('error', () => { if (!res.writableEnded) res.end(); });
  rs.pipe(res);
  return true;
}

// ==================== HTTP SERVER ====================
const server = http.createServer(async (req, res) => {
  // Phase 6 (M-1): Centralized IEC 62443 security headers on every response
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');

  // Phase 6 (C-1): Safe URL parsing inside try/catch against a fixed base (never trusts raw Host header)
  let url;
  let pathname;
  try {
    url = new URL(req.url || '/', 'http://127.0.0.1');
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendJson(res, 400, { ok: false, code: 'MALFORMED_URL', error: 'Malformed request URL or Host header.' });
  }
  if (pathname.includes('\\0')) {
    return sendJson(res, 400, { ok: false, code: 'MALFORMED_URL', error: 'Invalid URL path.' });
  }
  const method = (req.method || 'GET').toUpperCase();

  if (pathname.startsWith('/api/')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  } else {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data: ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  }

  try {
    // 0. Strict peer-origin CORS helper (ONLY configured cluster peer origins — NEVER wildcard '*')
    const allowedOrigins = modularRuntime?.getRedundancyPolicy?.()?.getAllowedCorsOrigins?.() || [];
    const reqOrigin = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin) {
      if (Array.isArray(allowedOrigins) && allowedOrigins.includes(reqOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Project-Session, X-Ask-AI-Admin-Token');
        res.setHeader('Access-Control-Max-Age', '600');
        res.setHeader('Vary', 'Origin');
        if (method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }
      }
    }

    // Phase 6 (H-3): Centralized CSRF & Content-Type guard on all state-changing standalone API routes
    const isPeerMachineRoute =
      pathname === '/api/runtime-license/peer-sync' ||
      pathname.startsWith('/api/modules/redundancy/peer/');
    if (pathname.startsWith('/api/') && !isPeerMachineRoute && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const allowNonJson =
        pathname.startsWith('/api/modules/rbac-admin/logo') ||
        pathname.startsWith('/api/modules/component-library/assets');
      const csrfCheck = checkBrowserCsrf(req, {
        allowedOrigins,
        allowNonJsonContentType: allowNonJson,
        requireOriginHeader: false,
      });
      if (!csrfCheck.ok) {
        return sendJson(res, csrfCheck.status, {
          ok: false,
          code: csrfCheck.code,
          error: csrfCheck.error,
        });
      }
    }

    // 1. Health (public minimal readiness) & Phase 4 Runtime License Gate
    if (pathname === '/api/health' && method === 'GET') {
      const meta = getProjectMetaRecord();
      const enabledModules = getEnabledModuleList();
      const licenseSummary = runtimeLicense
        ? runtimeLicense.getHealthSummary()
        : { enforced: false, activationRequired: false, activated: true, allowRuntimeStart: true, mode: 'DISABLED' };
      return sendJson(res, 200, {
        ok: true,
        mode: 'standalone',
        projectId: meta.id,
        projectName: meta.name,
        enabledModules: enabledModules.map((m) => m.id),
        loadedModules: modularRuntime ? [...modularRuntime.modules.keys()] : [],
        license: licenseSummary,
        port: PORT,
        uptimeSec: Math.round(process.uptime()),
      });
    }

    // 1.0 Phase 4 Runtime License Gate & Peer Sync API (/api/runtime-license/*)
    if (runtimeLicense && (pathname === '/api/runtime-license' || pathname.startsWith('/api/runtime-license/'))) {
      if (await runtimeLicense.handleHttp(req, res, pathname, url)) return;
    }

    // 1.0b Fail-Closed Activation Gate: block ALL SCADA driver/HMI/module APIs before activation!
    if (runtimeLicense?.isEnforced() && !runtimeLicense.isRuntimeAllowedToStart()) {
      if (pathname.startsWith('/api/')) {
        const licHealth = runtimeLicense.getHealthSummary();
        return sendJson(res, 403, {
          ok: false,
          code: 'LICENSE_ACTIVATION_REQUIRED',
          licenseMode: licHealth.mode,
          error: 'SCADA runtime license activation is required before drivers, polling, and HMI APIs can run.',
        });
      }
      // Allow ONLY static UI shell & activation gate assets while unactivated (strictly scoped to runtime-license/ui!)
      if (method === 'GET' || method === 'HEAD') {
        const isHead = method === 'HEAD';
        if (pathname === '/' || pathname === '/index.html') {
          if (serveFileFromBase(res, PUBLIC_DIR, 'index.html', RUNTIME_STATIC_WEB_EXTS, isHead)) return;
        }
        if (pathname.startsWith('/css/')) {
          if (serveFileFromBase(res, CSS_DIR, pathname.slice('/css/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
        }
        if (pathname.startsWith('/js/')) {
          if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'js'), pathname.slice('/js/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
        }
        // Serve display-profile CSS/JS during activation/login shell boot so adaptive HMI tokens apply immediately.
        if (pathname.startsWith('/display-profile/')) {
          if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'display-profile'), pathname.slice('/display-profile/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
        }
        // Serve startup-view pure domain contract during shell boot.
        if (pathname.startsWith('/startup-view/')) {
          if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'startup-view'), pathname.slice('/startup-view/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
        }
        if (pathname.startsWith('/modules/runtime-license/ui/')) {
          const uiExts = new Set(['.js', '.css', '.svg']);
          const licUiBase = path.join(MODULES_DIR, 'runtime-license', 'ui');
          if (serveFileFromBase(res, licUiBase, pathname.slice('/modules/runtime-license/ui/'.length), uiExts, isHead)) return;
        }
        // Serve comm-device-picker JS/CSS during activation shell boot so runtime-app.js ESM imports & styles succeed.
        if (pathname.startsWith('/modules/comm-device-picker/')) {
          const pickerExts = new Set(['.js', '.css']);
          const pickerBase = path.join(MODULES_DIR, 'comm-device-picker');
          if (serveFileFromBase(res, pickerBase, pathname.slice('/modules/comm-device-picker/'.length), pickerExts, isHead)) return;
        }
      }
      return sendJson(res, 403, {
        ok: false,
        code: 'LICENSE_ACTIVATION_REQUIRED',
        error: 'Complete First-Run License Activation to access SCADA runtime.',
      });
    }

    // 1.0c Guard against startup race while runtime services are initializing (CA-H1 / RT-H5)
    if (!modularRuntime || !mergeCommApi) {
      return sendJson(res, 503, {
        ok: false,
        code: 'RUNTIME_INITIALIZING',
        error: 'SCADA runtime services are initializing. Retry shortly.',
      });
    }

    // IEC 62443 Safety-First Grace Config Lock: blocks non-safety config mutations during SAFETY_GRACE_ALARM
    // while keeping live PLC I/O, polling, alarms, historian, and operator writes 100% uninterrupted!
    const enforceLicenseConfigMutationAllowed = () => {
      if (runtimeLicense?.isEnforced() && !runtimeLicense.isConfigMutationAllowed()) {
        sendJson(res, 403, {
          ok: false,
          code: 'LICENSE_SAFETY_GRACE_CONFIG_LOCKED',
          error: 'Configuration changes are locked while IEC 62443 Safety-First License Grace is active. Live PLC I/O remains protected.',
        });
        return false;
      }
      return true;
    };

    // 1a. Pre-auth Redundancy routes ONLY: HMAC-SHA256 peer/* and minimal non-sensitive /health discovery
    if (await modularRuntime?.handleRedundancyPreAuth?.(req, res, pathname, url)) return;

    // 1b. Standalone Per-Project RBAC Enforcement (Fail-Closed on all protected APIs)
    const rbacSession = modularRuntime.rbacAdmin?.resolveProjectSessionFromRequest?.(req, PROJECT_ID) || { authenticated: false, user: null };
    req.rbacSession = rbacSession;
    if (rbacSession.authenticated && rbacSession.user) {
      const ru = rbacSession.user;
      const isAdminUser = Boolean(ru.is_admin);
      const allowedProjIds = [PROJECT_ID];
      if (modularRuntime?.pgProjectId && !allowedProjIds.includes(modularRuntime.pgProjectId)) {
        allowedProjIds.push(modularRuntime.pgProjectId);
      }
      req.authUser = {
        id: ru.id !== undefined && ru.id !== null ? String(ru.id) : null,
        username: String(ru.username || ru.name || 'user'),
        isAdmin: isAdminUser,
        is_admin: isAdminUser,
        projectId: PROJECT_ID,
        allowedProjectIds: allowedProjIds,
        features: isAdminUser ? ['*'] : (Array.isArray(ru.features) ? ru.features : null),
        allowedDeviceIds: isAdminUser
          ? null
          : (Array.isArray(ru.allowedDeviceIds)
              ? ru.allowedDeviceIds
              : Array.isArray(ru.allowed_device_ids)
                ? ru.allowed_device_ids
                : null),
      };
    }
    const requireStandaloneSession = () => {
      if (!rbacSession.authenticated || !rbacSession.user) {
        sendJson(res, 401, {
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Authentication required. Sign in via POST /api/modules/rbac-admin/auth/login.',
        });
        return false;
      }
      return true;
    };
    const enforceStandaloneFeature = (featureId) => {
      if (!requireStandaloneSession()) return false;
      if (rbacSession.user.is_admin) return true;
      const allowed =
        modularRuntime.rbacAdmin?.canUserAccessFeature?.(rbacSession.user, featureId) ||
        (featureId === 'design-studio' && modularRuntime.rbacAdmin?.canUserAccessFeature?.(rbacSession.user, 'studio'));
      if (!allowed) {
        sendJson(res, 403, {
          ok: false,
          code: 'FEATURE_FORBIDDEN',
          error: \`Access denied: your account does not have permission for "\${featureId}".\`,
        });
        return false;
      }
      return true;
    };
    const enforceStandaloneAdmin = () => {
      if (!requireStandaloneSession()) return false;
      if (!rbacSession.user.is_admin) {
        sendJson(res, 403, {
          ok: false,
          code: 'ADMIN_REQUIRED',
          error: 'Admin privileges required.',
        });
        return false;
      }
      return true;
    };
    const isUserEngineerOrAdmin = (user) => {
      if (!user) return false;
      if (user.is_admin === true || user.is_admin === 1) return true;
      const role = String(user.roleName || user.role || '').trim().toLowerCase();
      return role === 'engineer' || role === 'admin' || role === 'administrator';
    };
    const enforceStandaloneEngineerOrAdmin = (actionMsg = 'perform this engineering operation') => {
      if (!requireStandaloneSession()) return false;
      if (isUserEngineerOrAdmin(rbacSession.user)) {
        return true;
      }
      sendJson(res, 403, {
        ok: false,
        code: 'ENGINEER_OR_ADMIN_REQUIRED',
        error: \`Engineer or Admin privileges required to \${actionMsg}.\`,
      });
      return false;
    };

    if (pathname === '/api/runtime/bootstrap' && method === 'GET') {
      if (!requireStandaloneSession()) return;
      const meta = getProjectMetaRecord();
      const { config } = getCommConfigRecord();
      const enabledModules = getEnabledModuleList();
      const snap = modularRuntime.tagBus.getLiveSnapshot(PROJECT_ID);
      const currentFeatureConfig = getPersistedFeatureConfig();
      const isAdminUser = Boolean(
        rbacSession.user?.is_admin === true ||
        rbacSession.user?.is_admin === 1 ||
        rbacSession.user?.isAdmin === true
      );
      const visibleDevices = (config.devices || [])
        .filter((d) => d && (isAdminUser || modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, d.id)))
        .map((d) => ({
          id: d.id,
          name: d.name || d.id,
          deviceType: d.deviceType || d.device_type || '',
          protocol: d.protocol || '',
          brand: d.brand || '',
          model: d.model || '',
          host: d.host || d.brokerUrl || d.endpointUrl || '',
          port: d.port ?? null,
          serialPath: d.serialPath || '',
          unitId: d.unitId ?? null,
          enabled: d.enabled !== false,
        }));
      const canAccessSubDevice = (d) => {
        if (!d || typeof d !== 'object') return false;
        if (isAdminUser) return true;
        const canDev = modularRuntime.rbacAdmin?.canUserAccessDevice;
        if (typeof canDev !== 'function') return false;
        return Boolean(
          canDev(rbacSession.user, d.id) ||
          (d.sourceMainDeviceId && canDev(rbacSession.user, d.sourceMainDeviceId))
        );
      };
      const subScadasSummary = getBundledSubScadas().map((s) => {
        const subDevices = (Array.isArray(s.devices) ? s.devices : [])
          .filter(canAccessSubDevice)
          .map((d) => ({
            id: d.id,
            name: d.name || d.id,
            deviceType: d.deviceType || d.device_type || '',
            brand: d.brand || '',
            model: d.model || '',
            protocol: d.protocol || '',
            host: d.host || d.brokerUrl || d.endpointUrl || '',
            port: d.port ?? null,
            serialPath: d.serialPath || '',
            unitId: d.unitId ?? null,
            enabled: d.enabled !== false,
            sourceMainDeviceId: d.sourceMainDeviceId || null,
          }));
        const visibleSubDeviceIds = new Set();
        for (const d of subDevices) {
          if (d.id) visibleSubDeviceIds.add(String(d.id).trim());
          if (d.sourceMainDeviceId) visibleSubDeviceIds.add(String(d.sourceMainDeviceId).trim());
        }
        const subMappings = (Array.isArray(s.mappings) ? s.mappings : [])
          .filter((m) => m && typeof m === 'object' && (isAdminUser || visibleSubDeviceIds.has(String(m.deviceId || '').trim())))
          .map((m) => ({
            tag: m.tag || m.name || '',
            deviceId: m.deviceId || '',
            type: m.type || m.dataType || '',
            address: m.address ?? null,
            nodeId: m.nodeId || '',
            topic: m.topic || '',
            unit: m.unit || '',
            access: m.access || (m.writeEnabled ? 'read-write' : 'read'),
            writeEnabled: Boolean(m.writeEnabled),
            enabled: m.enabled !== false,
          }));
        const rawFeatureTags = s.featureConfig?.featureTags;
        const featureTagsCount = rawFeatureTags && typeof rawFeatureTags === 'object' && !Array.isArray(rawFeatureTags)
          ? Object.values(rawFeatureTags).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0)
          : 0;
        return {
          id: s.id,
          name: s.name,
          subScadaOrder: s.subScadaOrder,
          deviceCount: subDevices.length,
          tagCount: subMappings.length,
          devices: subDevices,
          mappings: subMappings,
          enabledModules: Array.isArray(s.enabledModules) ? s.enabledModules : [],
          featureTagsCount,
          hasDesignScene: Boolean(s.hasDesignScene),
        };
      });
      return sendJson(res, 200, {
        ok: true,
        mode: 'standalone',
        project: {
          ...meta,
          deviceCount: config.devices.length,
          tagCount: config.mappings.length,
        },
        devices: visibleDevices,
        subScadas: subScadasSummary,
        enabledModules,
        loadedModuleIds: [...modularRuntime.modules.keys()],
        hasDesignScene: existsSync(DESIGN_SCENE_JSON_PATH),
        designFeature: currentFeatureConfig?.designStudio || { enabled: false, viewMode: 'both' },
        askAi: currentFeatureConfig?.askAi || { enabled: false, dbEngine: 'sqlite' },
        startupView: currentFeatureConfig?.startupView || null,
        displayProfile: PROJECT_DISPLAY_PROFILE,
        entitlement: {
          enforced: Boolean(modularRuntime.entitlementStore?.hasEntitlements(PROJECT_ID)),
          keyFingerprint: entitlementKeyFingerprint || null,
        },
        summary: {
          deviceCount: snap.devices.length,
          connectedDeviceCount: snap.devices.filter((d) => d.state === 'connected').length,
          tagCount: snap.tags.length,
          goodTagCount: snap.tags.filter((t) => t.quality === 'GOOD').length,
        },
      });
    }

    const subScadaSceneMatch = pathname.match(/^\\/api\\/runtime\\/sub-scadas\\/([^/]+)\\/scene$/);
    if (subScadaSceneMatch) {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      }
      if (!requireStandaloneSession()) return;
      if (!enforceStandaloneFeature('design-studio')) return;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const requestedSubId = String(subScadaSceneMatch[1] || '').trim();
      const targetSub = getBundledSubScadas().find((s) => s.id === requestedSubId || s.safeId === requestedSubId);
      if (!targetSub || !targetSub.hasDesignScene) {
        return sendJson(res, 404, {
          ok: false,
          code: 'SUB_SCADA_SCENE_NOT_FOUND',
          error: 'No design scene was exported for this Sub-SCADA.',
        });
      }
      const baseSubDir = path.resolve(SUB_SCADAS_DIR);
      const basePrefix = baseSubDir.endsWith(path.sep) ? baseSubDir : baseSubDir + path.sep;
      const candidatePath = path.resolve(baseSubDir, targetSub.safeId, 'design-scene.json');
      if (!candidatePath.startsWith(basePrefix) || !existsSync(candidatePath)) {
        return sendJson(res, 404, {
          ok: false,
          code: 'SUB_SCADA_SCENE_NOT_FOUND',
          error: 'No design scene was exported for this Sub-SCADA.',
        });
      }
      let realBaseSub;
      let realCandidate;
      try {
        realBaseSub = realpathSync(baseSubDir);
        realCandidate = realpathSync(candidatePath);
      } catch {
        return sendJson(res, 404, {
          ok: false,
          code: 'SUB_SCADA_SCENE_NOT_FOUND',
          error: 'No design scene was exported for this Sub-SCADA.',
        });
      }
      const realSubPrefix = realBaseSub.endsWith(path.sep) ? realBaseSub : realBaseSub + path.sep;
      const cmpPath = process.platform === 'win32' ? realCandidate.toLowerCase() : realCandidate;
      const cmpPrefix = process.platform === 'win32' ? realSubPrefix.toLowerCase() : realSubPrefix;
      if (!cmpPath.startsWith(cmpPrefix)) {
        return sendJson(res, 403, { ok: false, code: 'FORBIDDEN_PATH', error: 'Forbidden scene path.' });
      }
      const st = statSync(realCandidate);
      if (!st.isFile()) {
        return sendJson(res, 404, {
          ok: false,
          code: 'SUB_SCADA_SCENE_NOT_FOUND',
          error: 'No design scene was exported for this Sub-SCADA.',
        });
      }
      const sceneBuf = readFileSync(realCandidate);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', sceneBuf.length);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      res.end(sceneBuf);
      return;
    }

    // 2. Real Industrial Communication API (untouched merge-comm-api.mjs)
    if (pathname.startsWith('/api/communication/')) {
      const commRoute = pathname.slice('/api/communication/'.length);
      const DESIGN_FACEPLATE_COMM_WRITE_ROUTES = new Set([
        's7-write', 'modbus-write', 'bacnet-write', 'dnp3-tcp-write', 'dnp3-serial-write',
        'ethernet-ip-write', 'raw-tcp-write', 'opc-ua-write', 'ethercat-write', 'slmp-write',
        'mqtt-publish',
      ]);
      const isDesignFaceplateAllowedCommRoute =
        ((method === 'GET' || method === 'HEAD') && (commRoute === 'settings' || commRoute === 'status' || commRoute === 'stream')) ||
        (method === 'POST' && (commRoute === 'configure' || DESIGN_FACEPLATE_COMM_WRITE_ROUTES.has(commRoute)));
      if (!requireStandaloneSession()) return;
      if (!rbacSession.user.is_admin) {
        const hasCommFeature = Boolean(modularRuntime.rbacAdmin?.canUserAccessFeature?.(rbacSession.user, 'communication'));
        const hasDesignFeature = Boolean(
          modularRuntime.rbacAdmin?.canUserAccessFeature?.(rbacSession.user, 'design-studio') ||
          modularRuntime.rbacAdmin?.canUserAccessFeature?.(rbacSession.user, 'studio')
        );
        if (!hasCommFeature && !(isDesignFaceplateAllowedCommRoute && hasDesignFeature)) {
          return sendJson(res, 403, {
            ok: false,
            code: 'FEATURE_FORBIDDEN',
            error: 'Access denied: your account does not have permission for "communication".',
          });
        }
      }
      if (!rbacSession.user.is_admin) {
        const qDevId = url.searchParams.get('deviceId') || url.searchParams.get('device_id') || '';
        if (qDevId && !modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, qDevId)) {
          return sendJson(res, 403, {
            ok: false,
            code: 'DEVICE_FORBIDDEN',
            error: \`Access denied: device "\${qDevId}" is not assigned to your account.\`,
          });
        }
      }
      const pinnedScope = \`ai-proj:\${PROJECT_ID}\`;
      const entitlementsEnforced = Boolean(modularRuntime.entitlementStore?.hasEntitlements(PROJECT_ID));

      // M4: Unconditionally pin standalone scope on GET /api/communication/settings
      if (method === 'GET' && commRoute === 'settings') {
        url.searchParams.set('scope', pinnedScope);
        url.searchParams.delete('project_id');
      }

      if (method === 'POST') {
        const body = await readJsonRequestStrict(req);
        const nextBody = { ...(body && typeof body === 'object' ? body : {}) };
        const commCfg = getProjectComm();

        // H4: Enforce body-level per-device RBAC for non-admin users across ALL POST /api/communication/* routes
        if (!rbacSession.user.is_admin) {
          const checkBodyDev = (devId) => {
            const cleanDev = typeof devId === 'string' ? devId.trim() : '';
            if (!cleanDev) return true;
            if (!modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, cleanDev)) {
              sendJson(res, 403, {
                ok: false,
                code: 'DEVICE_FORBIDDEN',
                error: \`Access denied: device "\${cleanDev}" is not assigned to your account.\`,
              });
              return false;
            }
            return true;
          };
          if (!checkBodyDev(nextBody.deviceId)) return;
          if (!checkBodyDev(nextBody.device?.id)) return;
          if (nextBody.mappingId) {
            const ownerMap = (commCfg.mappings || []).find((m) => m?.id === nextBody.mappingId);
            if (ownerMap?.deviceId && !checkBodyDev(ownerMap.deviceId)) return;
          }
          if (Array.isArray(nextBody.config?.devices)) {
            for (const d of nextBody.config.devices) {
              if (d?.id && !checkBodyDev(d.id)) return;
            }
          }
        }

        // M4: Unconditionally pin scope on POST settings / configure / diagnose / profile-import
        if (commRoute === 'settings' || commRoute === 'configure' || commRoute === 'diagnose' || commRoute === 'profile-import') {
          nextBody.scope = pinnedScope;
        }
        if (commRoute === 'settings' || commRoute === 'profile-import' || (commRoute === 'configure' && isUserEngineerOrAdmin(rbacSession.user) && nextBody.config !== undefined && nextBody.config !== null)) {
          if (!enforceLicenseConfigMutationAllowed()) return;
        }

        // Phase 6 (H-2 / HIGH-C / HIGH-F): Unconditional standalone security guards (BOTH standard & hardened runtimes):
        //  1. Require Engineer/Admin on settings; on configure allow non-Engineer/Admin authenticated users to attach a read/session handle by forcing authoritative commCfg (ignoring any client-supplied config mutations).
        //  2. Unconditionally force authoritative project commCfg on diagnose (blocks SSRF in non-hardened mode).
        //  3. Require Engineer/Admin + registered & assigned device lookup on browse routes (blocks inline device SSRF).
        if (commRoute === 'settings') {
          if (!enforceStandaloneEngineerOrAdmin('modify communication settings')) return;
          if (!rbacSession.user.is_admin) {
            if (!Array.isArray(nextBody.config?.devices)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'DEVICE_FORBIDDEN',
                error: 'Access denied: non-admin communication updates must explicitly include all existing devices.',
              });
            }
            const nextDevIds = new Set(nextBody.config.devices.map((d) => String(d?.id || '').trim()).filter(Boolean));
            for (const existingDev of (commCfg.devices || [])) {
              const exId = String(existingDev?.id || '').trim();
              if (!exId) continue;
              const userOwns = Boolean(modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, exId));
              if (!userOwns && !nextDevIds.has(exId)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'DEVICE_FORBIDDEN',
                  error: \`Access denied: cannot remove or overwrite unassigned device "\${exId}".\`,
                });
              }
            }
          }
        } else if (commRoute === 'configure') {
          if (!isUserEngineerOrAdmin(rbacSession.user)) {
            // Non-Engineer/Admin read/session-handle attach ONLY: force authoritative persisted project config
            // and ignore any client-supplied config mutations.
            nextBody.config = commCfg;
          } else if (!rbacSession.user.is_admin) {
            if (nextBody.config === undefined || nextBody.config === null) {
              nextBody.config = commCfg;
            } else if (!Array.isArray(nextBody.config?.devices)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'DEVICE_FORBIDDEN',
                error: 'Access denied: non-admin communication updates must explicitly include all existing devices.',
              });
            } else {
              const nextDevIds = new Set(nextBody.config.devices.map((d) => String(d?.id || '').trim()).filter(Boolean));
              for (const existingDev of (commCfg.devices || [])) {
                const exId = String(existingDev?.id || '').trim();
                if (!exId) continue;
                const userOwns = Boolean(modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, exId));
                if (!userOwns && !nextDevIds.has(exId)) {
                  return sendJson(res, 403, {
                    ok: false,
                    code: 'DEVICE_FORBIDDEN',
                    error: \`Access denied: cannot remove or overwrite unassigned device "\${exId}".\`,
                  });
                }
              }
            }
          }
        } else if (commRoute === 'diagnose') {
          nextBody.config = commCfg;
          if (nextBody.deviceId) {
            const devExists = (commCfg.devices || []).some((d) => d?.id === nextBody.deviceId);
            if (!devExists) {
              return sendJson(res, 404, {
                ok: false,
                code: 'DEVICE_NOT_FOUND',
                error: \`Device "\${nextBody.deviceId}" is not registered in this standalone runtime.\`,
              });
            }
          }
        } else if (commRoute === 'opc-ua/browse' || commRoute === 'dnp3/browse' || commRoute === 'ethernet-ip/browse') {
          if (!enforceStandaloneEngineerOrAdmin('browse industrial device endpoints')) return;
          const reqDevId = String(nextBody.deviceId || nextBody.device?.id || '').trim();
          const authDev = (commCfg.devices || []).find((d) => d?.id === reqDevId);
          if (!authDev) {
            return sendJson(res, 404, {
              ok: false,
              code: 'DEVICE_NOT_FOUND',
              error: 'Browse denied: device must be registered in this standalone runtime.',
            });
          }
          if (!rbacSession.user.is_admin && !modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, authDev.id)) {
            return sendJson(res, 403, {
              ok: false,
              code: 'DEVICE_FORBIDDEN',
              error: \`Access denied: device "\${authDev.id}" is not assigned to your account.\`,
            });
          }
          nextBody.deviceId = authDev.id;
          nextBody.device = authDev;
        }

        // Phase 5.2 Hardened Tag Quota & Append-Only Committed Tag Guard on ALL communication routes!
        if (runtimeLicense?.isEnforced() && runtimeLicense?.isActivated() && runtimeLicense.tagExpansion) {
          const P5_BLOCKED_DISCOVERY_ROUTES = new Set([
            'profile-import',
            'opc-ua/browse',
            'dnp3/browse',
            'ethernet-ip/browse',
            'ethercat/discover',
          ]);
          const P5_WRITE_ROUTES = new Set([
            's7-write', 'modbus-write', 'bacnet-write', 'dnp3-tcp-write', 'dnp3-serial-write',
            'ethernet-ip-write', 'raw-tcp-write', 'opc-ua-write', 'ethercat-write', 'slmp-write',
          ]);

          if (P5_BLOCKED_DISCOVERY_ROUTES.has(commRoute)) {
            return sendJson(res, 403, {
              ok: false,
              code: 'COMMIT_WORKFLOW_REQUIRED',
              error: 'Discovery, browse, and bulk profile import are locked under hardened tag quota enforcement. Use the Tag Limit Unlock / Multi-Device Draft Commit workflow.',
            });
          }

          if (commRoute === 'configure') {
            // C-2 / CRIT-2: NEVER allow uncommitted tags to enter a live polling session!
            if (nextBody.config) {
              runtimeLicense.tagExpansion.assertAppendOnlyMutation(nextBody.config, { allowAppendingNewTags: false });
            } else {
              nextBody.config = commCfg;
            }
          } else if (commRoute === 'settings') {
            // HIGH-1: Require Admin/Engineer AND block appending new uncommitted tags via generic settings!
            if (!enforceStandaloneEngineerOrAdmin()) return;
            if (nextBody.config) {
              runtimeLicense.tagExpansion.assertAppendOnlyMutation(nextBody.config, { allowAppendingNewTags: false });
            }
          } else if (commRoute === 'connect') {
            // CRIT-2 / H-3: NEVER allow browseUnmapped: true in hardened tag-quota runtime!
            try {
              const session = mergeCommApi.manager.get(nextBody.sessionId);
              mergeCommApi.manager.touch(session, nextBody.lease || 'ui');
              mergeCommApi.manager.connect(nextBody.sessionId, nextBody.deviceId, { browseUnmapped: false });
              try {
                modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
                  category: 'COMM',
                  action: 'COMM_CONNECT',
                  source: 'communication',
                  detail: \`device=\${nextBody.deviceId || ''}\`,
                });
              } catch {}
              const snap = mergeCommApi.manager.snapshot(nextBody.sessionId, session.scope, true);
              return sendJson(res, 200, snap);
            } catch (connErr) {
              const isFenced = connErr?.code === 'REDUNDANCY_WRITE_FENCED';
              const status = isFenced ? 409 : (connErr?.status >= 400 && connErr?.status <= 599 ? connErr.status : 400);
              const errPayload = { ok: false, error: String(connErr?.message || connErr).slice(0, 500) };
              if (connErr?.code) errPayload.code = connErr.code;
              if (isFenced) {
                errPayload.ownerNodeId = connErr.ownerNodeId ?? null;
                errPayload.ownerBaseUrl = connErr.ownerBaseUrl ?? null;
              }
              return sendJson(res, status, errPayload);
            }
          } else if (commRoute === 'diagnose') {
            nextBody.config = commCfg;
            const diagTest = String(nextBody.test || nextBody.action || '').trim().toLowerCase();
            if (diagTest === 'read' && nextBody.mappingId) {
              const targetMap = (commCfg.mappings || []).find((m) => m?.id === nextBody.mappingId);
              const targetTag = typeof targetMap?.tag === 'string' ? targetMap.tag.trim() : '';
              if (!targetMap || targetMap.enabled === false || !targetTag || !runtimeLicense.tagExpansion.isTagAuthorized(targetTag)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED',
                  error: 'Diagnostic read denied: tag is not a committed tag within verified license quota.',
                });
              }
            }
          } else if (P5_WRITE_ROUTES.has(commRoute)) {
            const mapId = typeof nextBody.mappingId === 'string' ? nextBody.mappingId.trim() : '';
            const targetMap = (commCfg.mappings || []).find((m) => m?.id === mapId);
            const targetTag = typeof targetMap?.tag === 'string' ? targetMap.tag.trim() : '';
            if (!targetMap || targetMap.enabled === false || !targetTag || !runtimeLicense.tagExpansion.isTagAuthorized(targetTag)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED',
                error: 'Write denied: tag is not a committed tag within verified license quota.',
              });
            }
            if (nextBody.nodeId !== undefined && nextBody.nodeId !== null && String(nextBody.nodeId).trim() !== '') {
              const authNodeId = String(targetMap.nodeId ?? targetMap.driverFields?.nodeId ?? '').trim();
              if (!authNodeId || String(nextBody.nodeId).trim() !== authNodeId) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED',
                  error: 'Discovered-node write denied: nodeId does not match the committed tag binding.',
                });
              }
            }
            if (nextBody.deviceId && String(nextBody.deviceId).trim() !== targetMap.deviceId) {
              return sendJson(res, 403, {
                ok: false,
                code: 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED',
                error: 'Write denied: deviceId does not match the committed tag device.',
              });
            }
            if (!rbacSession.user.is_admin && targetMap.deviceId) {
              if (!modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, targetMap.deviceId)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'DEVICE_FORBIDDEN',
                  error: \`Access denied: device "\${targetMap.deviceId}" is not assigned to your account.\`,
                });
              }
            }
          } else if (commRoute === 'mqtt-publish') {
            const pubTopic = typeof nextBody.topic === 'string' ? nextBody.topic.trim() : '';
            const pubDevId = typeof nextBody.deviceId === 'string' ? nextBody.deviceId.trim() : '';
            const allowedMqtt = Boolean(pubTopic) && (commCfg.mappings || []).some((m) => {
              if (!m || m.enabled === false) return false;
              if (pubDevId && m.deviceId !== pubDevId) return false;
              const t = typeof m.tag === 'string' ? m.tag.trim() : '';
              if (!t || !runtimeLicense.tagExpansion.isTagAuthorized(t)) return false;
              const mTopic = typeof m.topic === 'string' ? m.topic.trim() : '';
              if (mTopic !== pubTopic) return false;
              return m.writeEnabled === true || m.access === 'write' || m.access === 'read-write';
            });
            if (!allowedMqtt) {
              return sendJson(res, 403, {
                ok: false,
                code: 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED',
                error: 'MQTT publish denied: topic does not match a committed writable tag within verified license quota.',
              });
            }
          }
        }

        if (entitlementsEnforced) {
          const entitledTags = getProjectEntitledTagSet() || new Set();
          const BLOCKED_DISCOVERY_ROUTES = new Set([
            'profile-import',
            'opc-ua/browse',
            'dnp3/browse',
            'ethernet-ip/browse',
            'ethercat/discover',
          ]);
          const WRITE_ROUTES = new Set([
            's7-write',
            'modbus-write',
            'bacnet-write',
            'dnp3-tcp-write',
            'dnp3-serial-write',
            'ethernet-ip-write',
            'raw-tcp-write',
            'opc-ua-write',
            'ethercat-write',
            'slmp-write',
          ]);

          if (BLOCKED_DISCOVERY_ROUTES.has(commRoute)) {
            return sendJson(res, 403, {
              ok: false,
              code: 'TAG_ENTITLEMENT_REQUIRED',
              error: 'Discovery, browse, and bulk catalog import are locked in standalone runtime. Apply a signed Ed25519 Unlock Key to enable additional tags.',
            });
          }

          if (commRoute === 'configure') {
            if (nextBody.config) {
              assertCommConfigEntitled(nextBody.config);
            } else {
              nextBody.config = commCfg;
            }
          } else if (commRoute === 'settings') {
            if (nextBody.config) {
              assertCommConfigEntitled(nextBody.config);
            }
          } else if (commRoute === 'diagnose') {
            // C1: Always force authoritative project comm config (blocks SSRF & unentitled mapping injection)
            nextBody.config = commCfg;
            if (nextBody.deviceId) {
              const devExists = (commCfg.devices || []).some((d) => d?.id === nextBody.deviceId);
              if (!devExists) {
                return sendJson(res, 404, {
                  ok: false,
                  code: 'DEVICE_NOT_FOUND',
                  error: \`Device "\${nextBody.deviceId}" is not registered in this standalone runtime.\`,
                });
              }
            }
            const diagTest = String(nextBody.test || nextBody.action || '').trim().toLowerCase();
            if (diagTest === 'read') {
              const targetMap = (commCfg.mappings || []).find((m) => m?.id === nextBody.mappingId);
              const targetTag = typeof targetMap?.tag === 'string' ? targetMap.tag.trim() : '';
              if (!targetMap || targetMap.enabled === false || !targetTag || !entitledTags.has(targetTag)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'TAG_ENTITLEMENT_REQUIRED',
                  error: 'Diagnostic read is restricted to entitled, enabled tags in this standalone runtime.',
                });
              }
            }
          } else if (commRoute === 'connect') {
            // C3: Never allow browseUnmapped: true in entitled standalone runtime
            try {
              const session = mergeCommApi.manager.get(nextBody.sessionId);
              mergeCommApi.manager.touch(session, nextBody.lease || 'ui');
              mergeCommApi.manager.connect(nextBody.sessionId, nextBody.deviceId, { browseUnmapped: false });
              try {
                modularRuntime?.tagBus?.emitEvent?.(PROJECT_ID, {
                  category: 'COMM',
                  action: 'COMM_CONNECT',
                  source: 'communication',
                  detail: \`device=\${nextBody.deviceId || ''}\`,
                });
              } catch {}
              const snap = mergeCommApi.manager.snapshot(nextBody.sessionId, session.scope, true);
              return sendJson(res, 200, snap);
            } catch (connErr) {
              const isFenced = connErr?.code === 'REDUNDANCY_WRITE_FENCED';
              const status = isFenced ? 409 : (connErr?.status >= 400 && connErr?.status <= 599 ? connErr.status : 400);
              const errPayload = { ok: false, error: String(connErr?.message || connErr).slice(0, 500) };
              if (connErr?.code) errPayload.code = connErr.code;
              if (isFenced) {
                errPayload.ownerNodeId = connErr.ownerNodeId ?? null;
                errPayload.ownerBaseUrl = connErr.ownerBaseUrl ?? null;
              }
              return sendJson(res, status, errPayload);
            }
          } else if (commRoute === 'mqtt-publish') {
            const pubTopic = typeof nextBody.topic === 'string' ? nextBody.topic.trim() : '';
            const pubDevId = typeof nextBody.deviceId === 'string' ? nextBody.deviceId.trim() : '';
            const mqttDeviceIds = new Set(
              (commCfg.devices || [])
                .filter((d) => String(d?.protocol || '').toLowerCase() === 'mqtt')
                .map((d) => d.id)
            );
            const allowedPub = Boolean(pubTopic) && (commCfg.mappings || []).some((m) => {
              if (!m || m.enabled === false) return false;
              if (!mqttDeviceIds.has(m.deviceId)) return false;
              if (pubDevId && m.deviceId !== pubDevId) return false;
              const t = typeof m.tag === 'string' ? m.tag.trim() : '';
              if (!t || !entitledTags.has(t)) return false;
              const mTopic = typeof m.topic === 'string' ? m.topic.trim() : '';
              if (mTopic !== pubTopic) return false;
              return m.writeEnabled === true || m.access === 'write' || m.access === 'read-write';
            });
            if (!allowedPub) {
              return sendJson(res, 403, {
                ok: false,
                code: 'TAG_ENTITLEMENT_REQUIRED',
                error: 'MQTT publish topic does not match an entitled writable tag mapping in this standalone runtime.',
              });
            }
          } else if (WRITE_ROUTES.has(commRoute)) {
            const mapId = typeof nextBody.mappingId === 'string' ? nextBody.mappingId.trim() : '';
            if (!mapId) {
              return sendJson(res, 403, {
                ok: false,
                code: 'TAG_ENTITLEMENT_REQUIRED',
                error: 'Write operations in standalone runtime require an entitled mappingId.',
              });
            }
            const targetMap = (commCfg.mappings || []).find((m) => m?.id === mapId);
            const targetTag = typeof targetMap?.tag === 'string' ? targetMap.tag.trim() : '';
            if (!targetMap || targetMap.enabled === false || !targetTag || !entitledTags.has(targetTag)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'TAG_ENTITLEMENT_REQUIRED',
                error: \`Write denied: tag "\${targetTag || mapId}" is not entitled in this standalone runtime.\`,
              });
            }
            if (nextBody.nodeId !== undefined && nextBody.nodeId !== null && String(nextBody.nodeId).trim() !== '') {
              const authNodeId = String(targetMap.nodeId ?? targetMap.driverFields?.nodeId ?? '').trim();
              if (!authNodeId || String(nextBody.nodeId).trim() !== authNodeId) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'TAG_ENTITLEMENT_REQUIRED',
                  error: 'Discovered-node writes to unentitled nodeId are blocked in standalone runtime.',
                });
              }
            }
            if (nextBody.deviceId && String(nextBody.deviceId).trim() !== targetMap.deviceId) {
              return sendJson(res, 403, {
                ok: false,
                code: 'TAG_ENTITLEMENT_REQUIRED',
                error: 'Write deviceId does not match the entitled tag mapping device.',
              });
            }
            if (!rbacSession.user.is_admin && targetMap.deviceId) {
              if (!modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, targetMap.deviceId)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'DEVICE_FORBIDDEN',
                  error: \`Access denied: device "\${targetMap.deviceId}" is not assigned to your account.\`,
                });
              }
            }
          }
        }

        const handled = await mergeCommApi.handle(createReplayJsonReq(req, nextBody), res, pathname, url);
        if (handled) return;
      }

      const handled = await mergeCommApi.handle(req, res, pathname, url);
      if (handled) return;
    }

    // 3. Modular SCADA Features API (ONLY packaged enabled modules + built-in rbac-admin)
    if (pathname === '/api/modules' || pathname.startsWith('/api/modules/')) {
      const seg = pathname.startsWith('/api/modules/') ? pathname.slice('/api/modules/'.length).split('/')[0] : '';
      if (seg === 'rbac-admin') {
        const handled = await modularRuntime.handle(req, res, pathname, url);
        if (handled) return;
      } else if (pathname === '/api/modules/entitlements/apply') {
        if (!enforceStandaloneEngineerOrAdmin()) return;
        if (!enforceLicenseConfigMutationAllowed()) return;
        req.rbacSession = rbacSession;
        const handled = await modularRuntime.handle(req, res, pathname, url);
        if (handled) return;
      } else if (pathname === '/api/modules/entitlements/status') {
        if (!requireStandaloneSession()) return;
        if (method !== 'GET') {
          return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        }
        if (!isUserEngineerOrAdmin(rbacSession.user)) {
          const st = modularRuntime.entitlementStore.getProjectEntitlementStatus(PROJECT_ID);
          return sendJson(res, 200, {
            ok: true,
            projectId: st.projectId,
            enforced: st.enforced,
            entitledTags: st.entitledTags,
            features: st.features,
            grants: [],
          });
        }
        const handled = await modularRuntime.handle(req, res, pathname, url);
        if (handled) return;
      } else {
        if (!requireStandaloneSession()) return;
        if (seg && seg !== 'catalog' && seg !== 'project' && seg !== 'entitlements' && seg !== 'runtime-db') {
          if (!enforceStandaloneFeature(seg)) return;
        }
        // Phase 5.4 Out-of-Band Standalone Module Mutation Guard (HIGH-2):
        // Protect locked baseline alarm rules, locked historian tags, and grace-mode config locks!
        if (
          runtimeLicense?.isEnforced() &&
          runtimeLicense?.isActivated() &&
          runtimeLicense.tagExpansion &&
          (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE')
        ) {
          const getLockedAlarmRuleIdSet = () => {
            const fc = modularRuntime?.featureProjectStore?.getProjectFeatureConfig?.(PROJECT_ID)?.config || getPersistedFeatureConfig() || {};
            const cfgPrefix = \`cfg_\${PROJECT_ID}_\`;
            const lockedIds = new Set();
            for (const r of (Array.isArray(fc?.alarms?.rules) ? fc.alarms.rules : [])) {
              const rid = String(r?.id || '').trim();
              if (!rid) continue;
              lockedIds.add(rid);
              lockedIds.add(rid.startsWith(cfgPrefix) ? rid.slice(cfgPrefix.length) : \`\${cfgPrefix}\${rid}\`);
            }
            return lockedIds;
          };
          const alarmRuleMatch = pathname.match(/^\\/api\\/modules\\/alarms\\/rules\\/([^/]+)$/);
          if (alarmRuleMatch && (method === 'PUT' || method === 'PATCH' || method === 'DELETE')) {
            if (!enforceLicenseConfigMutationAllowed()) return;
            const targetRuleId = decodeURIComponent(alarmRuleMatch[1]).trim();
            const lockedIds = getLockedAlarmRuleIdSet();
            if (lockedIds.has(targetRuleId)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'EXISTING_ASSIGNMENT_LOCKED',
                error: \`Existing alarm rule "\${targetRuleId}" is permanently locked in standalone runtime.\`,
              });
            }
          } else if (pathname === '/api/modules/alarms/rules/bulk-toggle' && method === 'POST') {
            if (!enforceLicenseConfigMutationAllowed()) return;
            const rawBody = await readJsonRequestStrict(req);
            const lockedIds = getLockedAlarmRuleIdSet();
            const candidateIds = Array.isArray(rawBody?.ruleIds)
              ? rawBody.ruleIds
              : (Array.isArray(rawBody?.ids) ? rawBody.ids : []);
            for (const rawId of candidateIds) {
              const cleanId = String(rawId || '').trim();
              if (cleanId && lockedIds.has(cleanId)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'EXISTING_ASSIGNMENT_LOCKED',
                  error: \`Existing alarm rule "\${cleanId}" is permanently locked and cannot be bulk-toggled in standalone runtime.\`,
                });
              }
            }
            const handled = await modularRuntime.handle(createReplayJsonReq(req, rawBody), res, pathname, url);
            if (handled) return;
          } else if (pathname === '/api/modules/alarms/rules' && method === 'POST') {
            if (!enforceLicenseConfigMutationAllowed()) return;
            const rawBody = await readJsonRequestStrict(req);
            const incomingRules = Array.isArray(rawBody?.bulk)
              ? rawBody.bulk
              : (Array.isArray(rawBody?.rules) ? rawBody.rules : [rawBody]);
            for (const r of incomingRules) {
              const tag = String(r?.tagName || r?.tag_name || r?.tag || '').trim();
              if (tag && !runtimeLicense.tagExpansion.isTagAuthorized(tag)) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'TAG_NOT_COMMITTED',
                  error: \`Alarm rule tag "\${tag}" is not a committed licensed tag.\`,
                });
              }
            }
            const handled = await modularRuntime.handle(createReplayJsonReq(req, rawBody), res, pathname, url);
            if (handled) return;
          } else if (pathname === '/api/modules/historian/config' && (method === 'PUT' || method === 'POST')) {
            if (!enforceLicenseConfigMutationAllowed()) return;
            const rawBody = await readJsonRequestStrict(req);
            const fbState = runtimeLicense.tagExpansion.getStandaloneFeatureBuilderState();
            const lockedHistTags = Array.isArray(fbState?.lockedAssignments?.historian)
              ? fbState.lockedAssignments.historian
              : [];
            if (rawBody?.enabled !== undefined && !Boolean(rawBody.enabled)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'BUILTIN_FEATURE_LOCKED',
                error: 'Built-in Historian module cannot be disabled in standalone runtime.',
              });
            }
            if (Array.isArray(rawBody?.tags) || String(rawBody?.mode || '').toUpperCase() === 'SELECTED') {
              const nextSet = new Set((Array.isArray(rawBody?.tags) ? rawBody.tags : []).map((t) => String(t || '').trim()));
              for (const t of nextSet) {
                if (t && !runtimeLicense.tagExpansion.isTagAuthorized(t)) {
                  return sendJson(res, 403, {
                    ok: false,
                    code: 'TAG_NOT_COMMITTED',
                    error: \`Tag "\${t}" is not a committed licensed tag.\`,
                  });
                }
              }
              for (const lt of lockedHistTags) {
                if (!nextSet.has(lt)) {
                  return sendJson(res, 403, {
                    ok: false,
                    code: 'EXISTING_ASSIGNMENT_LOCKED',
                    error: \`Existing Historian tag "\${lt}" is permanently locked and cannot be removed.\`,
                  });
                }
              }
            }
            const handled = await modularRuntime.handle(createReplayJsonReq(req, rawBody), res, pathname, url);
            if (handled) return;
          } else if (
            pathname.startsWith('/api/modules/scheduler/schedules') ||
            pathname.startsWith('/api/modules/trends/views') ||
            pathname.startsWith('/api/modules/redundancy/')
          ) {
            // Phase 6 (L-3): Enforce safety-grace config lock on scheduler, trends views, and redundancy mutations
            if (!enforceLicenseConfigMutationAllowed()) return;
          }
        }
        const handled = await modularRuntime.handle(req, res, pathname, url);
        if (handled) return;
      }
    }

    // 4. SQLite Device Knowledge Catalog & Protocols API (requires authenticated session)
    if (pathname.startsWith('/api/v1/catalog/') || pathname === '/api/protocols') {
      if (!requireStandaloneSession()) return;
    }
    if (pathname === '/api/v1/catalog/status' && method === 'GET') {
      const ov = getCatalogOverview();
      return sendJson(res, 200, {
        ok: true,
        mode: 'MERGE_SQLITE_DEVICE_CATALOG',
        dbMounted: true,
        engine: 'node:sqlite',
        profileCount: ov.summary.profiles,
        modelCount: ov.summary.models,
        brandCount: ov.summary.brands,
        deviceTypeCount: ov.summary.deviceTypes,
        totalPointsCount: ov.summary.registerPoints,
        protocolCount: ov.summary.protocols,
        protocolPackageCount: ov.summary.protocolPackages,
      });
    }
    if (pathname === '/api/v1/catalog/overview' && method === 'GET') {
      return sendJson(res, 200, getCatalogOverview());
    }
    if (pathname === '/api/v1/catalog/search' && method === 'GET') {
      return sendJson(res, 200, searchCatalogProfiles({
        q: url.searchParams.get('q') || '',
        protocol: url.searchParams.get('protocol') || '',
        type: url.searchParams.get('type') || url.searchParams.get('family') || '',
        brand: url.searchParams.get('brand') || url.searchParams.get('vendor') || '',
      }));
    }
    if (pathname.startsWith('/api/v1/catalog/profile/') && method === 'GET') {
      const profileId = pathname.slice('/api/v1/catalog/profile/'.length);
      const detail = getCatalogProfileDetail(profileId);
      if (!detail) return sendJson(res, 404, { ok: false, error: \`Catalog profile "\${profileId}" not found.\` });
      return sendJson(res, 200, detail);
    }
    if (pathname === '/api/protocols' && method === 'GET') {
      return sendJson(res, 200, { ok: true, protocols: getProtocolCatalogList() });
    }

    // 5. Standalone Project & Device Config API (backed by data/runtime.sqlite)
    if (pathname === '/api/projects' && method === 'GET') {
      if (!requireStandaloneSession()) return;
      const meta = getProjectMetaRecord();
      const { config } = getCommConfigRecord();
      return sendJson(res, 200, {
        ok: true,
        projects: [{
          ...meta,
          deviceCount: config.devices.length,
          tagCount: config.mappings.length,
        }],
      });
    }

    if (pathname.startsWith('/api/projects/')) {
      if (!requireStandaloneSession()) return;
      const segs = pathname.slice('/api/projects/'.length).split('/').filter(Boolean);
      const subRoute = segs[1] || null;
      const subId = segs[2] || null;

      if (!subRoute && method === 'GET') {
        const meta = getProjectMetaRecord();
        const { config } = getCommConfigRecord();
        return sendJson(res, 200, {
          ok: true,
          project: { ...meta, deviceCount: config.devices.length, tagCount: config.mappings.length },
        });
      }

      if (subRoute === 'tag-limit' && !subId) {
        if (method === 'GET') {
          return sendJson(res, 200, { ok: true, ...getTagSummaryRecord() });
        }
        if (method === 'PUT') {
          if (!enforceStandaloneAdmin()) return;
          if (!enforceStandaloneFeature('device-config')) return;
          if (!enforceLicenseConfigMutationAllowed()) return;
          const body = await readJsonRequestStrict(req);
          const raw = body.tagLimit !== undefined ? body.tagLimit : body.tag_limit;
          let nextLimit = null;
          if (raw !== null && raw !== '' && raw !== undefined) {
            if (typeof raw === 'boolean' || typeof raw === 'object') {
              return sendJson(res, 400, { ok: false, code: 'INVALID_TAG_LIMIT', error: 'tagLimit must be a positive integer.' });
            }
            const parsedNum = Number(raw);
            if (!Number.isFinite(parsedNum) || !Number.isInteger(parsedNum) || parsedNum < 1) {
              return sendJson(res, 400, { ok: false, code: 'INVALID_TAG_LIMIT', error: 'tagLimit must be a finite positive integer >= 1.' });
            }
            nextLimit = parsedNum;
          }
          const verifiedLicCap = runtimeLicense?.isEnforced() ? runtimeLicense.getVerifiedTagLimit() : null;
          if (verifiedLicCap !== null && (nextLimit === null || nextLimit > verifiedLicCap)) {
            return sendJson(res, 403, {
              ok: false,
              code: 'LICENSE_TAG_LIMIT_EXCEEDED',
              error: \`Requested tag limit exceeds cryptographically verified license quota (\${verifiedLicCap} tags).\`,
              verifiedTagLimit: verifiedLicCap,
            });
          }
          // Phase 6.1 (H-7): In non-hardened standalone mode, block raising tagLimit above exported bundle cap or clearing to unlimited
          if (!runtimeLicense?.isEnforced() && INITIAL_BUNDLE_TAG_LIMIT !== null && (nextLimit === null || nextLimit > INITIAL_BUNDLE_TAG_LIMIT)) {
            return sendJson(res, 403, {
              ok: false,
              code: 'TAG_LIMIT_LOCKED_TO_BUNDLE',
              error: \`Requested tag limit exceeds bundled project tag limit (\${INITIAL_BUNDLE_TAG_LIMIT} tags).\`,
              bundleTagLimit: INITIAL_BUNDLE_TAG_LIMIT,
            });
          }
          if (runtimeLicense?.isEnforced() && runtimeLicense?.isActivated() && runtimeLicense.tagExpansion && nextLimit !== null) {
            const committedCount = runtimeLicense.tagExpansion.getQuotaSummary().committedCount;
            if (nextLimit < committedCount) {
              return sendJson(res, 403, {
                ok: false,
                code: 'COMMITTED_TAG_IMMUTABLE',
                error: \`Tag limit (\${nextLimit}) cannot be set below already committed tag count (\${committedCount}).\`,
              });
            }
          }
          const ts = nowIso();
          const meta = getProjectMetaRecord();
          storeDb.prepare('UPDATE runtime_project_meta SET tag_limit = ?, revision = ?, updated_at = ? WHERE project_id = ?')
            .run(nextLimit, meta.revision + 1, ts, PROJECT_ID);
          sealProjectMetaTagLimitMac(nextLimit, ts);
          persistOverrideSnapshot();
          if (typeof modularRuntime?.pgBridge?.syncProjectTopology === 'function') {
            Promise.resolve(
              modularRuntime.pgBridge.syncProjectTopology({
                commConfig: getProjectComm(),
                entitlementStore: modularRuntime.entitlementStore,
                featureConfig: getPersistedFeatureConfig(),
                projectMeta: getProjectMetaRecord(),
              })
            ).catch(() => {});
          }
          return sendJson(res, 200, { ok: true, ...getTagSummaryRecord() });
        }
      }

      if (subRoute === 'profile-points' && !subId && method === 'GET') {
        const profileId = url.searchParams.get('profileId') || url.searchParams.get('profile_id');
        const deviceId = url.searchParams.get('deviceId') || url.searchParams.get('device_id') || '';
        const detail = getCatalogProfileDetail(profileId);
        if (!detail) return sendJson(res, 404, { ok: false, error: 'Catalog profile not found.' });
        const { config } = getCommConfigRecord();
        const savedDevice = config.devices.find((d) => d.id === deviceId) || null;
        const deviceNameQ = (url.searchParams.get('deviceName') || url.searchParams.get('device_name') || '').trim();
        const device = savedDevice || {
          id: deviceId || 'dev',
          name: deviceNameQ || detail.profile?.model_name || 'Device',
          protocol: detail.profile?.protocol || 'modbus-tcp',
        };
        const existingDevMappings = config.mappings.filter((m) => m.deviceId === deviceId);
        const otherDeviceTags = new Set(
          config.mappings
            .filter((m) => m.deviceId !== deviceId)
            .map((m) => (typeof m?.tag === 'string' ? m.tag.trim() : ''))
            .filter(Boolean)
        );
        const entitledTags = getProjectEntitledTagSet();
        const enforced = Boolean(entitledTags);
        const areaMap = {
          holding_register: 'holding',
          input_register: 'input',
          coil: 'coil',
          discrete_input: 'discrete',
        };
        const usedPreviewTags = new Set(otherDeviceTags);
        const points = (detail.points || []).map((pt, idx) => {
          const preview = mapCatalogPointToMapping(device, pt, usedPreviewTags, idx);
          const matched = existingDevMappings.find((m) => {
            const mPointId = m.catalogPointId ?? m.profilePointId ?? m.pointId;
            if (mPointId !== undefined && mPointId !== null && String(mPointId) === String(pt.id)) {
              return true;
            }
            if (m.address !== undefined && preview.address !== undefined && Number(m.address) === Number(preview.address)) {
              const ptArea = pt.modbus ? (areaMap[pt.modbus.memoryArea] || pt.modbus.memoryArea) : preview.area;
              if (!ptArea || m.area === ptArea) return true;
            }
            if (m.tag === preview.tag) return true;
            if (pt.pointCode && typeof m.tag === 'string' && m.tag.toLowerCase().endsWith(\`.\${String(pt.pointCode).toLowerCase()}\`)) {
              return true;
            }
            return false;
          });
          const rawWireAddr = pt.modbus?.wireAddress;
          const hasWireAddress =
            rawWireAddr !== null &&
            rawWireAddr !== undefined &&
            rawWireAddr !== '' &&
            Number.isFinite(Number(rawWireAddr));
          const hexAddress = hasWireAddress
            ? \`0x\${Number(rawWireAddr).toString(16).toUpperCase().padStart(4, '0')}\`
            : (pt.nativeMapping?.displayAddress || pt.displayAddress || '');
          const wireAddress = hasWireAddress ? Number(rawWireAddr) : null;
          const originalAddress = pt.modbus
            ? (pt.modbus.originalAddress ?? hexAddress)
            : (pt.nativeMapping?.displayAddress || pt.displayAddress || '');
          const memoryArea = pt.modbus
            ? (pt.modbus.memoryArea || '')
            : (pt.nativeMapping?.mappingFields?.area || '');
          const displayAddress = originalAddress || hexAddress || '';
          const matchedTag = matched && typeof matched.tag === 'string' ? matched.tag.trim() : '';
          const previewTag = typeof preview?.tag === 'string' ? preview.tag.trim() : '';
          const isEntitled = !enforced
            || (matched
              ? Boolean(matchedTag && entitledTags.has(matchedTag))
              : Boolean(previewTag && !otherDeviceTags.has(previewTag) && entitledTags.has(previewTag)));
          const locked = enforced && !isEntitled;
          const alreadySaved = Boolean(matched && (!enforced || matched.enabled !== false));
          return {
            rowIndex: pt.sourceRowNumber ?? (idx + 1),
            pointId: pt.id,
            pointCode: pt.pointCode || \`PT_\${pt.id}\`,
            name: pt.name,
            unit: pt.unit || '',
            dataType: pt.dataType || preview.dataType || preview.type || 'uint16',
            access: pt.writeAllowed ? 'read-write' : 'read',
            hexAddress,
            wireAddress,
            originalAddress,
            memoryArea,
            displayAddress,
            defaultTagName: preview.tag,
            tagName: matched ? matched.tag : preview.tag,
            alreadySaved,
            entitled: isEntitled,
            locked,
          };
        });
        return sendJson(res, 200, {
          ok: true,
          profileId: Number(profileId),
          profile: detail.profile || null,
          enforced,
          points,
          tagSummary: getTagSummaryRecord(deviceId || null),
        });
      }

      if (subRoute === 'save-device' && !subId && method === 'POST') {
        if (!requireStandaloneSession()) return;
        if (!enforceLicenseConfigMutationAllowed()) return;
        const isAdmin = rbacSession.user.is_admin === true;
        const isCommissioningEngineer =
          !isAdmin &&
          isUserEngineerOrAdmin(rbacSession.user) &&
          Boolean(modularRuntime.rbacAdmin?.canUserAccessFeature?.(rbacSession.user, 'communication'));
        if (!isAdmin && !isCommissioningEngineer) {
          return sendJson(res, 403, {
            ok: false,
            code: 'FEATURE_FORBIDDEN',
            error: 'Access denied: device commissioning requires Admin or Engineer privileges with Communication permission.',
          });
        }
        const body = await readJsonRequestStrict(req);
        const { config } = getCommConfigRecord();
        const nextDevices = [...config.devices];
        const rawDev = body?.device && typeof body.device === 'object' ? body.device : {};
        const reqDevId = rawDev.id || crypto.randomUUID();
        const idx = nextDevices.findIndex((d) => d.id === reqDevId);
        const existingDev = idx >= 0 ? nextDevices[idx] : null;

        const entitledTags = getProjectEntitledTagSet();
        const enforced = Boolean(entitledTags);

        if (!isAdmin) {
          if (!existingDev) {
            return sendJson(res, 403, {
              ok: false,
              code: 'ADMIN_REQUIRED',
              error: 'Admin privileges required to create new devices in standalone runtime.',
            });
          }
          if (!modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, existingDev.id)) {
            return sendJson(res, 403, {
              ok: false,
              code: 'DEVICE_FORBIDDEN',
              error: \`Access denied: device "\${existingDev.id}" is not assigned to your account.\`,
            });
          }
          if (enforced && Array.isArray(body.selectedPoints) && body.selectedPoints.length > 0) {
            return sendJson(res, 403, {
              ok: false,
              code: 'TAG_ENTITLEMENT_REQUIRED',
              error: 'Modifying catalog tag selections is locked in standalone runtime. Apply a signed Ed25519 Unlock Key to enable additional tags.',
            });
          }
        }

        let device;
        if (!isAdmin && existingDev) {
          const engineerAllowedKeys = [
            'host', 'port', 'serialPath', 'baudRate', 'parity', 'dataBits', 'stopBits',
            'unitId', 'rack', 'slot', 'pollMs', 'timeoutMs', 'staleMs', 'driverConfig',
            'name', 'enabled', 'brokerUrl', 'endpointUrl', 'topic', 'qos', 'tls', 'username',
            'interRequestGapMs', 'retries', 'backoffMs',
          ];
          device = { ...existingDev };
          for (const k of engineerAllowedKeys) {
            if (Object.prototype.hasOwnProperty.call(rawDev, k) && rawDev[k] !== undefined) {
              device[k] = rawDev[k];
            }
          }
          device.id = existingDev.id;
          if (existingDev.protocol !== undefined) device.protocol = existingDev.protocol;
          if (existingDev.protocolVersion !== undefined) device.protocolVersion = existingDev.protocolVersion;
          if (existingDev.profileId !== undefined) device.profileId = existingDev.profileId;
          if (existingDev.modelId !== undefined) device.modelId = existingDev.modelId;
        } else {
          device = existingDev
            ? { ...existingDev, ...rawDev, id: existingDev.id }
            : { ...rawDev, id: reqDevId };
        }
        if (idx >= 0) nextDevices[idx] = device;
        else nextDevices.push(device);

        let nextMappings = [...config.mappings];
        if (Array.isArray(body.selectedPoints) && (isAdmin || !enforced)) {
          const existingDevMappings = nextMappings.filter((m) => m.deviceId === device.id);
          const preservedLockedMappings = enforced
            ? existingDevMappings.filter((m) => m.enabled === false && !entitledTags.has(String(m?.tag || '').trim()))
            : [];
          const otherDeviceMappings = nextMappings.filter((m) => m.deviceId !== device.id);
          const baseMappings = body.replaceDeviceMappings !== false
            ? [...otherDeviceMappings, ...preservedLockedMappings]
            : nextMappings;

          const detail = device.profileId ? getCatalogProfileDetail(device.profileId) : null;
          const ptById = new Map((detail?.points || []).map((p) => [String(p.id), p]));
          const existingDevByTag = new Map(existingDevMappings.map((m) => [String(m?.tag || '').trim(), m]));
          const usedTags = new Set(baseMappings.map((m) => m.tag));
          const added = [];
          for (let i = 0; i < body.selectedPoints.length; i += 1) {
            const sel = body.selectedPoints[i];
            const pt = ptById.get(String(sel?.pointId));
            const explicitTag = sel?.tagName && String(sel.tagName).trim() ? String(sel.tagName).trim() : '';
            if (!pt) {
              if (enforced && (!explicitTag || !entitledTags.has(explicitTag))) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'TAG_ENTITLEMENT_REQUIRED',
                  error: explicitTag
                    ? \`Tag "\${explicitTag}" is not entitled in this standalone runtime. Apply a signed Ed25519 Unlock Key to enable additional tags.\`
                    : 'Selected catalog point is not entitled in this standalone runtime. Apply a signed Ed25519 Unlock Key to enable additional tags.',
                });
              }
              continue;
            }
            const mapped = mapCatalogPointToMapping(device, pt, usedTags, i);
            if (explicitTag) {
              mapped.tag = explicitTag;
            }
            const cleanTag = String(mapped.tag || '').trim();
            if (enforced && !entitledTags.has(cleanTag)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'TAG_ENTITLEMENT_REQUIRED',
                error: \`Tag "\${cleanTag}" is not entitled in this standalone runtime. Apply a signed Ed25519 Unlock Key to enable additional tags.\`,
              });
            }
            const prevExisting = existingDevByTag.get(cleanTag);
            if (prevExisting?.id) {
              mapped.id = prevExisting.id;
            }
            usedTags.add(cleanTag);
            added.push(mapped);
          }

          const meta = getProjectMetaRecord();
          const candidateTotal = baseMappings.length + added.length;
          const verifiedLicCap = runtimeLicense?.isEnforced() ? runtimeLicense.getVerifiedTagLimit() : null;
          const effectiveTagLimit = verifiedLicCap !== null
            ? (meta.tagLimit !== null ? Math.min(meta.tagLimit, verifiedLicCap) : verifiedLicCap)
            : meta.tagLimit;
          if (effectiveTagLimit !== null && candidateTotal > effectiveTagLimit && (!enforced || candidateTotal > config.mappings.length)) {
            return sendJson(res, 400, {
              ok: false,
              code: 'TAG_LIMIT_EXCEEDED',
              error: \`Project tag limit (\${effectiveTagLimit}) exceeded.\`,
              tagLimit: effectiveTagLimit,
            });
          }
          nextMappings = [...baseMappings, ...added];
        }

        const authActor = String(rbacSession.user?.username || rbacSession.user?.id || 'engineer').trim().slice(0, 120);
        const phase5Active = Boolean(runtimeLicense?.isEnforced() && runtimeLicense?.isActivated());
        const saved = saveCommConfigRecord(
          { version: 1, devices: nextDevices, mappings: nextMappings },
          { allowAppendingNewTags: !phase5Active, actor: authActor }
        );
        return sendJson(res, 200, {
          ok: true,
          device,
          config: saved.config,
          tagSummary: getTagSummaryRecord(device.id),
        });
      }

      if (subRoute === 'devices' && subId && method === 'DELETE') {
        if (!enforceStandaloneFeature('device-config')) return;
        if (!enforceStandaloneEngineerOrAdmin('delete devices')) return;
        if (!rbacSession.user.is_admin && !modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, subId)) {
          return sendJson(res, 403, {
            ok: false,
            code: 'DEVICE_FORBIDDEN',
            error: \`Access denied: device "\${subId}" is not assigned to your account.\`,
          });
        }
        if (!enforceLicenseConfigMutationAllowed()) return;
        const { config } = getCommConfigRecord();
        const nextConfig = {
          version: 1,
          devices: config.devices.filter((d) => d.id !== subId),
          mappings: config.mappings.filter((m) => m.deviceId !== subId),
        };
        const authActor = String(rbacSession.user?.username || rbacSession.user?.id || 'engineer').trim().slice(0, 120);
        const saved = saveCommConfigRecord(nextConfig, { allowAppendingNewTags: false, actor: authActor });
        return sendJson(res, 200, { ok: true, config: saved.config, tagSummary: getTagSummaryRecord() });
      }
    }

    if (pathname === '/api/device-config') {
      if (!enforceStandaloneFeature('device-config')) return;
      if (method === 'GET') {
        return sendJson(res, 200, { ok: true, ...listDeviceConfigRecords() });
      }
      if (method === 'POST') {
        if (!enforceStandaloneEngineerOrAdmin('modify device configurations')) return;
        if (!enforceLicenseConfigMutationAllowed()) return;
        const body = await readJsonRequestStrict(req);
        const changes = Array.isArray(body.changes) ? body.changes : [];
        const colChanges = Array.isArray(body.column_changes) ? body.column_changes : [];
        if (!rbacSession.user.is_admin) {
          if (colChanges.length > 0) {
            return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required to modify custom columns.' });
          }
          for (const ch of changes) {
            if (ch?.action === 'create') {
              return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required to create new devices.' });
            }
            const targetDevId = String(ch?.id || '').trim();
            if (!targetDevId || !modularRuntime.rbacAdmin?.canUserAccessDevice?.(rbacSession.user, targetDevId)) {
              return sendJson(res, 403, {
                ok: false,
                code: 'DEVICE_FORBIDDEN',
                error: \`Access denied: device "\${targetDevId || 'unknown'}" is not assigned to your account.\`,
              });
            }
          }
        }
        const ts = nowIso();

        const { config } = getCommConfigRecord();
        const entitledTags = getProjectEntitledTagSet();
        const enforced = Boolean(entitledTags);
        const entitledDeviceIds = new Set();
        if (enforced) {
          const authByTag = getAuthoritativeBindingsMap();
          for (const tag of entitledTags) {
            const auth = authByTag.get(tag);
            if (auth?.deviceId) entitledDeviceIds.add(auth.deviceId);
          }
          for (const m of (config.mappings || [])) {
            const t = typeof m?.tag === 'string' ? m.tag.trim() : '';
            if (t && entitledTags.has(t) && m?.deviceId) entitledDeviceIds.add(m.deviceId);
          }
        }

        let nextDevices = [...config.devices];
        let nextMappings = [...config.mappings];
        const pendingDeletes = [];
        const pendingUpserts = [];

        for (const ch of changes) {
          if (ch.action === 'delete' && ch.id) {
            if (enforced && entitledDeviceIds.has(String(ch.id))) {
              throw makeHttpError(
                403,
                'TAG_BINDING_LOCKED',
                \`Cannot delete device "\${ch.id}" hosting entitled tags in standalone runtime.\`
              );
            }
            pendingDeletes.push(String(ch.id));
            nextDevices = nextDevices.filter((d) => d.id !== ch.id);
            nextMappings = nextMappings.filter((m) => m.deviceId !== ch.id);
          } else if (ch.action === 'create' || ch.action === 'update') {
            const id = String(ch.id || crypto.randomUUID());
            const existing = storeDb.prepare('SELECT * FROM runtime_device_configs WHERE id = ? AND project_id = ?').get(id, PROJECT_ID);
            const v = ch.values || {};
            const merged = {
              id,
              project_id: PROJECT_ID,
              device_name: String(v.device_name ?? existing?.device_name ?? 'Device').trim(),
              device_type: v.device_type !== undefined ? v.device_type : (existing?.device_type ?? null),
              brand: v.brand !== undefined ? v.brand : (existing?.brand ?? null),
              model: v.model !== undefined ? v.model : (existing?.model ?? null),
              protocol: v.protocol !== undefined ? v.protocol : (existing?.protocol ?? null),
              protocol_version: v.protocol_version !== undefined ? v.protocol_version : (existing?.protocol_version ?? null),
              slave_id: v.slave_id !== undefined ? v.slave_id : (existing?.slave_id ?? null),
              baud_rate: v.baud_rate !== undefined ? v.baud_rate : (existing?.baud_rate ?? null),
              parity: v.parity !== undefined ? v.parity : (existing?.parity ?? null),
              stop_bits: v.stop_bits !== undefined ? v.stop_bits : (existing?.stop_bits ?? null),
              data_bits: v.data_bits !== undefined ? v.data_bits : (existing?.data_bits ?? null),
              com_port: v.com_port !== undefined ? v.com_port : (existing?.com_port ?? null),
              device_host: v.device_host !== undefined ? v.device_host : (existing?.device_host ?? null),
              port: v.port !== undefined ? v.port : (existing?.port ?? null),
              enabled: v.enabled !== undefined ? (v.enabled === false || v.enabled === 'false' || v.enabled === 0 ? 0 : 1) : (existing?.enabled ?? 1),
              response_timeout_ms: v.response_timeout_ms !== undefined ? v.response_timeout_ms : (existing?.response_timeout_ms ?? null),
              inter_request_gap_ms: v.inter_request_gap_ms !== undefined ? v.inter_request_gap_ms : (existing?.inter_request_gap_ms ?? null),
              read_retries: v.read_retries !== undefined ? v.read_retries : (existing?.read_retries ?? null),
              backoff_ms: v.backoff_ms !== undefined ? v.backoff_ms : (existing?.backoff_ms ?? null),
              catalog_model_id: v.catalog_model_id !== undefined ? v.catalog_model_id : (existing?.catalog_model_id ?? null),
              catalog_profile_id: v.catalog_profile_id !== undefined ? v.catalog_profile_id : (existing?.catalog_profile_id ?? null),
              custom_values_json: v.custom_values !== undefined ? JSON.stringify(v.custom_values || {}) : (existing?.custom_values_json || '{}'),
              revision: Number(existing?.revision || 0) + 1,
              created_at: existing?.created_at || ts,
              updated_at: ts,
            };
            pendingUpserts.push(merged);
            const devIdx = nextDevices.findIndex((d) => d.id === id);
            const syncedCommDev = applyConfigRowToCommDevice(devIdx >= 0 ? nextDevices[devIdx] : null, merged);
            if (devIdx >= 0) nextDevices[devIdx] = syncedCommDev;
            else nextDevices.push(syncedCommDev);
          }
        }

        const updatedCommConfig = { version: 1, devices: nextDevices, mappings: nextMappings };
        if (runtimeLicense?.tagExpansion?.isCommitInFlight?.()) {
          throw makeHttpError(409, 'TAG_COMMIT_IN_PROGRESS', 'Another tag commit operation is already in progress.');
        }
        if (runtimeLicense?.isEnforced() && runtimeLicense?.isActivated() && runtimeLicense.tagExpansion) {
          runtimeLicense.tagExpansion.assertAppendOnlyMutation(updatedCommConfig, { allowAppendingNewTags: false });
        }
        assertCommConfigEntitled(updatedCommConfig);

        const currentComm = getRawCommConfigRecord();
        storeDb.exec('BEGIN IMMEDIATE');
        try {
          for (const cc of colChanges) {
            if (cc.action === 'create' && cc.label) {
              const label = String(cc.label).trim().slice(0, 80);
              const colKey = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || \`col_\${Date.now()}\`;
              storeDb.prepare(\`
                INSERT INTO runtime_device_custom_columns (id, project_id, col_key, label, revision, created_at)
                VALUES (?, ?, ?, ?, 1, ?)
              \`).run(crypto.randomUUID(), PROJECT_ID, colKey, label, ts);
            } else if (cc.action === 'delete' && cc.id) {
              storeDb.prepare('DELETE FROM runtime_device_custom_columns WHERE id = ? AND project_id = ?').run(cc.id, PROJECT_ID);
            }
          }
          for (const delId of pendingDeletes) {
            storeDb.prepare('DELETE FROM runtime_device_configs WHERE id = ? AND project_id = ?').run(delId, PROJECT_ID);
          }
          for (const row of pendingUpserts) {
            saveDeviceCfgRow(row);
          }
          storeDb.prepare(\`
            UPDATE runtime_project_comm SET config_json = ?, revision = ?, updated_at = ? WHERE project_id = ?
          \`).run(JSON.stringify(updatedCommConfig), currentComm.revision + 1, ts, PROJECT_ID);
          storeDb.exec('COMMIT');
        } catch (txErr) {
          try { storeDb.exec('ROLLBACK'); } catch {}
          throw txErr;
        }
        persistOverrideSnapshot();
        if (typeof modularRuntime?.pgBridge?.syncProjectTopology === 'function') {
          Promise.resolve(
            modularRuntime.pgBridge.syncProjectTopology({
              commConfig: updatedCommConfig,
              entitlementStore: modularRuntime.entitlementStore,
              featureConfig: getPersistedFeatureConfig(),
              projectMeta: getProjectMetaRecord(),
            })
          ).catch(() => {});
        }
        return sendJson(res, 200, { ok: true, ...listDeviceConfigRecords() });
      }
    }

    // 5b. Read-Only Design Runtime Scene & Safe Asset Serving API
    if (pathname === '/api/design-runtime/scene') {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      }
      if (!enforceStandaloneFeature('design-studio')) return;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!existsSync(DESIGN_SCENE_JSON_PATH)) {
        return sendJson(res, 404, {
          ok: false,
          code: 'DESIGN_SCENE_NOT_FOUND',
          error: 'No design scene was exported with this runtime.',
        });
      }
      const st = statSync(DESIGN_SCENE_JSON_PATH);
      if (!st.isFile()) {
        return sendJson(res, 404, {
          ok: false,
          code: 'DESIGN_SCENE_NOT_FOUND',
          error: 'No design scene was exported with this runtime.',
        });
      }
      const sceneBuf = readFileSync(DESIGN_SCENE_JSON_PATH);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', sceneBuf.length);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      res.end(sceneBuf);
      return;
    }

    if (pathname.startsWith('/api/design-runtime/assets/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      }
      if (!enforceStandaloneFeature('design-studio')) return;
      const rest = pathname.slice('/api/design-runtime/assets/'.length);
      const parts = rest.split('/');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return sendJson(res, 400, {
          ok: false,
          code: 'INVALID_ASSET_PATH',
          error: 'Invalid asset path. Expected /api/design-runtime/assets/:kind/:file.',
        });
      }
      const [kind, file] = parts;
      if (!DESIGN_ASSET_KINDS.has(kind) || !DESIGN_ASSET_FILE_RE.test(file)) {
        return sendJson(res, 400, {
          ok: false,
          code: 'INVALID_ASSET_PATH',
          error: 'Invalid design asset kind or filename.',
        });
      }
      const safeFile = file.toLowerCase();
      const kindDir = path.resolve(DESIGN_ASSETS_DIR, kind);
      const kindPrefix = kindDir.endsWith(path.sep) ? kindDir : kindDir + path.sep;
      const fullPath = path.resolve(kindDir, safeFile);
      if (!fullPath.startsWith(kindPrefix)) {
        return sendJson(res, 403, {
          ok: false,
          code: 'FORBIDDEN_PATH',
          error: 'Forbidden asset path.',
        });
      }
      if (!existsSync(fullPath)) {
        return sendJson(res, 404, {
          ok: false,
          code: 'ASSET_NOT_FOUND',
          error: 'Design asset not found.',
        });
      }
      let realKindDir;
      let realFullPath;
      try {
        realKindDir = realpathSync(kindDir);
        realFullPath = realpathSync(fullPath);
      } catch {
        return sendJson(res, 404, {
          ok: false,
          code: 'ASSET_NOT_FOUND',
          error: 'Design asset not found.',
        });
      }
      const realKindPrefix = realKindDir.endsWith(path.sep) ? realKindDir : realKindDir + path.sep;
      const cmpRealPath = process.platform === 'win32' ? realFullPath.toLowerCase() : realFullPath;
      const cmpRealPrefix = process.platform === 'win32' ? realKindPrefix.toLowerCase() : realKindPrefix;
      if (!cmpRealPath.startsWith(cmpRealPrefix)) {
        return sendJson(res, 403, {
          ok: false,
          code: 'FORBIDDEN_PATH',
          error: 'Forbidden asset path.',
        });
      }
      const st = statSync(realFullPath);
      if (!st.isFile()) {
        return sendJson(res, 404, {
          ok: false,
          code: 'ASSET_NOT_FOUND',
          error: 'Design asset not found.',
        });
      }
      const ext = path.extname(realFullPath).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      res.setHeader('Content-Length', st.size);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if (ext === '.svg') {
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      }
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const assetStream = createReadStream(realFullPath);
      assetStream.on('error', () => { if (!res.writableEnded) res.end(); });
      assetStream.pipe(res);
      return;
    }

    // 6. Static Assets (public/, css/, js/, modules/)
    if (method === 'GET' || method === 'HEAD') {
      const isHead = method === 'HEAD';
      if (pathname === '/' || pathname === '/index.html') {
        if (serveFileFromBase(res, PUBLIC_DIR, 'index.html', RUNTIME_STATIC_WEB_EXTS, isHead)) return;
      }
      if (pathname.startsWith('/css/')) {
        if (serveFileFromBase(res, CSS_DIR, pathname.slice('/css/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
      }
      // Serve bundled runtime JS assets (including /js/wincc-icons.js, /js/utils.js, and /js/project-tree-grouping.js).
      if (pathname.startsWith('/js/')) {
        if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'js'), pathname.slice('/js/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
      }
      // Serve bundled display-profile domain & presentation assets (<25 KB) for all standalone SCADA views.
      if (pathname.startsWith('/display-profile/')) {
        if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'display-profile'), pathname.slice('/display-profile/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
      }
      // Serve bundled startup-view pure domain resolver (<10 KB) for deterministic client startup view selection.
      if (pathname.startsWith('/startup-view/')) {
        if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'startup-view'), pathname.slice('/startup-view/'.length), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
      }
      if (pathname.startsWith('/modules/')) {
        if (serveFileFromBase(res, MODULES_DIR, pathname.slice('/modules/'.length), RUNTIME_MODULE_UI_EXTS, isHead)) return;
        if (pathname.startsWith('/modules/_core/geometry3d/')) {
          if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'design-runtime', 'geometry3d'), pathname.slice('/modules/_core/geometry3d/'.length), RUNTIME_MODULE_UI_EXTS, isHead)) return;
        }
        if (pathname.startsWith('/modules/_core/walk3d/')) {
          if (serveFileFromBase(res, path.join(PUBLIC_DIR, 'design-runtime', 'walk3d'), pathname.slice('/modules/_core/walk3d/'.length), RUNTIME_MODULE_UI_EXTS, isHead)) return;
        }
      }
      if (serveFileFromBase(res, PUBLIC_DIR, pathname.slice(1), RUNTIME_STATIC_WEB_EXTS, isHead)) return;
    }

    sendJson(res, 404, { ok: false, error: \`Not found: \${pathname}\` });
  } catch (error) {
    if (!res.writableEnded && !res.destroyed) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      const safeMsg = status >= 500 ? 'Internal server error.' : String(error?.message || error || 'Request failed.').slice(0, 600);
      const errPayload = { ok: false, error: safeMsg };
      if (status < 500 && error?.code) errPayload.code = error.code;
      sendJson(res, status, errPayload);
    }
  }
});

server.listen(PORT, HOST, () => {
  const meta = getProjectMetaRecord();
  const mods = modularRuntime ? [...modularRuntime.modules.keys()] : [];
  console.log(\`[MERGE SCADA RUNTIME] URL:     http://\${HOST}:\${PORT}/\`);
  console.log(\`[MERGE SCADA RUNTIME] Project: \${meta.name} (\${meta.id})\`);
  if (runtimeLicense?.isEnforced()) {
    const lic = runtimeLicense.getHealthSummary();
    console.log(\`[MERGE SCADA RUNTIME] License: \${lic.mode} (activated=\${lic.activated}, verifiedTagLimit=\${lic.verifiedTagLimit ?? 'pending'})\`);
  }
  console.log(\`[MERGE SCADA RUNTIME] Modules: \${mods.length ? mods.join(', ') : (runtimeLicense?.isEnforced() && !runtimeLicense.isRuntimeAllowedToStart() ? '(gated pending activation)' : '(connectivity only)')}\`);
  console.log(\`[MERGE SCADA RUNTIME] SQLite:  \${RUNTIME_DB_PATH}\`);
  const runtimeFeatures = getPersistedFeatureConfig();
  if (
    (runtimeFeatures?.modules?.['ask-ai'] === true || mods.includes('ask-ai')) &&
    String(runtimeFeatures?.askAi?.dbEngine || 'sqlite').toLowerCase() !== 'postgres'
  ) {
    console.log(\`[MERGE SCADA RUNTIME] Ask AI DB: SQLite (\${path.join(DATA_DIR, 'ask-ai.sqlite')})\`);
  }
  if (modularRuntime?.pgBridge) {
    console.log(\`[MERGE SCADA RUNTIME] PG16:    CONNECTED (projectId=\${modularRuntime.pgBridge.pgProjectId}, modules=\${modularRuntime.pgBridge.enabledPgModules.join(', ') || 'core'})\`);
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(\`[MERGE SCADA RUNTIME] Received \${signal}, shutting down cleanly...\`);
  await new Promise((resolve) => {
    try {
      server.close(() => resolve());
      setTimeout(resolve, 3000).unref?.();
    } catch {
      resolve();
    }
  });
  try { runtimeLicense?.close?.(); } catch {}
  try { if (modularRuntime) await modularRuntime.close(); } catch {}
  try { if (mergeCommApi) await mergeCommApi.close(); } catch {}
  try { storeDb.close(); } catch {}
  process.exit(0);
}

process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
`;
}

/**
 * 5. Standalone public/index.html — Siemens TIA Portal / WinCC RT Professional 4-zone shell.
 *
 * @param {{ project?: Record<string, any> }} [options]
 * @returns {string}
 */
export function buildRuntimeHtmlSource({ project = {} } = {}) {
  const titleName = escHtml(project?.name || 'MERGE SCADA Runtime');
  const projId = escHtml(project?.id || 'runtime');

  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${titleName} — MERGE SCADA Standalone Runtime</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='2' fill='%231c2026'/%3E%3Crect x='4' y='5' width='4.5' height='22' fill='%232d5991'/%3E%3Cpolyline points='12,25 12,7 18.5,18 25,7 25,25' stroke='%23eef2f6' stroke-width='2.4' fill='none' stroke-linecap='square'/%3E%3Crect x='23' y='23' width='4' height='4' fill='%23df8220'/%3E%3C/svg%3E" />
  <link rel="stylesheet" href="/css/tokens.css" />
  <link rel="stylesheet" href="/css/workstation.css" />
  <link rel="stylesheet" href="/css/wincc-tia.css" />
  <link rel="stylesheet" href="/display-profile/presentation/styles.css" />
  <link rel="stylesheet" href="/modules/comm-device-picker/presentation/devicePicker.css" />
  <script type="importmap">
  {
    "imports": {
      "three": "/vendor/three/three.module.min.js",
      "three/addons/": "/vendor/three/addons/",
      "three/addons/loaders/GLTFLoader.js": "/vendor/three/GLTFLoader.js",
      "three/addons/controls/TransformControls.js": "/vendor/three/TransformControls.js",
      "three/addons/utils/BufferGeometryUtils.js": "/vendor/three/BufferGeometryUtils.js"
    }
  }
  </script>
  <style>
    .rt-tb-user {
      display: none;
      align-items: center;
      gap: 4px;
      height: 17px;
      padding: 0 6px;
      border-radius: 1px;
      border: 1px solid #4c5666;
      background: #272d37;
      color: #dce3ec;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .rt-tb-logout {
      display: none;
      align-items: center;
      gap: 4px;
      height: 17px;
      padding: 0 6px;
      border-radius: 1px;
      border: 1px solid #4c5666;
      background: #2b323d;
      color: #eef2f6;
      font-family: inherit;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    .rt-tb-logout:hover {
      background: #3a4454;
      border-color: #6b7a90;
      color: #ffffff;
    }
    .rt-alarm-btn.crit {
      background: #fceaea;
      border-color: #df8686;
      color: #c42b2b;
      font-weight: 700;
    }
    .rt-alarm-btn.crit:hover {
      background: #f9dcdc;
      border-color: #c42b2b;
      color: #9c1f1f;
    }
    .rt-horn-btn.sounding {
      background: #fdf2e3;
      border-color: #df9a4c;
      color: #8a4606;
      font-weight: 700;
    }
    .rt-horn-btn.sounding:hover {
      background: #fbe6cb;
      border-color: #b8610d;
      color: #6b3605;
    }
    .rt-horn-btn.locked {
      background: #fceaea;
      border-color: #df8686;
      color: #c42b2b;
      font-weight: 700;
    }
    .rt-horn-btn.locked:hover {
      background: #f9dcdc;
      border-color: #c42b2b;
      color: #9c1f1f;
    }
    .rt-horn-btn.silenced {
      background: #e8edf4;
      border-color: #8c97a8;
      color: #4a5869;
      font-weight: 600;
    }
    /* Compact ISA-18.2 zone alarm rollup indicator inside Design Studio sidebar sub-tree */
    .rt-zone-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
      margin-left: auto;
      background: #2f9e44;
      border: 1px solid rgba(0, 0, 0, 0.18);
    }
    .rt-zone-dot.crit { background: #d92d20; }
    .rt-zone-dot.high { background: #f79009; }
    .rt-zone-dot.med  { background: #eab308; }
    .rt-zone-dot.low  { background: #0284c7; }
    .rt-zone-dot.ok   { background: #2f9e44; opacity: 0.72; }
    .rt-zone-dot.unack-pulse {
      animation: rtZoneAlarmPulse 0.9s steps(2, start) infinite;
    }
    @keyframes rtZoneAlarmPulse {
      50% { opacity: 0.2; }
    }
    .rt-sb-footer {
      flex-shrink: 0;
      background: #e8edf4;
      border-top: 1px solid #7d8898;
      padding: 5px 7px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      font-size: 10.5px;
      color: #2c3d52;
    }
    .rt-sb-footer-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .rt-modal-card {
      width: min(700px, 94vw);
      max-height: 86vh;
      display: flex;
      flex-direction: column;
      background: #f4f6f9;
      border: 1px solid #596678;
      border-radius: 1px;
      box-shadow: 0 8px 28px rgba(15, 23, 36, 0.36);
      overflow: hidden;
      color: #1b222c;
    }
    .rt-modal-body {
      padding: 10px 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 9px;
      background: #f4f6f9;
    }
    #rtRedundancyPill[hidden],
    #rtRedundancyStatusSeg[hidden] {
      display: none !important;
    }
    .rt-tree-mode-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      margin-left: auto;
      flex-shrink: 0;
    }
    .rt-tree-mode-btn {
      height: 15px;
      padding: 0 4px;
      border: 1px solid #8c97a8;
      border-radius: 1px;
      background: #eef2f7;
      color: #364252;
      font-family: inherit;
      font-size: 9px;
      font-weight: 600;
      line-height: 13px;
      cursor: pointer;
    }
    .rt-tree-mode-btn:hover {
      background: #dce5f0;
      border-color: #596678;
      color: #1b222c;
    }
    .rt-tree-mode-btn.active {
      background: #2d5991;
      border-color: #1d406b;
      color: #ffffff;
    }
    .rt-sub-wrap {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: #f4f6f9;
      min-height: 100%;
    }
    .rt-sub-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
      gap: 8px;
    }
    .rt-sub-kpi {
      background: #ffffff;
      border: 1px solid #b8c2d1;
      border-radius: 1px;
      padding: 7px 9px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .rt-sub-kpi-lbl {
      font-size: 10px;
      font-weight: 600;
      color: #596678;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .rt-sub-kpi-val {
      font-size: 16px;
      font-weight: 700;
      color: #1d406b;
    }
    .rt-sub-feat-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
      gap: 6px;
    }
    .rt-sub-feat-card {
      background: #f8fafc;
      border: 1px solid #c8d0dc;
      border-radius: 1px;
      padding: 6px 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      color: #1b222c;
    }
    .rt-sub-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
      background: #ffffff;
    }
    .rt-sub-table th,
    .rt-sub-table td {
      padding: 4px 7px;
      border: 1px solid #ccd4df;
      text-align: left;
      vertical-align: middle;
    }
    .rt-sub-table th {
      background: #e5ebf3;
      color: #243244;
      font-weight: 700;
      font-size: 10.5px;
    }
    .rt-sub-table tr.is-focus td {
      background: #dce8f8;
    }
    .rt-sub-scene-stage {
      background: #eef2f7;
      border: 1px solid #8c97a8;
      border-radius: 1px;
      overflow: auto;
      min-height: 360px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 8px;
    }
  </style>
</head>
<body>
<div class="tia-shell" id="appShell">
  <!-- ==================== 1. WINDOW TITLEBAR ==================== -->
  <header class="tia-titlebar">
    <div class="tia-titlebar-left">
      <span class="tia-titlebar-brand">
        <span data-tia-icon="brand" data-tia-icon-size="14" style="display:inline-flex;align-items:center;">
          <svg class="tia-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="13" stroke="currentColor"/><rect x="3" y="3" width="2.2" height="10" fill="#2d5991" stroke="none"/><polyline points="6.8,12 6.8,4 9.6,8.8 12.4,4 12.4,12" stroke="currentColor"/><rect x="11.3" y="11" width="1.8" height="1.8" fill="#df8220" stroke="none"/></svg>
        </span>
        <span>MERGE SCADA RT</span>
      </span>
      <span class="tia-titlebar-path" id="rtProjectName" title="Standalone SCADA Project">- ${titleName}</span>
      <span class="tia-online-pill" id="rtOnlinePill" title="Live Industrial Device Communication Status">
        <span class="tia-online-dot"></span>
        <span id="rtOnlineText">STANDBY · LIVE I/O</span>
      </span>
    </div>
    <div class="tia-titlebar-right">
      <span class="rt-tb-user" id="rtUserBadge" title="Authenticated Operator / Admin"></span>
      <button type="button" class="rt-tb-logout" id="rtLogoutBtn" title="Sign Out">
        <span data-tia-icon="logout" data-tia-icon-size="12"></span>
        <span>Logout</span>
      </button>
      <span class="mono" id="rtClock" style="margin-left:4px;color:#cbd4df;">00:00:00</span>
    </div>
  </header>

  <!-- ==================== 2. COMPACT SILVER-SLATE TOOLBAR ==================== -->
  <div class="tia-toolbar" role="toolbar" aria-label="WinCC Runtime Toolbar">
    <div class="tia-toolbar-left">
      <button type="button" class="tia-tb-btn" id="rtSidebarToggleBtn" title="Toggle Project Tree Sidebar" aria-label="Toggle Project Tree">
        <span data-tia-icon="sidebar-toggle" data-tia-icon-size="14"></span>
        <span>Project Tree</span>
      </button>
      <span class="tia-tb-sep" aria-hidden="true"></span>
      <button type="button" class="tia-tb-btn rt-alarm-btn" id="rtAlarmChip" title="Active ISA-18.2 Alarms">
        <span id="rtAlarmIcon" data-tia-icon="feature-alarms" data-tia-icon-size="14"></span>
        <span id="rtAlarmText">0 ALARMS</span>
      </button>
      <button type="button" class="tia-tb-btn rt-horn-btn" id="rtHornBtn" style="display:none;" title="ISA-18.2 Alarm Horn Control">
        <span id="rtHornIcon" style="display:inline-flex;align-items:center;"></span>
        <span id="rtHornText">SILENCE HORN</span>
      </button>
      <span class="tia-tb-sep" aria-hidden="true"></span>
      <span class="tia-badge" id="rtDbChip" title="Local Node.js SQLite WAL Storage">SQLITE WAL</span>
      <span class="tia-badge" id="rtLicensePill" style="display:none;" title="Runtime License Status"></span>
      <button type="button" class="tia-tb-btn" id="rtUnlockTagLimitBtn" style="display:none;" title="Unlock Tag Limit, Multi-Device Selection &amp; Feature Builder (Admin/Engineer)">
        <span data-tia-icon="unlock" data-tia-icon-size="14"></span>
        <span>Unlock Tag Limit</span>
      </button>
      <button type="button" class="tia-btn" id="rtRedundancyPill" hidden title="High Availability Cluster Status"></button>
      <button type="button" class="tia-tb-btn" id="rtEntitlementBtn" style="display:none;" title="Engineer Entitlement Unlock Console (Ctrl+Shift+E)">
        <span data-tia-icon="unlock" data-tia-icon-size="14"></span>
        <span>Unlock Key</span>
      </button>
      <button type="button" class="tia-tb-btn" id="rtAdminDashBtn" style="display:none;" title="Open Administration Dashboard">
        <span data-tia-icon="feature-rbac" data-tia-icon-size="14"></span>
        <span>Admin</span>
      </button>
    </div>
    <div class="tia-toolbar-right" style="display:flex;align-items:center;gap:6px;">
      <!-- M-6: One-click chromeless HMI fullscreen / kiosk toggle for Go/Run & browser operator sessions -->
      <button type="button" class="tia-tb-btn" id="rtFullscreenBtn" title="Toggle Chromeless HMI Fullscreen" aria-pressed="false">
        <span id="rtFullscreenIcon" style="display:inline-flex;align-items:center;" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"><polyline points="2,6 2,2 6,2"/><polyline points="10,2 14,2 14,6"/><polyline points="14,10 14,14 10,14"/><polyline points="6,14 2,14 2,10"/></svg>
        </span>
        <span id="rtFullscreenLabel">Fullscreen</span>
      </button>
      <span class="tia-brand-portal">PORTAL · WinCC RT</span>
    </div>
  </div>

  <!-- ==================== 3. WORKSPACE ==================== -->
  <div class="tia-workspace">
    <!-- Far-Left Vertical Rail -->
    <nav class="tia-left-rail" aria-label="Workspace Vertical Rail">
      <button type="button" class="tia-rail-tab" id="rtRailTreeBtn" title="Toggle Project Tree Sidebar">Project Tree</button>
    </nav>

    <!-- Left Collapsible Project Tree Sidebar (starts collapsed on launch; click "Project Tree" to expand) -->
    <aside class="tia-sidebar collapsed" id="rtSidebar" aria-label="Project Tree Navigation">
      <div class="tia-pane-header">
        <span class="tia-pane-header-left">
          <span data-tia-icon="project" data-tia-icon-size="13"></span>
          <span class="tia-pane-header-title">Project tree</span>
        </span>
        <span class="tia-pane-header-right">
          <button type="button" class="tia-pane-action-btn" id="rtTreeExpandAllBtn" title="Expand all groups">
            <span data-tia-icon="expand" data-tia-icon-size="12"></span>
          </button>
          <button type="button" class="tia-pane-action-btn" id="rtTreeCollapseAllBtn" title="Collapse all groups">
            <span data-tia-icon="collapse" data-tia-icon-size="12"></span>
          </button>
          <button type="button" class="tia-pane-action-btn" id="rtTreeHideBtn" title="Hide Project tree">
            <span data-tia-icon="sidebar-toggle" data-tia-icon-size="12"></span>
          </button>
        </span>
      </div>

      <div class="tia-subbar" style="min-height:22px;padding:2px 6px;">
        <span id="rtTreeScopeLabel" style="font-size:10.5px;color:#364252;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${titleName}</span>
        <span class="tia-badge" id="rtModCount" style="height:16px;font-size:9.5px;">0 MOD</span>
      </div>

      <div class="tia-tree-scroll" id="rtSidebarNav" role="tree" aria-label="Runtime Navigation Tree"></div>

      <div class="rt-sb-footer">
        <div class="rt-sb-footer-row">
          <span style="color:#596678;">Project</span>
          <span class="mono" id="rtSbProjId" style="color:#1d406b;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${projId}</span>
        </div>
        <div class="rt-sb-footer-row" id="sbStorageFooterRow" style="user-select:none;cursor:default;">
          <span style="color:#596678;">Storage</span>
          <span class="mono" id="sbStorageVal" style="color:#1f7a3e;font-weight:700;">SQLite WAL</span>
        </div>
      </div>
    </aside>

    <!-- Center Active Editor Pane -->
    <div class="tia-center">
      <div class="tia-editor-pane">
        <div class="tia-pane-header active-editor" id="rtEditorHeader">
          <span class="tia-pane-header-left">
            <span id="rtEditorIcon" data-tia-icon="project" data-tia-icon-size="13"></span>
            <span class="tia-pane-header-title" id="rtEditorBreadcrumb">${titleName} · Runtime</span>
          </span>
          <span class="tia-pane-header-right">
            <span class="tia-badge" id="rtEditorStateBadge" style="background:rgba(255,255,255,0.14);border-color:rgba(255,255,255,0.32);color:#ffffff;">STANDBY</span>
          </span>
        </div>

        <main class="tia-editor-scroll" id="rtMainStage">
          <section class="view-pane" id="view-mod-host"></section>
          <section class="view-pane" id="view-comm"></section>
          <section class="view-pane" id="view-device-config"></section>
        </main>
      </div>
    </div>
  </div>

  <!-- ==================== 4. BOTTOM DARK STATUS BAR ==================== -->
  <footer class="tia-statusbar">
    <div class="tia-status-left">
      <span class="tia-win-tab active" id="rtStatusViewTab">
        <span id="rtStatusViewIcon" data-tia-icon="project" data-tia-icon-size="12"></span>
        <span id="rtStatusViewLabel">Runtime</span>
      </span>
    </div>
    <div class="tia-status-right">
      <span class="tia-status-seg" id="rtRedundancyStatusSeg" hidden style="cursor:pointer" title="Open High Availability Diagnostics"></span>
      <span class="tia-status-seg">
        <span id="rtStatusIoIcon" data-tia-icon="comm" data-tia-icon-size="12"></span>
        <span id="rtStatusIoText">0/0 PLCs · 0/0 Good Tags</span>
      </span>
      <span class="tia-status-seg">
        <span id="rtStatusIcon" class="tia-icon-ok" data-tia-icon="check" data-tia-icon-size="12"></span>
        <span id="rtStatusText">WinCC RT Ready · SQLite WAL</span>
      </span>
    </div>
  </footer>
</div>

<!-- ==================== ENGINEER ENTITLEMENT UNLOCK CONSOLE (Ctrl+Shift+E) ==================== -->
<div class="scrim" id="rtEntitlementScrim" role="dialog" aria-modal="true" aria-labelledby="entModalTitle" aria-hidden="true">
  <div class="rt-modal-card">
    <div class="tia-pane-header active-editor" style="height:28px;min-height:28px;padding:0 8px;">
      <span class="tia-pane-header-left">
        <span data-tia-icon="unlock" data-tia-icon-size="13"></span>
        <span class="tia-pane-header-title" id="entModalTitle">Engineer Entitlement Unlock Console</span>
        <span class="tia-badge" style="background:rgba(255,255,255,0.14);border-color:rgba(255,255,255,0.32);color:#ffffff;">ED25519 VERIFIED</span>
      </span>
      <span class="tia-pane-header-right">
        <button type="button" class="tia-pane-action-btn" id="entCloseBtn" title="Close (Esc)" aria-label="Close">
          <span data-tia-icon="close" data-tia-icon-size="13"></span>
        </button>
      </span>
    </div>

    <div class="rt-modal-body">
      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;"><span data-tia-icon="diagnostics" data-tia-icon-size="13"></span><span>Runtime Integrity Summary</span></span>
          <span class="tia-badge ok" id="entIntegrityBadge">VERIFIED</span>
        </div>
        <dl class="tia-prop-grid">
          <dt>Project ID</dt>
          <dd class="mono" id="entProjId" style="font-weight:700;color:#1d406b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${projId}</dd>
          <dt>Ed25519 Key Fingerprint</dt>
          <dd class="mono" id="entKeyFp" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">—</dd>
          <dt>Applied Signed Grants</dt>
          <dd class="mono" id="entGrantCount" style="font-weight:700;">0</dd>
        </dl>
      </div>

      <div id="entTargetHintBanner" class="tia-alert-banner info" style="display:none;margin-bottom:0;" role="note"></div>
      <div id="entErrorBanner" class="tia-alert-banner crit" style="display:none;margin-bottom:0;" role="alert"></div>
      <div id="entSuccessBanner" class="tia-alert-banner ok" style="display:none;margin-bottom:0;flex-direction:column;align-items:flex-start;gap:3px;" role="status"></div>

      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;"><span data-tia-icon="feature-unlock" data-tia-icon-size="13"></span><span>Apply Signed Unlock Key</span></span>
          <span style="font-size:10px;font-weight:500;color:#596678;text-transform:none;">Zero restart · zero dropped PLC sessions</span>
        </div>

        <div class="tia-split-two" style="margin-bottom:8px;">
          <div style="display:flex;flex-direction:column;gap:4px;">
            <label for="entFileInput" style="font-size:10.5px;font-weight:700;color:#2c3d52;">Upload Signed Key File (.ngxunlock / .json / .txt)</label>
            <input type="file" id="entFileInput" accept=".ngxunlock,.json,.txt" class="tia-input" style="height:auto;padding:3px 5px;font-size:11px;" />
            <div id="entFileStatus" style="font-size:10px;color:#596678;min-height:13px;"></div>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;">
            <label for="entActorInput" style="font-size:10.5px;font-weight:700;color:#2c3d52;">Engineer Name</label>
            <input type="text" id="entActorInput" class="tia-input" value="Field Engineer" maxlength="120" placeholder="Enter commissioning engineer name" />
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px;">
          <label for="entTokenInput" style="font-size:10.5px;font-weight:700;color:#2c3d52;">Signed Unlock Token or Grant JSON</label>
          <textarea id="entTokenInput" class="tia-textarea" rows="4" placeholder="Paste NGX-UNLOCK:... base64url token or signed { &quot;payload&quot;: ..., &quot;signature&quot;: ... } JSON"></textarea>
        </div>

        <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;">
          <button type="button" class="tia-btn" id="entRefreshBtn">
            <span data-tia-icon="refresh" data-tia-icon-size="13"></span>
            <span>Refresh Integrity</span>
          </button>
          <button type="button" class="tia-btn" id="entCancelBtn">Close</button>
          <button type="button" class="tia-btn primary" id="entApplyBtn">
            <span data-tia-icon="check" data-tia-icon-size="13"></span>
            <span>Verify &amp; Apply Signed Unlock Key</span>
          </button>
        </div>
      </div>

      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span>Applied Signed Grants</span>
        </div>
        <div id="entGrantsList" style="display:flex;flex-direction:column;gap:4px;max-height:150px;overflow-y:auto;"></div>
      </div>
    </div>
  </div>
</div>

<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script type="module" src="/js/runtime-app.js"></script>
</body>
</html>
`;
}

/**
 * 6. Standalone public/js/store.js shim (~35 lines).
 * Exports state, showToast, logAudit so view-merge-comm.js and view-device-config.js run untouched.
 *
 * @returns {string}
 */
export function buildRuntimeStoreShimSource() {
  return `// Lightweight runtime store shim for standalone exported MERGE SCADA projects.
// Allows view-merge-comm.js and view-device-config.js to run untouched without builder state.

export const state = {
  activeView: '',
  activeProjectId: '',
  theme: 'dark',
  role: 'operator',
  audit: [],
};

let toastTimer = null;

export function showToast(msg, durationMs = 3400) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = String(msg ?? '');
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, durationMs);
}

export function logAudit(action, detail = '') {
  const entry = { ts: new Date().toISOString(), action: String(action || 'EVENT'), detail: String(detail || '') };
  state.audit.unshift(entry);
  if (state.audit.length > 200) state.audit.length = 200;
  return entry;
}
`;
}

/**
 * 7. Standalone public/js/runtime-app.js source code.
 * Bootstraps from /api/runtime/bootstrap, renders WinCC TIA Portal 4-zone shell with ONLY enabled
 * SCADA modules + Connectivity + Administration (RBAC-filtered), manages dynamic /modules/<id>/ui.js
 * mounting + unmountModule cleanup, live online indicator, alarm polling, and entitlement unlock modal.
 *
 * @returns {string}
 */
export function buildRuntimeAppJsSource() {
  return `// MERGE AI SCADA Standalone Runtime — Siemens TIA Portal / WinCC RT Professional Shell Controller
import { state, showToast } from './store.js';
import { renderCollectors } from './view-merge-comm.js';
import { renderDeviceConfig } from './view-device-config.js';
import { winccIcon } from '/js/wincc-icons.js';

const VIEW_ICON_KEY = {
  'real-time-overview': 'feature-overview',
  'alarms': 'feature-alarms',
  'historian': 'feature-historian',
  'trends': 'feature-trends',
  'trends:single': 'feature-trends',
  'trends:multi': 'feature-trends',
  'reports': 'feature-reports',
  'event-log': 'feature-event-log',
  'tag-list': 'feature-tag-list',
  'scheduler': 'feature-scheduler',
  'recipes': 'feature-recipes',
  'ask-ai': 'feature-ask-ai',
  'redundancy': 'redundancy',
  'design-studio': 'feature-design',
  'comm': 'comm',
  'device-config': 'devices',
  'admin-dashboard': 'feature-rbac',
  'user-management': 'user',
  'role-management': 'properties',
};

const STATIC_VIEW_LABELS = {
  'trends:single': 'Trends · Single Device & Parameter',
  'trends:multi': 'Trends · Multi Device & Parameter',
  'comm': 'Communication & Tags',
  'device-config': 'Device Config',
  'admin-dashboard': 'Admin Dashboard',
  'user-management': 'Users',
  'role-management': 'Roles',
};

const FALLBACK_PROTOCOL_LABELS = {
  'modbus-rtu': 'Modbus RTU (RS485)',
  'modbus-rtu-rs485': 'Modbus RTU (RS485)',
  'modbus-rs485': 'Modbus RTU (RS485)',
  'modbus_rtu': 'Modbus RTU (RS485)',
  'modbus_rtu_rs485': 'Modbus RTU (RS485)',
  'rtu': 'Modbus RTU (RS485)',
  'rs485': 'Modbus RTU (RS485)',
  'rs-485': 'Modbus RTU (RS485)',
  'modbus-tcp': 'Modbus TCP',
  'modbus_tcp': 'Modbus TCP',
  'modbus-tcp-ip': 'Modbus TCP',
  'modbus-ascii': 'Modbus ASCII',
  'modbus_ascii': 'Modbus ASCII',
  'siemens-s7': 'Siemens S7',
  'siemens_s7': 'Siemens S7',
  's7': 'Siemens S7',
  's7-tcp': 'Siemens S7',
  'opc-ua-native': 'OPC UA',
  'opc-ua': 'OPC UA',
  'opc_ua': 'OPC UA',
  'opcua': 'OPC UA',
  'mqtt': 'MQTT',
  'mqtts': 'MQTT',
  'bacnet-mstp': 'BACnet MS/TP',
  'bacnet_mstp': 'BACnet MS/TP',
  'bacnet-ms-tp': 'BACnet MS/TP',
  'bacnet-ip': 'BACnet/IP',
  'bacnet_ip': 'BACnet/IP',
  'dnp3-tcp': 'DNP3 TCP',
  'dnp3_tcp': 'DNP3 TCP',
  'dnp3-serial': 'DNP3 Serial',
  'dnp3_serial': 'DNP3 Serial',
  'ethernet-ip': 'EtherNet/IP',
  'ethernet_ip': 'EtherNet/IP',
  'eip': 'EtherNet/IP',
  'slmp-tcp': 'SLMP TCP',
  'slmp_tcp': 'SLMP TCP',
  'slmp': 'SLMP TCP',
  'mc-protocol': 'SLMP TCP',
  'ethercat': 'EtherCAT',
  'ecat': 'EtherCAT',
  'raw-tcp': 'Raw TCP',
  'raw_tcp': 'Raw TCP',
  'tcp-json': 'TCP JSON',
  'tcp_json': 'TCP JSON',
};

function fallbackNormalizeProtocolLabel(protoId) {
  if (protoId === null || protoId === undefined) return 'Unassigned';
  const trimmed = String(protoId).trim();
  if (!trimmed) return 'Unassigned';
  const withoutVersion = trimmed.includes('@') ? trimmed.slice(0, trimmed.indexOf('@')).trim() : trimmed;
  const low = withoutVersion.toLowerCase();
  if (!low || low === 'unassigned' || low === 'none' || low === 'unset' || low === 'null') {
    return 'Unassigned';
  }
  const norm = low.replace(/[\\s/]+/g, '-').replace(/_+/g, '-').replace(/-+/g, '-');
  return FALLBACK_PROTOCOL_LABELS[norm] || FALLBACK_PROTOCOL_LABELS[low] || withoutVersion;
}

function fallbackGroupDevicesForTree(devices, mode = 'device') {
  const list = Array.isArray(devices) ? devices.filter((d) => d && typeof d === 'object') : [];
  const isProto = mode === 'protocol';
  const buckets = new Map();
  for (const dev of list) {
    let label = '';
    let icon = 'devices';
    if (isProto) {
      label = fallbackNormalizeProtocolLabel(dev.protocol || dev.driver || '');
      icon = label === 'Unassigned' ? 'info' : 'protocol';
    } else {
      const rawT = String(dev.deviceType || dev.device_type || '').trim();
      const text = rawT || String(dev.name || dev.device_name || '').trim();
      if (/meter|analyzer/i.test(text)) { label = 'Energy Meter'; icon = 'device-meter'; }
      else if (/servo/i.test(text)) { label = 'Servo'; icon = 'device-vfd'; }
      else if (/vfd|inverter|drive/i.test(text)) { label = 'VFD'; icon = 'device-vfd'; }
      else if (/hmi|touch/i.test(text)) { label = 'HMI'; icon = 'device-plc'; }
      else if (/plc|s7|cpu/i.test(text)) { label = 'PLC'; icon = 'device-plc'; }
      else if (/sensor|transmitter|probe/i.test(text)) { label = 'Sensor'; icon = 'device-sensor'; }
      else if (rawT && !['device', 'unknown', 'other'].includes(rawT.toLowerCase())) { label = rawT; icon = 'devices'; }
      else { label = 'Other Devices'; icon = 'devices'; }
    }
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'other';
    if (!buckets.has(key)) {
      buckets.set(key, { key, label, icon, count: 0, devices: [] });
    }
    const b = buckets.get(key);
    b.devices.push(dev);
    b.count = b.devices.length;
  }
  return Array.from(buckets.values()).sort((a, b) => {
    const aLast = isProto ? a.label === 'Unassigned' : a.label === 'Other Devices';
    const bLast = isProto ? b.label === 'Unassigned' : b.label === 'Other Devices';
    if (aLast && !bLast) return 1;
    if (!aLast && bLast) return -1;
    return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });
  });
}

const app = {
  project: null,
  projectDevices: [],
  subScadas: [],
  deviceGroupModes: {},
  groupDevicesFn: fallbackGroupDevicesForTree,
  normalizeProtocolLabelFn: fallbackNormalizeProtocolLabel,
  enabledModules: [],
  entitlement: { enforced: false, keyFingerprint: null },
  designFeature: null,
  startupView: null,
  displayProfile: null,
  displayProfileAutoFit: null,
  designZones: [],
  designZonesSignature: '',
  designActiveZoneId: 'main',
  rbacUser: null,
  activeId: null,
  activeAlarmCount: 0,
  unackAlarmCount: 0,
  mountedModUi: null,
  mountedModId: null,
  summaryTimer: null,
  moduleUiCache: new Map(),
  expandedGroups: new Set(['operations', 'connectivity', 'admin', 'mod:trends', 'mod:design-studio']),
  // WinCC / Ignition operator standard: left Project Tree starts collapsed on launch; user clicks to open.
  sidebarCollapsed: true,
  userToggledSidebar: false,
  entModalOpen: false,
  entApplying: false,
  storageLabel: 'SQLite WAL',
  redundancyFailover: null,
  alarmAnnunciator: null,
};

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function injectStaticIcons() {
  document.querySelectorAll('[data-tia-icon]').forEach((el) => {
    const key = el.getAttribute('data-tia-icon');
    const size = Number(el.getAttribute('data-tia-icon-size') || 14);
    if (key) {
      el.innerHTML = winccIcon(key, size);
      el.style.display = 'inline-flex';
      el.style.alignItems = 'center';
    }
  });
}

function getViewMeta(targetId) {
  if (targetId === 'design-studio:main') {
    return { label: 'Design · Main Plant View', iconKey: 'feature-design' };
  }
  if (typeof targetId === 'string' && targetId.startsWith('design-studio:zone:')) {
    const zId = targetId.slice('design-studio:zone:'.length);
    const zone = app.designZones.find((z) => z.id === zId);
    return { label: \`Design · \${zone?.name || zId}\`, iconKey: 'feature-design' };
  }
  if (typeof targetId === 'string' && targetId.startsWith('sub-scada-scene:')) {
    const sId = targetId.slice('sub-scada-scene:'.length);
    const sub = app.subScadas.find((s) => s.id === sId);
    return { label: \`\${sub?.name || sId} · Design View\`, iconKey: 'feature-design' };
  }
  if (typeof targetId === 'string' && targetId.startsWith('sub-scada:')) {
    const sId = targetId.slice('sub-scada:'.length);
    const sub = app.subScadas.find((s) => s.id === sId);
    return { label: \`\${sub?.name || sId} · Feature Matrix & Summary\`, iconKey: 'features' };
  }
  const mod = app.enabledModules.find((m) => m.id === targetId);
  const label = mod?.name || STATIC_VIEW_LABELS[targetId] || targetId || 'Runtime';
  const iconKey = VIEW_ICON_KEY[targetId] || 'feature-overview';
  return { label, iconKey };
}

// Thin presentation adapter: mirrors zone list & precomputed ISA-18.2 alarm rollups pushed by Design Studio.
// C-5: Reads exact zoneEngine.js rollup field names and skips DOM rebuilds when signature is unchanged.
function applyDesignZonesUpdate(payload) {
  const rawZones = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.zones) ? payload.zones : null);
  if (!rawZones) return;
  const rollupMap = (payload && typeof payload === 'object' && !Array.isArray(payload))
    ? (payload.alarmRollups || payload.alarmRollup || payload.rollups || null)
    : null;
  const normalized = rawZones
    .filter((z) => z && typeof z === 'object' && (z.zoneId || z.id))
    .map((z, idx) => {
      const id = String(z.zoneId ?? z.id).trim();
      const rollup = (rollupMap && typeof rollupMap === 'object' ? (rollupMap[id] || null) : null) || z.alarmRollup || null;
      const name = String(z.name ?? z.title ?? z.label ?? \`Zone \${idx + 1}\`).trim() || \`Zone \${idx + 1}\`;
      const activeCount = Number(rollup?.totalActive ?? z.activeAlarmCount ?? z.alarmCount ?? rollup?.activeCount ?? 0) || 0;
      const unackCount = Number(rollup?.unackedCount ?? z.unackAlarmCount ?? z.unackCount ?? rollup?.unackCount ?? 0) || 0;
      const badQualityCount = Number(rollup?.badQualityCount ?? 0) || 0;
      const staleCount = Number(rollup?.staleCount ?? 0) || 0;
      const severity = String(rollup?.highestSeverity ?? z.highestSeverity ?? z.alarmSeverity ?? z.severity ?? rollup?.severity ?? '').trim().toLowerCase();
      const blinkState = rollup?.blinkState || (unackCount > 0 ? 'blink' : (activeCount > 0 ? 'solid' : 'none'));
      const order = Number.isFinite(Number(z.zoneOrder ?? z.order ?? z.sortOrder))
        ? Number(z.zoneOrder ?? z.order ?? z.sortOrder)
        : idx;
      return { id, name, order, activeCount, unackCount, badQualityCount, staleCount, severity, blinkState };
    })
    .sort((a, b) => a.order - b.order);

  const nextSignature = normalized
    .map((z) => \`\${z.id}|\${z.name}|\${z.order}|\${z.activeCount}|\${z.unackCount}|\${z.badQualityCount}|\${z.staleCount}|\${z.severity}|\${z.blinkState}\`)
    .join(';');

  app.designZones = normalized;
  if (payload && !Array.isArray(payload) && Object.prototype.hasOwnProperty.call(payload, 'activeZoneId')) {
    const nextActiveZone = payload.activeZoneId ? String(payload.activeZoneId) : 'main';
    app.designActiveZoneId = nextActiveZone;
    if (typeof app.activeId === 'string' && (app.activeId === 'design-studio' || app.activeId.startsWith('design-studio:'))) {
      const syncedNavId = nextActiveZone === 'main' ? 'design-studio:main' : \`design-studio:zone:\${nextActiveZone}\`;
      if (app.activeId !== syncedNavId) {
        app.activeId = syncedNavId;
        updateActiveChrome(syncedNavId);
      }
    }
  }
  if (nextSignature === app.designZonesSignature) {
    return;
  }
  app.designZonesSignature = nextSignature;
  renderNavigation();
}

async function preloadDesignZones() {
  const hasDesign = app.enabledModules.some((m) => m.id === 'design-studio') && canUserSeeNav('design-studio');
  if (!hasDesign) return;
  try {
    let res = await fetch('/api/modules/design-studio/zones', { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) {
      res = await fetch('/api/modules/design-studio/scene', { cache: 'no-store', credentials: 'same-origin' });
    }
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const zones = Array.isArray(data?.zones)
      ? data.zones
      : (Array.isArray(data?.scene?.zones) ? data.scene.zones : []);
    if (zones.length > 0) {
      applyDesignZonesUpdate({ zones });
    }
  } catch {
    // Non-fatal: Design Studio can still push zones dynamically on mount via onDesignZonesChanged.
  }
}

function startClock() {
  const el = document.getElementById('rtClock');
  if (!el) return;
  const tick = () => {
    el.textContent = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };
  tick();
  setInterval(tick, 1000);
}

function setSidebarCollapsed(collapsed) {
  app.sidebarCollapsed = Boolean(collapsed);
  const sidebar = document.getElementById('rtSidebar');
  const tbBtn = document.getElementById('rtSidebarToggleBtn');
  const railBtn = document.getElementById('rtRailTreeBtn');
  sidebar?.classList.toggle('collapsed', app.sidebarCollapsed);
  tbBtn?.classList.toggle('active', !app.sidebarCollapsed);
  railBtn?.classList.toggle('active', !app.sidebarCollapsed);
}

function updateActiveChrome(targetId) {
  document.querySelectorAll('#rtSidebarNav [data-nav-id]').forEach((node) => {
    const isSel = node.dataset.navId === targetId;
    node.classList.toggle('selected', isSel);
    node.setAttribute('aria-selected', isSel ? 'true' : 'false');
  });

  const { label, iconKey } = getViewMeta(targetId);
  const projName = app.project?.name || app.project?.id || 'MERGE SCADA RT';
  const editorIcon = document.getElementById('rtEditorIcon');
  const breadcrumb = document.getElementById('rtEditorBreadcrumb');
  const statusViewIcon = document.getElementById('rtStatusViewIcon');
  const statusViewLabel = document.getElementById('rtStatusViewLabel');

  if (editorIcon) editorIcon.innerHTML = winccIcon(iconKey, 13);
  if (breadcrumb) breadcrumb.textContent = \`\${projName} · \${label}\`;
  if (statusViewIcon) statusViewIcon.innerHTML = winccIcon(iconKey, 12);
  if (statusViewLabel) statusViewLabel.textContent = label;
}

function applyLiveConnectionState(summary) {
  if (!summary || typeof summary !== 'object') return;
  const deviceCount = Number(summary.deviceCount || 0);
  const connectedCount = Number(summary.connectedDeviceCount || 0);
  const tagCount = Number(summary.tagCount || 0);
  const goodTagCount = Number(summary.goodTagCount || 0);
  const isOnline = connectedCount > 0;

  const shell = document.getElementById('appShell');
  const onlineText = document.getElementById('rtOnlineText');
  const editorBadge = document.getElementById('rtEditorStateBadge');
  const ioText = document.getElementById('rtStatusIoText');
  const statusText = document.getElementById('rtStatusText');

  if (shell) shell.classList.toggle('is-online', isOnline);
  if (onlineText) {
    onlineText.textContent = isOnline
      ? \`ONLINE · \${connectedCount}/\${deviceCount} PLC\`
      : (deviceCount > 0 ? \`OFFLINE · 0/\${deviceCount} PLC\` : 'STANDBY · LIVE I/O');
  }
  if (editorBadge) {
    editorBadge.textContent = isOnline ? \`ONLINE · \${connectedCount} PLC\` : 'STANDBY';
  }
  if (ioText) {
    ioText.textContent = \`\${connectedCount}/\${deviceCount} PLCs · \${goodTagCount}/\${tagCount} Good Tags\`;
  }
  if (statusText) {
    statusText.textContent = isOnline
      ? \`WinCC RT Online · \${app.storageLabel}\`
      : \`WinCC RT Ready · \${app.storageLabel}\`;
  }
}

function updateAlarmIndicators(activeCount, unackCount = null) {
  app.activeAlarmCount = Number(activeCount || 0);
  if (unackCount !== null && unackCount !== undefined) {
    app.unackAlarmCount = Number(unackCount || 0);
  }
  const chip = document.getElementById('rtAlarmChip');
  const txt = document.getElementById('rtAlarmText');
  const treeBadge = document.getElementById('rtTreeAlarmBadge');

  if (txt) txt.textContent = app.activeAlarmCount > 0 ? \`\${app.activeAlarmCount} ACTIVE\` : '0 ALARMS';
  if (chip) {
    chip.classList.toggle('crit', app.activeAlarmCount > 0);
    chip.classList.toggle('unack-flash', app.unackAlarmCount > 0);
  }
  if (treeBadge) {
    treeBadge.textContent = String(app.activeAlarmCount);
    treeBadge.className = app.activeAlarmCount > 0 ? 'tia-tree-badge crit' : 'tia-tree-badge';
  }
}

const RT_HORN_ON_SVG = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polygon points="2,6 5.2,6 9.5,2.6 9.5,13.4 5.2,10 2,10"/><path d="M11.6,5.2 C12.8,6.6 12.8,9.4 11.6,10.8"/><path d="M13.4,3.4 C15.2,5.8 15.2,10.2 13.4,12.6"/></svg>';
const RT_HORN_OFF_SVG = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polygon points="2,6 5.2,6 9.5,2.6 9.5,13.4 5.2,10 2,10"/><line x1="11.5" y1="5.5" x2="15" y2="10.5"/><line x1="15" y1="5.5" x2="11.5" y2="10.5"/></svg>';

function updateHornIndicator(hornSnap) {
  const btn = document.getElementById('rtHornBtn');
  const icon = document.getElementById('rtHornIcon');
  const txt = document.getElementById('rtHornText');
  if (!btn) return;
  const mode = hornSnap?.mode || 'IDLE';
  btn.dataset.hornMode = mode;

  if (mode === 'SOUNDING') {
    btn.style.display = 'inline-flex';
    btn.className = 'tia-tb-btn rt-horn-btn sounding unack-flash';
    btn.title = \`Silence \${hornSnap?.toneLabel || 'Alarm Horn'} without acknowledging (new alarms re-sound automatically)\`;
    if (icon) icon.innerHTML = RT_HORN_ON_SVG;
    if (txt) txt.textContent = hornSnap?.priorityCode ? \`SILENCE HORN (\${hornSnap.priorityCode})\` : 'SILENCE HORN';
  } else if (mode === 'AUDIO_LOCKED') {
    btn.style.display = 'inline-flex';
    btn.className = 'tia-tb-btn rt-horn-btn locked';
    btn.title = 'Browser blocked autoplay audio — click to enable ISA-18.2 alarm horn';
    if (icon) icon.innerHTML = RT_HORN_OFF_SVG;
    if (txt) txt.textContent = 'ENABLE HORN AUDIO';
  } else if (mode === 'SILENCED') {
    btn.style.display = 'inline-flex';
    btn.className = 'tia-tb-btn rt-horn-btn silenced';
    btn.title = 'Alarm horn silenced for current alarms (alarms remain ACTIVE UNACK; click to open alarm alert)';
    if (icon) icon.innerHTML = RT_HORN_OFF_SVG;
    if (txt) txt.textContent = 'HORN SILENCED';
  } else {
    btn.style.display = 'none';
    btn.className = 'tia-tb-btn rt-horn-btn';
  }
}

function unmountActiveModule() {
  const modHost = document.getElementById('view-mod-host');
  if (app.mountedModUi && typeof app.mountedModUi.unmountModule === 'function' && modHost) {
    try {
      app.mountedModUi.unmountModule(modHost);
    } catch {
      // Ignore module cleanup failure
    }
  }
  app.mountedModUi = null;
  app.mountedModId = null;
  if (modHost) modHost.innerHTML = '';
}

function canUserUnlockTags(user = app.rbacUser) {
  if (!user) return false;
  if (user.is_admin === true || user.is_admin === 1) return true;
  const role = String(user.roleName || user.role || '').trim().toLowerCase();
  return role === 'engineer' || role === 'admin' || role === 'administrator';
}

function buildViewContext(moduleId = null, extra = {}) {
  const rbacUser = app.rbacUser || null;
  const isAdmin = Boolean(rbacUser?.is_admin);
  const canUnlockTags = canUserUnlockTags(rbacUser);
  const roleDisplay = String(rbacUser?.roleName || rbacUser?.role || 'viewer').toLowerCase();
  const requestedZoneId = String(
    extra?.moduleOptions?.activeZoneId || extra?.activeZoneId || app.designActiveZoneId || 'main'
  ).trim() || 'main';
  const designStudioCtx = moduleId === 'design-studio'
    ? {
        runtimeMode: 'operator',
        allowOperatorCommWrite: true,
        designFeature: app.designFeature || null,
        displayProfile: app.displayProfile || null,
        // C-2: Always pass explicit activeZoneId ('main' or zoneId, never null) in BOTH top-level & moduleOptions.
        activeZoneId: requestedZoneId,
        moduleOptions: {
          ...((extra && typeof extra.moduleOptions === 'object') ? extra.moduleOptions : {}),
          activeZoneId: requestedZoneId,
        },
        onDesignZonesChanged: (payload) => applyDesignZonesUpdate(payload),
        commScope: app.project?.id ? 'ai-proj:' + app.project.id : 'default',
      }
    : {};
  return {
    projectId: app.project?.id || '',
    projectName: app.project?.name || '',
    apiBase: moduleId ? \`/api/modules/\${encodeURIComponent(moduleId)}\` : '',
    actor: rbacUser?.username || 'viewer',
    role: isAdmin ? 'publisher' : roleDisplay,
    user: rbacUser,
    isAdmin,
    canUnlockTags,
    displayProfile: app.displayProfile || null,
    entitlementEnforced: Boolean(app.entitlement?.enforced),
    openUnlockModal: (hint) => openEntitlementModal(hint),
    mode: 'standalone',
    scope: 'project',
    getProjectId: () => app.project?.id || '',
    getProjectName: () => app.project?.name || '',
    getRole: () => (app.rbacUser?.is_admin ? 'publisher' : String(app.rbacUser?.roleName || app.rbacUser?.role || 'viewer').toLowerCase()),
    getActor: () => app.rbacUser?.username || 'viewer',
    showToast,
    openCommView: () => activateView('comm'),
    openDeviceConfig: () => activateView('device-config'),
    openAiProject: (proj, _targetView, selectDeviceId) => {
      if (proj) window.__mergeActiveAiProject = proj;
      if (selectDeviceId) window.__mergeSelectDeviceId = selectDeviceId;
      void activateView('comm');
    },
    navigate: (id) => activateView(id),
    onSubViewChange: (subNavId) => {
      if (!subNavId) return;
      app.activeId = subNavId;
      updateActiveChrome(subNavId);
    },
    onSessionChanged: () => { window.location.reload(); },
    ...designStudioCtx,
    ...(extra && typeof extra === 'object' ? extra : {}),
  };
}

const STANDALONE_ADMIN_UI_PATHS = {
  'role-management': '/modules/p4-live/role-management/ui.js',
  'user-management': '/modules/p4-live/user-management/ui.js',
  'admin-dashboard': '/modules/p4-live/admin-dashboard/ui.js',
};

function canUserSeeNav(id) {
  const u = app.rbacUser;
  if (!u) return false;
  if (u.is_admin) return true;
  if (id === 'role-management' || id === 'user-management' || id === 'admin-dashboard' || id === 'device-config') {
    return false;
  }
  const baseId = String(id || '').split(':')[0];
  if (baseId === 'design-studio') {
    return Array.isArray(u.features) && (u.features.includes('design-studio') || u.features.includes('studio'));
  }
  const featureKey = baseId === 'comm' ? 'communication' : baseId;
  return Array.isArray(u.features) && u.features.includes(featureKey);
}

function getDeviceGroupMode(scopeKey) {
  return app.deviceGroupModes[scopeKey] === 'protocol' ? 'protocol' : 'device';
}

function runDeviceGrouping(devices, mode) {
  const fn = typeof app.groupDevicesFn === 'function' ? app.groupDevicesFn : fallbackGroupDevicesForTree;
  try {
    const raw = fn(Array.isArray(devices) ? devices : [], mode === 'protocol' ? 'protocol' : 'device');
    if (Array.isArray(raw)) {
      return raw.map((g, idx) => ({
        key: String(g?.key || g?.id || \`grp-\${idx}\`),
        label: String(g?.label || g?.name || g?.key || 'Group'),
        icon: String(g?.icon || g?.iconKey || (mode === 'protocol' ? 'protocol' : 'devices')),
        devices: Array.isArray(g?.devices) ? g.devices : (Array.isArray(g?.items) ? g.items : []),
      }));
    }
  } catch {
    // Fallback to pure built-in grouping
  }
  return fallbackGroupDevicesForTree(devices, mode);
}

function normalizeProtocolLabel(protoId) {
  const fn = typeof app.normalizeProtocolLabelFn === 'function'
    ? app.normalizeProtocolLabelFn
    : fallbackNormalizeProtocolLabel;
  try {
    return String(fn(protoId) || 'Unassigned');
  } catch {
    return fallbackNormalizeProtocolLabel(protoId);
  }
}

function renderSubScadaSummaryView(hostEl, sub, focusDeviceId = '') {
  if (!hostEl || !sub) return;
  const devices = Array.isArray(sub.devices) ? sub.devices : [];
  const mappings = Array.isArray(sub.mappings) ? sub.mappings : [];
  const enabledIds = Array.isArray(sub.enabledModules) ? sub.enabledModules : [];
  const scopeKey = \`sub:\${sub.id}\`;
  const groupMode = getDeviceGroupMode(scopeKey);
  const grouped = runDeviceGrouping(devices, groupMode);
  const protocolsSet = new Set(
    devices.map((d) => normalizeProtocolLabel(d?.protocol)).filter((p) => p && p !== 'Unassigned')
  );
  const tagCountByDevice = new Map();
  for (const m of mappings) {
    if (m?.deviceId) {
      tagCountByDevice.set(m.deviceId, (tagCountByDevice.get(m.deviceId) || 0) + 1);
    }
  }
  const deviceNameById = new Map(devices.map((d) => [d.id, d.name || d.id]));
  const moduleInfoById = new Map(app.enabledModules.map((m) => [m.id, m]));

  const featureCardsHtml = enabledIds.length > 0
    ? enabledIds.map((modId) => {
        const modMeta = moduleInfoById.get(modId);
        const modName = modMeta?.name || modId;
        const iconKey = VIEW_ICON_KEY[modId] || 'feature-overview';
        const canLaunch = Boolean(modMeta && canUserSeeNav(modId));
        return \`
          <div class="rt-sub-feat-card">
            <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;font-weight:600;">
              \${winccIcon(iconKey, 13)}
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\${escHtml(modName)}</span>
            </span>
            \${canLaunch
              ? \`<button type="button" class="tia-btn" style="height:20px;padding:0 7px;font-size:10px;" data-sub-launch-mod="\${escHtml(modId)}">Open</button>\`
              : '<span class="tia-badge ok">ENABLED</span>'}
          </div>
        \`;
      }).join('')
    : '<div style="font-size:11px;color:#596678;padding:6px 8px;border:1px dashed #a4afbe;background:#f8fafc;">Connectivity-only Sub-SCADA (no optional feature modules enabled).</div>';

  const groupedTablesHtml = grouped.length > 0
    ? grouped.map((grp) => {
        const rowsHtml = grp.devices.map((dev) => {
          const isFocus = focusDeviceId && dev.id === focusDeviceId;
          const endpoint = dev.serialPath
            ? \`\${dev.serialPath}\${dev.baudRate ? \` (\${dev.baudRate})\` : ''}\`
            : (dev.host || dev.brokerUrl || dev.endpointUrl
              ? \`\${dev.host || dev.brokerUrl || dev.endpointUrl}\${dev.port ? \`:\${dev.port}\` : ''}\`
              : '—');
          const devTagCount = tagCountByDevice.get(dev.id) || 0;
          return \`
            <tr class="\${isFocus ? 'is-focus' : ''}" data-sub-dev-row="\${escHtml(dev.id || '')}">
              <td style="font-weight:600;color:#1b222c;">\${escHtml(dev.name || dev.device_name || dev.id || 'Device')}</td>
              <td>\${escHtml(dev.deviceType || dev.device_type || '—')}</td>
              <td><span class="tia-badge info">\${escHtml(normalizeProtocolLabel(dev.protocol))}</span></td>
              <td class="mono">\${escHtml(endpoint)}</td>
              <td class="mono">\${dev.unitId !== undefined && dev.unitId !== null ? escHtml(dev.unitId) : '—'}</td>
              <td class="mono">\${devTagCount}</td>
            </tr>
          \`;
        }).join('');
        return \`
          <div style="margin-bottom:8px;">
            <div style="display:flex;align-items:center;gap:6px;padding:4px 6px;background:#e8edf4;border:1px solid #b8c2d1;border-bottom:none;font-size:11px;font-weight:700;color:#243244;">
              \${winccIcon(grp.icon || 'devices', 13)}
              <span>\${escHtml(grp.label)}</span>
              <span class="tia-badge" style="margin-left:auto;">\${grp.devices.length}</span>
            </div>
            <table class="rt-sub-table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Type</th>
                  <th>Protocol</th>
                  <th>Endpoint / Port</th>
                  <th>Unit ID</th>
                  <th>Tags</th>
                </tr>
              </thead>
              <tbody>\${rowsHtml}</tbody>
            </table>
          </div>
        \`;
      }).join('')
    : '<div style="font-size:11px;color:#596678;padding:6px 8px;border:1px dashed #a4afbe;background:#f8fafc;">No devices assigned to this Sub-SCADA.</div>';

  const tagsSectionHtml = mappings.length > 0
    ? \`
      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">\${winccIcon('tags', 13)}<span>Registered Tags (\${mappings.length})</span></span>
        </div>
        <div style="max-height:260px;overflow:auto;">
          <table class="rt-sub-table">
            <thead>
              <tr>
                <th>Tag Name</th>
                <th>Device</th>
                <th>Data Type</th>
                <th>Address / Node</th>
                <th>Unit</th>
                <th>Access</th>
              </tr>
            </thead>
            <tbody>
              \${mappings.slice(0, 200).map((m) => \`
                <tr>
                  <td class="mono" style="font-weight:600;color:#1d406b;">\${escHtml(m.tag || m.name || '')}</td>
                  <td>\${escHtml(deviceNameById.get(m.deviceId) || m.deviceId || '—')}</td>
                  <td class="mono">\${escHtml(m.type || m.dataType || '—')}</td>
                  <td class="mono">\${escHtml(m.address !== undefined && m.address !== null ? m.address : (m.nodeId || m.topic || '—'))}</td>
                  <td>\${escHtml(m.unit || '—')}</td>
                  <td>\${escHtml(m.access || (m.writeEnabled ? 'read-write' : 'read'))}</td>
                </tr>
              \`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    \`
    : '';

  hostEl.innerHTML = \`
    <div class="rt-sub-wrap">
      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            \${winccIcon('project', 13)}
            <span>\${escHtml(sub.name)} — Sub-SCADA Overview &amp; Feature Matrix</span>
          </span>
          <span style="display:inline-flex;align-items:center;gap:6px;">
            \${sub.hasDesignScene && canUserSeeNav('design-studio')
              ? \`<button type="button" class="tia-btn primary" id="rtSubOpenSceneBtn" style="height:21px;padding:0 8px;font-size:10.5px;">\${winccIcon('feature-design', 12)}<span>Open Design View</span></button>\`
              : ''}
            <span class="tia-badge info">SUB-SCADA</span>
          </span>
        </div>
        <div class="rt-sub-kpis">
          <div class="rt-sub-kpi">
            <span class="rt-sub-kpi-lbl">Assigned Devices</span>
            <span class="rt-sub-kpi-val mono">\${devices.length}</span>
          </div>
          <div class="rt-sub-kpi">
            <span class="rt-sub-kpi-lbl">Protocols</span>
            <span class="rt-sub-kpi-val mono">\${protocolsSet.size}</span>
          </div>
          <div class="rt-sub-kpi">
            <span class="rt-sub-kpi-lbl">Registered Tags</span>
            <span class="rt-sub-kpi-val mono">\${mappings.length}</span>
          </div>
          <div class="rt-sub-kpi">
            <span class="rt-sub-kpi-lbl">Enabled Features</span>
            <span class="rt-sub-kpi-val mono">\${enabledIds.length}</span>
          </div>
        </div>
      </div>

      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">\${winccIcon('features', 13)}<span>Feature Matrix</span></span>
          <span class="tia-badge">\${enabledIds.length} MODULE(S)</span>
        </div>
        <div class="rt-sub-feat-grid">\${featureCardsHtml}</div>
      </div>

      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">\${winccIcon('devices', 13)}<span>Devices &amp; Networks (\${devices.length})</span></span>
          <span class="rt-tree-mode-group">
            <button type="button" class="rt-tree-mode-btn\${groupMode === 'device' ? ' active' : ''}" data-sub-panel-mode="device">Device</button>
            <button type="button" class="rt-tree-mode-btn\${groupMode === 'protocol' ? ' active' : ''}" data-sub-panel-mode="protocol">Protocol</button>
          </span>
        </div>
        \${groupedTablesHtml}
      </div>

      \${tagsSectionHtml}
    </div>
  \`;

  hostEl.querySelector('#rtSubOpenSceneBtn')?.addEventListener('click', () => {
    void activateView(\`sub-scada-scene:\${sub.id}\`);
  });
  hostEl.querySelectorAll('[data-sub-launch-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mId = btn.dataset.subLaunchMod;
      if (mId) void activateView(mId);
    });
  });
  hostEl.querySelectorAll('[data-sub-panel-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.subPanelMode === 'protocol' ? 'protocol' : 'device';
      app.deviceGroupModes[scopeKey] = nextMode;
      renderNavigation();
      renderSubScadaSummaryView(hostEl, sub, focusDeviceId);
    });
  });
  if (focusDeviceId) {
    const escapedFocusId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
      ? CSS.escape(focusDeviceId)
      : String(focusDeviceId).replace(/["\\\\]/g, '\\\\$&');
    const row = hostEl.querySelector(\`[data-sub-dev-row="\${escapedFocusId}"]\`);
    row?.scrollIntoView?.({ block: 'nearest' });
  }
}

async function renderSubScadaSceneView(hostEl, sub) {
  if (!hostEl || !sub) return;
  hostEl.innerHTML = \`
    <div class="rt-sub-wrap">
      <div class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">\${winccIcon('feature-design', 13)}<span>\${escHtml(sub.name)} — Design View</span></span>
          <button type="button" class="tia-btn" id="rtSubBackSummaryBtn" style="height:21px;padding:0 8px;font-size:10.5px;">Back to Summary</button>
        </div>
        <div style="font-size:11px;color:#596678;padding:12px;">Loading exported Sub-SCADA Design scene...</div>
      </div>
    </div>
  \`;
  hostEl.querySelector('#rtSubBackSummaryBtn')?.addEventListener('click', () => {
    void activateView(\`sub-scada:\${sub.id}\`);
  });

  try {
    const res = await fetch(\`/api/runtime/sub-scadas/\${encodeURIComponent(sub.id)}/scene\`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.scene) {
      throw new Error(payload?.error || \`Scene unavailable (HTTP \${res.status})\`);
    }
    const scene = payload.scene;
    const nodes = Array.isArray(scene.nodes) ? scene.nodes : [];
    const edges = Array.isArray(scene.edges) ? scene.edges : [];
    const zones = Array.isArray(scene.zones) ? scene.zones : [];

    // Compute clean bounding box for SVG plant layout preview
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const nodePos = new Map();
    nodes.forEach((n, idx) => {
      const x = Number.isFinite(Number(n?.x ?? n?.pos2d?.x ?? n?.position?.x))
        ? Number(n.x ?? n.pos2d?.x ?? n.position?.x)
        : (idx % 5) * 180 + 80;
      const y = Number.isFinite(Number(n?.y ?? n?.pos2d?.y ?? n?.position?.y))
        ? Number(n.y ?? n.pos2d?.y ?? n.position?.y)
        : Math.floor(idx / 5) * 110 + 70;
      const w = Math.max(88, Math.min(220, Number(n?.width ?? n?.w ?? 128) || 128));
      const h = Math.max(44, Math.min(120, Number(n?.height ?? n?.h ?? 54) || 54));
      nodePos.set(n.id, { x, y, w, h, label: n.label || n.name || n.id || \`Node \${idx + 1}\`, kind: n.kind || n.category || '' });
      minX = Math.min(minX, x - 40);
      minY = Math.min(minY, y - 40);
      maxX = Math.max(maxX, x + w + 40);
      maxY = Math.max(maxY, y + h + 40);
    });
    if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 800; maxY = 400; }
    const vbW = Math.max(640, maxX - minX);
    const vbH = Math.max(340, maxY - minY);

    const edgesSvg = edges.map((e) => {
      const src = nodePos.get(e?.source || e?.fromNodeId || e?.from);
      const dst = nodePos.get(e?.target || e?.toNodeId || e?.to);
      if (!src || !dst) return '';
      return \`<line x1="\${src.x + src.w / 2}" y1="\${src.y + src.h / 2}" x2="\${dst.x + dst.w / 2}" y2="\${dst.y + dst.h / 2}" stroke="#4e627c" stroke-width="2" />\`;
    }).join('');

    const nodesSvg = [...nodePos.values()].map((np) => \`
      <g>
        <rect x="\${np.x}" y="\${np.y}" width="\${np.w}" height="\${np.h}" rx="2" fill="#ffffff" stroke="#2d5991" stroke-width="1.5" />
        <rect x="\${np.x}" y="\${np.y}" width="\${np.w}" height="14" fill="#dce5f0" />
        <text x="\${np.x + 6}" y="\${np.y + 10.5}" font-size="9" font-weight="700" fill="#1d406b">\${escHtml(String(np.kind || 'EQUIPMENT').slice(0, 18))}</text>
        <text x="\${np.x + np.w / 2}" y="\${np.y + np.h / 2 + 10}" text-anchor="middle" font-size="11" font-weight="600" fill="#1b222c">\${escHtml(String(np.label).slice(0, 22))}</text>
      </g>
    \`).join('');

    const zonesHtml = zones.length > 0
      ? \`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">\${zones.map((z) => \`<span class="tia-badge info">\${escHtml(z.name || z.title || z.id || 'Zone')}</span>\`).join('')}</div>\`
      : '';

    hostEl.innerHTML = \`
      <div class="rt-sub-wrap">
        <div class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:6px;">
              \${winccIcon('feature-design', 13)}
              <span>\${escHtml(sub.name)} — Design View (\${nodes.length} nodes · \${edges.length} links)</span>
            </span>
            <span style="display:inline-flex;align-items:center;gap:6px;">
              <span class="tia-badge ok">READ-ONLY RUNTIME</span>
              <button type="button" class="tia-btn" id="rtSubBackSummaryBtn2" style="height:21px;padding:0 8px;font-size:10.5px;">Back to Summary</button>
            </span>
          </div>
          \${zonesHtml}
          <div class="rt-sub-scene-stage">
            <svg viewBox="\${minX} \${minY} \${vbW} \${vbH}" style="width:100%;max-height:540px;background:#f8fafc;border:1px solid #c8d0dc;">
              \${edgesSvg}
              \${nodesSvg}
            </svg>
          </div>
        </div>
      </div>
    \`;
    hostEl.querySelector('#rtSubBackSummaryBtn2')?.addEventListener('click', () => {
      void activateView(\`sub-scada:\${sub.id}\`);
    });
  } catch (err) {
    hostEl.innerHTML = \`
      <div class="rt-sub-wrap">
        <div class="tia-alert-banner crit">
          <span>Unable to load Sub-SCADA Design View: \${escHtml(err?.message || err)}</span>
        </div>
        <div>
          <button type="button" class="tia-btn" id="rtSubBackSummaryErrBtn">Back to Summary</button>
        </div>
      </div>
    \`;
    hostEl.querySelector('#rtSubBackSummaryErrBtn')?.addEventListener('click', () => {
      void activateView(\`sub-scada:\${sub.id}\`);
    });
  }
}

async function activateView(rawTargetId, options = {}) {
  const modHost = document.getElementById('view-mod-host');
  const commPane = document.getElementById('view-comm');
  const dcPane = document.getElementById('view-device-config');

  // Support sub-section routes under Trends (trends:single, trends:multi) and Design Studio zones
  const targetId = rawTargetId === 'trends' ? 'trends:single' : rawTargetId;
  const isTrendsSub = targetId === 'trends:single' || targetId === 'trends:multi';
  const isDesignZoneSub = targetId === 'design-studio:main' || (typeof targetId === 'string' && targetId.startsWith('design-studio:zone:'));
  // C-2: Map 'design-studio:main' to 'main' (never null) so Design Studio reliably selects Main View.
  const targetZoneId = isDesignZoneSub
    ? (targetId === 'design-studio:main' ? 'main' : (targetId.slice('design-studio:zone:'.length) || 'main'))
    : (Object.prototype.hasOwnProperty.call(options || {}, 'activeZoneId')
        ? (options.activeZoneId || 'main')
        : undefined);
  const moduleId = isTrendsSub ? 'trends' : (isDesignZoneSub ? 'design-studio' : targetId);
  const resolvedZoneId = targetZoneId !== undefined ? (targetZoneId || 'main') : (app.designActiveZoneId || 'main');
  const extraCtx = isTrendsSub
    ? { initialMode: targetId === 'trends:multi' ? 'multi' : 'single', ...(options || {}) }
    : (isDesignZoneSub || moduleId === 'design-studio'
        ? {
            ...(options || {}),
            activeZoneId: resolvedZoneId,
            moduleOptions: {
              ...((options && typeof options.moduleOptions === 'object') ? options.moduleOptions : {}),
              activeZoneId: resolvedZoneId,
            },
          }
        : (options || {}));

  if (isDesignZoneSub || targetZoneId !== undefined) {
    app.designActiveZoneId = resolvedZoneId;
  }

  // C-2: Fast-path in-place zone switching when Design Studio is already mounted so zone clicks NEVER tear down WebGL.
  // Supports BOTH pane.__dsSetActiveZone(zoneId) (design-studio/ui/index.js) AND mountedModUi.setActiveZone(pane, zoneId).
  const hasFastZoneSwitch =
    typeof modHost?.__dsSetActiveZone === 'function' ||
    typeof app.mountedModUi?.setActiveZone === 'function';
  if (
    moduleId === 'design-studio' &&
    app.mountedModId === 'design-studio' &&
    hasFastZoneSwitch &&
    (isDesignZoneSub || targetZoneId !== undefined || targetId === 'design-studio')
  ) {
    const nextZoneId = resolvedZoneId;
    app.designActiveZoneId = nextZoneId;
    app.activeId = targetId;
    app.expandedGroups.add('mod:design-studio');
    updateActiveChrome(targetId);
    try {
      if (typeof modHost?.__dsSetActiveZone === 'function') {
        modHost.__dsSetActiveZone(nextZoneId);
      } else {
        app.mountedModUi.setActiveZone(modHost, nextZoneId);
      }
      return;
    } catch {
      // Fall through to clean remount if in-place zone switch fails.
    }
  }

  if (app.mountedModId) {
    unmountActiveModule();
  }

  [modHost, commPane, dcPane].forEach((el) => el && el.classList.remove('active'));
  app.activeId = targetId;
  if (isTrendsSub) app.expandedGroups.add('mod:trends');
  if (isDesignZoneSub) app.expandedGroups.add('mod:design-studio');
  updateActiveChrome(targetId);

  if (targetId === 'comm') {
    state.activeView = 'collectors';
    commPane.classList.add('active');
    renderCollectors(commPane, buildViewContext());
    return;
  }

  if (targetId === 'device-config') {
    state.activeView = 'device-config';
    dcPane.classList.add('active');
    renderDeviceConfig(dcPane, buildViewContext());
    return;
  }

  if (typeof targetId === 'string' && targetId.startsWith('sub-scada-scene:')) {
    const subId = targetId.slice('sub-scada-scene:'.length);
    const sub = app.subScadas.find((s) => s.id === subId);
    state.activeView = targetId;
    modHost.classList.add('active');
    if (!canUserSeeNav('design-studio')) {
      modHost.innerHTML = '<div class="tia-alert-banner warn"><span>Access denied: Design Studio permission is required to view this Sub-SCADA Design View.</span></div>';
      return;
    }
    if (!sub) {
      modHost.innerHTML = '<div class="tia-alert-banner warn"><span>Selected Sub-SCADA was not found.</span></div>';
      return;
    }
    await renderSubScadaSceneView(modHost, sub);
    return;
  }

  if (typeof targetId === 'string' && targetId.startsWith('sub-scada:')) {
    const subId = targetId.slice('sub-scada:'.length);
    const sub = app.subScadas.find((s) => s.id === subId);
    state.activeView = targetId;
    modHost.classList.add('active');
    if (!sub) {
      modHost.innerHTML = '<div class="tia-alert-banner warn"><span>Selected Sub-SCADA was not found.</span></div>';
      return;
    }
    renderSubScadaSummaryView(modHost, sub, options?.focusDeviceId || '');
    return;
  }

  // Dynamic SCADA module mount
  state.activeView = \`mod:\${moduleId}\`;
  modHost.classList.add('active');

  try {
    let uiMod = app.moduleUiCache.get(moduleId);
    if (!uiMod) {
      const importUrl = STANDALONE_ADMIN_UI_PATHS[moduleId] || \`/modules/\${encodeURIComponent(moduleId)}/ui.js\`;
      uiMod = await import(importUrl);
      app.moduleUiCache.set(moduleId, uiMod);
    }
    if (app.activeId !== targetId) return;
    app.mountedModUi = uiMod;
    app.mountedModId = moduleId;
    if (typeof uiMod.renderModule === 'function') {
      await uiMod.renderModule(modHost, buildViewContext(moduleId, extraCtx));
    } else if (typeof uiMod.mountModule === 'function') {
      await uiMod.mountModule(modHost, buildViewContext(moduleId, extraCtx));
    } else {
      modHost.innerHTML = \`<div class="tia-alert-banner warn"><span>Module "\${escHtml(moduleId)}" does not export renderModule().</span></div>\`;
    }
  } catch (err) {
    modHost.innerHTML = \`<div class="tia-alert-banner crit"><span>Failed to load module "\${escHtml(moduleId)}": \${escHtml(err?.message || err)}</span></div>\`;
  }
}

function renderTreeGroupHtml(groupKey, title, items) {
  if (!items.length) return '';
  const isExpanded = app.expandedGroups.has(groupKey);
  const caretIcon = winccIcon(isExpanded ? 'chevron-down' : 'chevron-right', 11);
  const folderIcon = winccIcon(isExpanded ? 'folder-open' : 'folder', 14);
  const parts = [];

  parts.push(\`
    <div class="tia-tree-node" role="treeitem" aria-expanded="\${isExpanded ? 'true' : 'false'}" data-group-toggle="\${escHtml(groupKey)}" style="padding-left:6px;font-weight:700;color:#2c3d52;">
      <span class="tia-tree-caret">\${caretIcon}</span>
      <span class="tia-tree-icon">\${folderIcon}</span>
      <span class="tia-tree-node-label">\${escHtml(title)}</span>
      <span class="tia-tree-badge">\${items.length}</span>
    </div>
  \`);

  if (isExpanded) {
    for (const item of items) {
      const hasChildren = Array.isArray(item.children) && item.children.length > 0;
      const childGroupKey = \`mod:\${item.id}\`;
      const childrenExpanded = hasChildren && app.expandedGroups.has(childGroupKey);
      const selectedCls = app.activeId === item.id ? ' selected' : '';
      const iconHtml = winccIcon(item.iconKey || VIEW_ICON_KEY[item.id] || 'feature-overview', 14);
      let badgeHtml = '';
      if (item.id === 'alarms') {
        const cls = app.activeAlarmCount > 0 ? 'tia-tree-badge crit' : 'tia-tree-badge';
        badgeHtml = \`<span class="\${cls}" id="rtTreeAlarmBadge">\${app.activeAlarmCount}</span>\`;
      } else if (hasChildren) {
        badgeHtml = \`<span class="tia-tree-badge">\${item.children.length}</span>\`;
      } else if (item.badgeText) {
        badgeHtml = \`<span class="tia-tree-badge \${item.badgeCls || ''}">\${escHtml(item.badgeText)}</span>\`;
      }

      if (hasChildren) {
        const subCaret = winccIcon(childrenExpanded ? 'chevron-down' : 'chevron-right', 10);
        parts.push(\`
          <div class="tia-tree-node" role="treeitem" aria-expanded="\${childrenExpanded ? 'true' : 'false'}" data-group-toggle="\${escHtml(childGroupKey)}" style="padding-left:20px;font-weight:600;" title="\${escHtml(item.name)}">
            <span class="tia-tree-caret">\${subCaret}</span>
            <span class="tia-tree-icon">\${iconHtml}</span>
            <span class="tia-tree-node-label">\${escHtml(item.name)}</span>
            \${badgeHtml}
          </div>
        \`);
        if (childrenExpanded) {
          for (const child of item.children) {
            const cSel = app.activeId === child.id ? ' selected' : '';
            const cIcon = winccIcon(child.iconKey || item.iconKey || VIEW_ICON_KEY[item.id] || 'feature-overview', 12);
            let zoneAlarmHtml = '';
            if (child.zoneAlarm) {
              const activeCnt = Number(child.zoneAlarm.activeCount || 0);
              const unackCnt = Number(child.zoneAlarm.unackCount || 0);
              const badCnt = Number(child.zoneAlarm.badQualityCount || 0);
              const staleCnt = Number(child.zoneAlarm.staleCount || 0);
              const blinkState = child.zoneAlarm.blinkState || (unackCnt > 0 ? 'blink' : (activeCnt > 0 ? 'solid' : 'none'));
              const sev = child.zoneAlarm.severity || '';
              const dotSevCls =
                sev === 'critical' ? 'crit' :
                sev === 'high' ? 'high' :
                (sev === 'medium' || sev === 'warning') ? 'med' :
                (sev === 'low' || sev === 'info') ? 'low' :
                (activeCnt > 0 ? 'crit' : ((badCnt > 0 || staleCnt > 0) ? 'med' : 'ok'));
              const pulseCls = (blinkState === 'blink' || unackCnt > 0) ? ' unack-pulse' : '';
              const statusParts = [];
              if (activeCnt > 0) {
                statusParts.push(\`\${activeCnt} active alarm(s)\${unackCnt > 0 ? \` (\${unackCnt} unack)\` : ''}\`);
              } else {
                statusParts.push('Normal — 0 active alarms');
              }
              if (badCnt > 0) statusParts.push(\`\${badCnt} BAD quality\`);
              if (staleCnt > 0) statusParts.push(\`\${staleCnt} STALE\`);
              const dotTitle = statusParts.join(' · ');
              zoneAlarmHtml = \`<span class="rt-zone-dot \${dotSevCls}\${pulseCls}" title="\${escHtml(dotTitle)}"></span>\`;
              if (activeCnt > 0) {
                const badgeCls = (dotSevCls === 'crit' || dotSevCls === 'high') ? 'tia-tree-badge crit' : 'tia-tree-badge';
                zoneAlarmHtml += \`<span class="\${badgeCls}" title="\${escHtml(dotTitle)}">\${activeCnt}</span>\`;
              }
            }
            parts.push(\`
              <div class="tia-tree-node\${cSel}" role="treeitem" aria-selected="\${app.activeId === child.id ? 'true' : 'false'}" data-nav-id="\${escHtml(child.id)}" style="padding-left:40px;" title="\${escHtml(child.name)}">
                <span class="tia-tree-caret" aria-hidden="true"></span>
                <span class="tia-tree-icon">\${cIcon}</span>
                <span class="tia-tree-node-label">\${escHtml(child.name)}</span>
                \${zoneAlarmHtml}
              </div>
            \`);
          }
        }
      } else {
        parts.push(\`
          <div class="tia-tree-node\${selectedCls}" role="treeitem" aria-selected="\${app.activeId === item.id ? 'true' : 'false'}" data-nav-id="\${escHtml(item.id)}" style="padding-left:26px;" title="\${escHtml(item.name)}">
            <span class="tia-tree-caret" aria-hidden="true"></span>
            <span class="tia-tree-icon">\${iconHtml}</span>
            <span class="tia-tree-node-label">\${escHtml(item.name)}</span>
            \${badgeHtml}
          </div>
        \`);
      }
    }
  }

  return parts.join('');
}

function renderGroupedDevicesTreeHtml({ scopeKey, devices, baseIndent = 20, isSubScada = false, subId = '' }) {
  const list = Array.isArray(devices) ? devices : [];
  if (!list.length) return '';
  const groupKey = \`\${scopeKey}:devices\`;
  const isExpanded = app.expandedGroups.has(groupKey);
  const mode = getDeviceGroupMode(scopeKey);
  const caretIcon = winccIcon(isExpanded ? 'chevron-down' : 'chevron-right', 10);
  const netIcon = winccIcon('network', 13);
  const parts = [];

  parts.push(\`
    <div class="tia-tree-node" role="treeitem" aria-expanded="\${isExpanded ? 'true' : 'false'}" data-group-toggle="\${escHtml(groupKey)}" style="padding-left:\${baseIndent}px;font-weight:600;" title="Devices &amp; networks (\${list.length})">
      <span class="tia-tree-caret">\${caretIcon}</span>
      <span class="tia-tree-icon">\${netIcon}</span>
      <span class="tia-tree-node-label">Devices &amp; networks</span>
      <span class="rt-tree-mode-group">
        <button type="button" class="rt-tree-mode-btn\${mode === 'device' ? ' active' : ''}" data-group-mode-scope="\${escHtml(scopeKey)}" data-group-mode="device" title="Group by Device Type">Device</button>
        <button type="button" class="rt-tree-mode-btn\${mode === 'protocol' ? ' active' : ''}" data-group-mode-scope="\${escHtml(scopeKey)}" data-group-mode="protocol" title="Group by Protocol">Protocol</button>
      </span>
    </div>
  \`);

  if (isExpanded) {
    const groups = runDeviceGrouping(list, mode);
    const folderIndent = baseIndent + 14;
    const devIndent = baseIndent + 30;
    for (const grp of groups) {
      const folderKey = \`\${scopeKey}:grp:\${mode}:\${grp.key}\`;
      const folderExpanded = app.expandedGroups.has(folderKey);
      const fCaret = winccIcon(folderExpanded ? 'chevron-down' : 'chevron-right', 10);
      const fIcon = winccIcon(folderExpanded ? 'folder-open' : 'folder', 13);
      parts.push(\`
        <div class="tia-tree-node" role="treeitem" aria-expanded="\${folderExpanded ? 'true' : 'false'}" data-group-toggle="\${escHtml(folderKey)}" style="padding-left:\${folderIndent}px;" title="\${escHtml(grp.label)} (\${grp.devices.length})">
          <span class="tia-tree-caret">\${fCaret}</span>
          <span class="tia-tree-icon">\${fIcon}</span>
          <span class="tia-tree-node-label">\${escHtml(grp.label)}</span>
          <span class="tia-tree-badge">\${grp.devices.length}</span>
        </div>
      \`);
      if (folderExpanded) {
        for (const dev of grp.devices) {
          const dName = dev.name || dev.device_name || dev.id || 'Device';
          const dIcon = winccIcon(grp.icon || 'devices', 12);
          const rawProtoLabel = dev.protocol ? normalizeProtocolLabel(dev.protocol) : '';
          const pillText = mode === 'device'
            ? (rawProtoLabel && rawProtoLabel !== 'Unassigned' ? rawProtoLabel : '')
            : (dev.deviceType || dev.device_type || '');
          parts.push(\`
            <div class="tia-tree-node" role="treeitem" data-device-nav="\${escHtml(dev.id || '')}" data-device-sub="\${escHtml(isSubScada ? subId : '')}" style="padding-left:\${devIndent}px;" title="\${escHtml(dName)}\${pillText ? \` · \${escHtml(pillText)}\` : ''}">
              <span class="tia-tree-caret" aria-hidden="true"></span>
              <span class="tia-tree-icon">\${dIcon}</span>
              <span class="tia-tree-node-label">\${escHtml(dName)}</span>
              \${pillText ? \`<span class="tia-tree-badge" style="font-size:9px;">\${escHtml(String(pillText).slice(0, 20))}</span>\` : ''}
            </div>
          \`);
        }
      }
    }
  }

  return parts.join('');
}

function renderSubScadasSectionHtml() {
  if (!Array.isArray(app.subScadas) || app.subScadas.length === 0) return '';
  const groupKey = 'sub-scadas';
  const isExpanded = app.expandedGroups.has(groupKey);
  const caretIcon = winccIcon(isExpanded ? 'chevron-down' : 'chevron-right', 11);
  const folderIcon = winccIcon(isExpanded ? 'folder-open' : 'folder', 14);
  const parts = [];

  parts.push(\`
    <div class="tia-tree-node" role="treeitem" aria-expanded="\${isExpanded ? 'true' : 'false'}" data-group-toggle="\${groupKey}" style="padding-left:6px;font-weight:700;color:#2c3d52;">
      <span class="tia-tree-caret">\${caretIcon}</span>
      <span class="tia-tree-icon">\${folderIcon}</span>
      <span class="tia-tree-node-label">Sub-SCADA Projects (\${app.subScadas.length})</span>
      <span class="tia-tree-badge">\${app.subScadas.length}</span>
    </div>
  \`);

  if (isExpanded) {
    for (const sub of app.subScadas) {
      const subKey = \`sub:\${sub.id}\`;
      const subExpanded = app.expandedGroups.has(subKey);
      const subCaret = winccIcon(subExpanded ? 'chevron-down' : 'chevron-right', 10);
      const subIcon = winccIcon('project', 13);
      parts.push(\`
        <div class="tia-tree-node" role="treeitem" aria-expanded="\${subExpanded ? 'true' : 'false'}" data-group-toggle="\${escHtml(subKey)}" style="padding-left:18px;font-weight:600;color:#1d406b;" title="\${escHtml(sub.name)} (\${sub.deviceCount} devices · \${sub.tagCount} tags)">
          <span class="tia-tree-caret">\${subCaret}</span>
          <span class="tia-tree-icon">\${subIcon}</span>
          <span class="tia-tree-node-label">\${escHtml(sub.name)}</span>
          <span class="tia-tree-badge">\${sub.deviceCount}D</span>
        </div>
      \`);
      if (subExpanded) {
        parts.push(renderGroupedDevicesTreeHtml({
          scopeKey: subKey,
          devices: sub.devices,
          baseIndent: 30,
          isSubScada: true,
          subId: sub.id,
        }));
        const sumNavId = \`sub-scada:\${sub.id}\`;
        const sumSel = app.activeId === sumNavId ? ' selected' : '';
        parts.push(\`
          <div class="tia-tree-node\${sumSel}" role="treeitem" aria-selected="\${app.activeId === sumNavId ? 'true' : 'false'}" data-nav-id="\${escHtml(sumNavId)}" style="padding-left:36px;" title="\${escHtml(sub.name)} — Feature Matrix &amp; Summary">
            <span class="tia-tree-caret" aria-hidden="true"></span>
            <span class="tia-tree-icon">\${winccIcon('features', 13)}</span>
            <span class="tia-tree-node-label">Feature Matrix / Summary</span>
            <span class="tia-tree-badge">\${(sub.enabledModules || []).length}</span>
          </div>
        \`);
        if (sub.hasDesignScene && canUserSeeNav('design-studio')) {
          const sceneNavId = \`sub-scada-scene:\${sub.id}\`;
          const sceneSel = app.activeId === sceneNavId ? ' selected' : '';
          parts.push(\`
            <div class="tia-tree-node\${sceneSel}" role="treeitem" aria-selected="\${app.activeId === sceneNavId ? 'true' : 'false'}" data-nav-id="\${escHtml(sceneNavId)}" style="padding-left:36px;" title="\${escHtml(sub.name)} — Design View">
              <span class="tia-tree-caret" aria-hidden="true"></span>
              <span class="tia-tree-icon">\${winccIcon('feature-design', 13)}</span>
              <span class="tia-tree-node-label">Design View</span>
            </div>
          \`);
        }
      }
    }
  }

  return parts.join('');
}

function renderConnectivitySectionHtml(connItems) {
  const showDevicesBranch = app.projectDevices.length > 0 && (canUserSeeNav('comm') || canUserSeeNav('device-config'));
  if (!connItems.length && !showDevicesBranch) return '';
  const groupKey = 'connectivity';
  const isExpanded = app.expandedGroups.has(groupKey);
  const caretIcon = winccIcon(isExpanded ? 'chevron-down' : 'chevron-right', 11);
  const folderIcon = winccIcon(isExpanded ? 'folder-open' : 'folder', 14);
  const totalItems = connItems.length + (showDevicesBranch ? 1 : 0);
  const parts = [];

  parts.push(\`
    <div class="tia-tree-node" role="treeitem" aria-expanded="\${isExpanded ? 'true' : 'false'}" data-group-toggle="\${groupKey}" style="padding-left:6px;font-weight:700;color:#2c3d52;">
      <span class="tia-tree-caret">\${caretIcon}</span>
      <span class="tia-tree-icon">\${folderIcon}</span>
      <span class="tia-tree-node-label">Connectivity</span>
      <span class="tia-tree-badge">\${totalItems}</span>
    </div>
  \`);

  if (isExpanded) {
    if (showDevicesBranch) {
      parts.push(renderGroupedDevicesTreeHtml({
        scopeKey: 'main',
        devices: app.projectDevices,
        baseIndent: 20,
        isSubScada: false,
      }));
    }
    for (const item of connItems) {
      const selectedCls = app.activeId === item.id ? ' selected' : '';
      const iconHtml = winccIcon(item.iconKey || VIEW_ICON_KEY[item.id] || 'comm', 14);
      parts.push(\`
        <div class="tia-tree-node\${selectedCls}" role="treeitem" aria-selected="\${app.activeId === item.id ? 'true' : 'false'}" data-nav-id="\${escHtml(item.id)}" style="padding-left:26px;" title="\${escHtml(item.name)}">
          <span class="tia-tree-caret" aria-hidden="true"></span>
          <span class="tia-tree-icon">\${iconHtml}</span>
          <span class="tia-tree-node-label">\${escHtml(item.name)}</span>
        </div>
      \`);
    }
  }

  return parts.join('');
}

function renderNavigation() {
  const nav = document.getElementById('rtSidebarNav');
  const countChip = document.getElementById('rtModCount');
  const visibleModules = app.enabledModules.filter((m) => canUserSeeNav(m.id));
  if (countChip) countChip.textContent = \`\${visibleModules.length} MOD\`;

  const opItems = visibleModules.map((mod) => {
    if (mod.id === 'trends') {
      return {
        id: mod.id,
        name: mod.name,
        iconKey: VIEW_ICON_KEY[mod.id] || 'feature-trends',
        children: [
          { id: 'trends:single', name: 'Single Device & Parameter', iconKey: 'feature-trends' },
          { id: 'trends:multi', name: 'Multi Device & Parameter', iconKey: 'feature-trends' },
        ],
      };
    }
    // Dynamic collapsible zone hierarchy under Design (2D/3D Studio) when scene defines zones.
    if (mod.id === 'design-studio' && Array.isArray(app.designZones) && app.designZones.length > 0) {
      return {
        id: mod.id,
        name: mod.name,
        iconKey: VIEW_ICON_KEY[mod.id] || 'feature-design',
        children: [
          { id: 'design-studio:main', name: 'Main Plant View', iconKey: 'feature-design' },
          ...app.designZones.map((z) => ({
            id: \`design-studio:zone:\${z.id}\`,
            name: z.name,
            iconKey: 'feature-design',
            zoneAlarm: {
              activeCount: z.activeCount,
              unackCount: z.unackCount,
              badQualityCount: z.badQualityCount,
              staleCount: z.staleCount,
              blinkState: z.blinkState,
              severity: z.severity,
            },
          })),
        ],
      };
    }
    return {
      id: mod.id,
      name: mod.name,
      iconKey: VIEW_ICON_KEY[mod.id] || 'feature-overview',
    };
  });

  const connItems = [
    { id: 'comm', name: 'Communication & Tags', iconKey: 'comm' },
    { id: 'device-config', name: 'Device Config', iconKey: 'devices' },
  ].filter((item) => canUserSeeNav(item.id));

  const adminItems = app.rbacUser?.is_admin
    ? [
        { id: 'admin-dashboard', name: 'Admin Dashboard', iconKey: 'feature-rbac', badgeText: 'ADMIN' },
        { id: 'user-management', name: 'Users', iconKey: 'user' },
        { id: 'role-management', name: 'Roles', iconKey: 'properties' },
      ]
    : [];

  const html = [
    renderTreeGroupHtml('operations', 'SCADA Operations / Features', opItems),
    renderSubScadasSectionHtml(),
    renderConnectivitySectionHtml(connItems),
    renderTreeGroupHtml('admin', 'Administration', adminItems),
  ].filter(Boolean).join('');

  if (nav) {
    nav.innerHTML = html || '<div class="tia-empty-state" style="margin:6px;padding:12px;">No runtime views assigned to this account.</div>';

    nav.querySelectorAll('[data-group-mode-scope]').forEach((btn) => {
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const scopeKey = btn.dataset.groupModeScope;
        const mode = btn.dataset.groupMode === 'protocol' ? 'protocol' : 'device';
        if (!scopeKey) return;
        app.deviceGroupModes[scopeKey] = mode;
        app.expandedGroups.add(\`\${scopeKey}:devices\`);
        renderNavigation();
      });
    });

    nav.querySelectorAll('[data-group-toggle]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.dataset.groupToggle;
        if (!key) return;
        if (app.expandedGroups.has(key)) app.expandedGroups.delete(key);
        else app.expandedGroups.add(key);
        renderNavigation();
      });
    });

    nav.querySelectorAll('[data-device-nav]').forEach((el) => {
      el.addEventListener('click', () => {
        const devId = el.dataset.deviceNav;
        const subId = el.dataset.deviceSub;
        if (!devId) return;
        if (subId) {
          void activateView(\`sub-scada:\${subId}\`, { focusDeviceId: devId });
        } else if (canUserSeeNav('comm')) {
          window.__mergeSelectDeviceId = devId;
          void activateView('comm');
        }
      });
    });

    nav.querySelectorAll('[data-nav-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.navId;
        if (id) void activateView(id);
      });
    });
  }
}

async function rerenderActiveView() {
  if (!app.activeId) return;
  if (app.mountedModId) {
    unmountActiveModule();
  }
  await activateView(app.activeId);
}

function setEntError(message) {
  const errEl = document.getElementById('entErrorBanner');
  if (!errEl) return;
  if (!message) {
    errEl.style.display = 'none';
    errEl.textContent = '';
    return;
  }
  errEl.textContent = String(message);
  errEl.style.display = 'flex';
}

function setEntSuccess(htmlOrText) {
  const okEl = document.getElementById('entSuccessBanner');
  if (!okEl) return;
  if (!htmlOrText) {
    okEl.style.display = 'none';
    okEl.innerHTML = '';
    return;
  }
  okEl.innerHTML = htmlOrText;
  okEl.style.display = 'flex';
}

function renderEntitlementStatus(status) {
  const projEl = document.getElementById('entProjId');
  const fpEl = document.getElementById('entKeyFp');
  const cntEl = document.getElementById('entGrantCount');
  const badgeEl = document.getElementById('entIntegrityBadge');
  const listEl = document.getElementById('entGrantsList');

  if (projEl) projEl.textContent = status?.projectId || app.project?.id || '—';
  const fp = status?.publicKeyFingerprint || app.entitlement?.keyFingerprint || 'NOT CONFIGURED';
  if (fpEl) fpEl.textContent = fp;

  const grants = Array.isArray(status?.grants) ? status.grants : [];
  if (cntEl) cntEl.textContent = String(grants.length);

  if (badgeEl) {
    if (status?.tamperDetected) {
      badgeEl.className = 'tia-badge crit';
      badgeEl.textContent = \`TAMPER DETECTED (\${Number(status.tamperedCount || 1)})\`;
    } else if (status?.enforced) {
      badgeEl.className = 'tia-badge ok';
      badgeEl.textContent = 'VERIFIED';
    } else {
      badgeEl.className = 'tia-badge info';
      badgeEl.textContent = 'VERIFIED · OPEN';
    }
  }

  if (listEl) {
    if (!grants.length) {
      listEl.innerHTML = '<div style="font-size:11px;color:#596678;padding:6px 8px;border:1px dashed #a4afbe;background:#f8fafc;">No signed entitlement grants applied yet.</div>';
    } else {
      listEl.innerHTML = grants.map((g) => {
        const featCount = g.features && typeof g.features === 'object' ? Object.keys(g.features).length : 0;
        const badgeCls = g.valid ? 'ok' : (g.expired ? 'warn' : 'crit');
        const badgeLbl = g.valid ? 'VALID' : (g.expired ? 'EXPIRED' : 'INVALID');
        const typeLbl = String(g.grantType || 'grant').toUpperCase();
        const ts = g.appliedAt ? new Date(g.appliedAt).toLocaleString() : '';
        return \`
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;background:#f8fafc;border:1px solid #c8d0dc;font-size:11px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;">
              <span class="tia-badge info">\${escHtml(typeLbl)}</span>
              <span class="mono" style="font-weight:700;color:#1b222c;">\${escHtml(g.grantId || '')}</span>
              <span style="color:#596678;">\${featCount} feature(s)</span>
              \${g.issuedBy ? \`<span style="color:#364252;">by \${escHtml(g.issuedBy)}</span>\` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              \${ts ? \`<span class="mono" style="font-size:10px;color:#596678;">\${escHtml(ts)}</span>\` : ''}
              <span class="tia-badge \${badgeCls}">\${badgeLbl}</span>
            </div>
          </div>
        \`;
      }).join('');
    }
  }
}

async function refreshEntitlementModalStatus() {
  if (!app.project?.id) return;
  try {
    const res = await fetch(
      \`/api/modules/entitlements/status?projectId=\${encodeURIComponent(app.project.id)}\`,
      { cache: 'no-store' }
    );
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setEntError(data.error || \`Failed to query entitlement status (HTTP \${res.status}).\`);
      return;
    }
    app.entitlement = {
      enforced: Boolean(data.enforced),
      keyFingerprint: data.publicKeyFingerprint || app.entitlement?.keyFingerprint || null,
    };
    renderEntitlementStatus(data);
  } catch (err) {
    setEntError(\`Unable to reach entitlement status API: \${err?.message || err}\`);
  }
}

async function openEntitlementModal(hint = null) {
  if (!app.rbacUser || !canUserUnlockTags(app.rbacUser)) return;
  const scrim = document.getElementById('rtEntitlementScrim');
  if (!scrim) return;
  app.entModalOpen = true;
  setEntError('');
  setEntSuccess('');
  const actorEl = document.getElementById('entActorInput');
  if (actorEl && app.rbacUser?.username && (!actorEl.value.trim() || actorEl.value.trim() === 'Field Engineer')) {
    actorEl.value = app.rbacUser.username;
  }
  const hintEl = document.getElementById('entTargetHintBanner');
  if (hintEl) {
    const targetTag = typeof hint?.tag === 'string' ? hint.tag.trim() : '';
    if (targetTag) {
      const metaParts = [
        typeof hint?.pointName === 'string' ? hint.pointName.trim() : '',
        typeof hint?.deviceName === 'string' ? hint.deviceName.trim() : '',
      ].filter(Boolean);
      const metaSuffix = metaParts.length ? \` (\${escHtml(metaParts.join(' · '))})\` : '';
      hintEl.innerHTML = \`<span><strong>Target Locked Tag:</strong> <code class="mono">\${escHtml(targetTag)}</code>\${metaSuffix}</span>\`;
      hintEl.style.display = 'flex';
    } else {
      hintEl.innerHTML = '';
      hintEl.style.display = 'none';
    }
  }
  scrim.classList.add('open');
  scrim.setAttribute('aria-hidden', 'false');
  await refreshEntitlementModalStatus();
  document.getElementById('entTokenInput')?.focus();
}

function closeEntitlementModal() {
  const scrim = document.getElementById('rtEntitlementScrim');
  if (!scrim) return;
  app.entModalOpen = false;
  scrim.classList.remove('open');
  scrim.setAttribute('aria-hidden', 'true');
  const tokenEl = document.getElementById('entTokenInput');
  const fileEl = document.getElementById('entFileInput');
  const fileStatusEl = document.getElementById('entFileStatus');
  if (tokenEl) tokenEl.value = '';
  if (fileEl) fileEl.value = '';
  if (fileStatusEl) fileStatusEl.textContent = '';
}

async function applyEntitlementUnlockKey() {
  if (app.entApplying || !app.project?.id) return;
  const tokenEl = document.getElementById('entTokenInput');
  const actorEl = document.getElementById('entActorInput');
  const fileEl = document.getElementById('entFileInput');
  const fileStatusEl = document.getElementById('entFileStatus');
  const applyBtn = document.getElementById('entApplyBtn');

  const rawToken = String(tokenEl?.value || '').trim();
  const defaultActor = String(app.rbacUser?.username || '').trim() || 'Field Engineer';
  const actor = String(actorEl?.value || '').trim() || defaultActor;
  if (!rawToken) {
    setEntSuccess('');
    setEntError('Please upload a signed .ngxunlock file or paste a signed unlock token first.');
    return;
  }

  app.entApplying = true;
  setEntError('');
  setEntSuccess('');
  if (applyBtn) {
    applyBtn.disabled = true;
    applyBtn.textContent = 'Verifying Ed25519 Signature...';
  }

  try {
    const res = await fetch('/api/modules/entitlements/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: app.project.id,
        token: rawToken,
        actor,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const codePrefix = data.code ? \`[\${data.code}] \` : \`[HTTP \${res.status}] \`;
      setEntError(\`\${codePrefix}\${data.error || 'Entitlement verification failed.'}\`);
      return;
    }

    const newlyTags = Array.isArray(data.newlyEnabledTags) ? data.newlyEnabledTags : [];
    const appliedGrant = Array.isArray(data.status?.grants)
      ? data.status.grants.find((g) => g.grantId === data.grantId)
      : null;
    const targetFeatures = appliedGrant?.features && typeof appliedGrant.features === 'object'
      ? Object.keys(appliedGrant.features)
      : [];

    const tagsHtml = newlyTags.length
      ? newlyTags.map((t) => \`<code>\${escHtml(t)}</code>\`).join(' ')
      : '<span style="color:#596678;">(no previously locked tags added)</span>';
    const featsHtml = targetFeatures.length
      ? targetFeatures.map((f) => \`<code>\${escHtml(f)}</code>\`).join(' ')
      : '<span>—</span>';

    setEntSuccess(
      \`<div><strong>Signed key verified &amp; applied live (\${escHtml(data.grantId || '')})</strong> — Zero restart.</div>\` +
      \`<div><strong>Newly Unlocked Tags:</strong> \${tagsHtml}</div>\` +
      \`<div><strong>Target Features:</strong> \${featsHtml}</div>\`
    );

    if (tokenEl) tokenEl.value = '';
    if (fileEl) fileEl.value = '';
    if (fileStatusEl) fileStatusEl.textContent = '';

    if (data.status) {
      app.entitlement = {
        enforced: Boolean(data.status.enforced),
        keyFingerprint: data.status.publicKeyFingerprint || app.entitlement?.keyFingerprint || null,
      };
      renderEntitlementStatus(data.status);
    } else {
      await refreshEntitlementModalStatus();
    }

    showToast(\`Unlock key applied live: \${newlyTags.length} tag(s) enabled.\`, 4500);
    await pollRuntimeSummary();
    window.dispatchEvent(new CustomEvent('ngx-entitlement-unlocked', {
      detail: { grantId: data.grantId, newlyEnabledTags: newlyTags },
    }));
    if (app.activeId !== 'comm') {
      await rerenderActiveView();
    }
  } catch (err) {
    setEntError(\`Network error while applying unlock key: \${err?.message || err}\`);
  } finally {
    app.entApplying = false;
    if (applyBtn) {
      applyBtn.disabled = false;
      applyBtn.innerHTML = \`\${winccIcon('check', 13)}<span>Verify &amp; Apply Signed Unlock Key</span>\`;
    }
  }
}

function wireEntitlementConsole() {
  const scrim = document.getElementById('rtEntitlementScrim');
  const closeBtn = document.getElementById('entCloseBtn');
  const cancelBtn = document.getElementById('entCancelBtn');
  const refreshBtn = document.getElementById('entRefreshBtn');
  const applyBtn = document.getElementById('entApplyBtn');
  const fileEl = document.getElementById('entFileInput');
  const fileStatusEl = document.getElementById('entFileStatus');
  const tokenEl = document.getElementById('entTokenInput');
  const footerRow = document.getElementById('sbStorageFooterRow');
  const toolbarEntBtn = document.getElementById('rtEntitlementBtn');

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'E' || e.key === 'e')) {
      if (!app.rbacUser || !canUserUnlockTags(app.rbacUser)) return;
      e.preventDefault();
      if (app.entModalOpen) closeEntitlementModal();
      else void openEntitlementModal();
      return;
    }
    if (e.key === 'Escape' && app.entModalOpen) {
      e.preventDefault();
      closeEntitlementModal();
    }
  });

  toolbarEntBtn?.addEventListener('click', () => {
    void openEntitlementModal();
  });

  if (footerRow) {
    let clickCount = 0;
    let clickTimer = null;
    footerRow.addEventListener('click', () => {
      if (!app.rbacUser || !canUserUnlockTags(app.rbacUser)) return;
      clickCount += 1;
      if (clickTimer) clearTimeout(clickTimer);
      if (clickCount >= 3) {
        clickCount = 0;
        void openEntitlementModal();
      } else {
        clickTimer = setTimeout(() => { clickCount = 0; }, 650);
      }
    });
  }

  scrim?.addEventListener('click', (e) => {
    if (e.target === scrim) closeEntitlementModal();
  });
  closeBtn?.addEventListener('click', closeEntitlementModal);
  cancelBtn?.addEventListener('click', closeEntitlementModal);
  refreshBtn?.addEventListener('click', () => { void refreshEntitlementModalStatus(); });
  applyBtn?.addEventListener('click', () => { void applyEntitlementUnlockKey(); });

  fileEl?.addEventListener('change', async () => {
    const file = fileEl.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      if (tokenEl) tokenEl.value = content.trim();
      if (fileStatusEl) fileStatusEl.textContent = \`Loaded: \${file.name} (\${content.length} bytes)\`;
      setEntError('');
    } catch (err) {
      setEntError(\`Failed to read unlock file: \${err?.message || err}\`);
    }
  });
}

async function pollRuntimeSummary() {
  if (!app.project?.id) return;
  try {
    const res = await fetch(\`/api/modules/project/\${encodeURIComponent(app.project.id)}/summary\`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const unackCount = Number(data.unackAlarmCount || 0);
    updateAlarmIndicators(Number(data.activeAlarmCount || 0), unackCount);
    applyLiveConnectionState(data);
    const hasTrackedUnack = Boolean(app.alarmAnnunciator?.getHornStatus?.()?.hasUnack);
    if ((unackCount > 0 || hasTrackedUnack) && app.alarmAnnunciator && typeof app.alarmAnnunciator.syncNow === 'function') {
      void app.alarmAnnunciator.syncNow();
    }
  } catch {
    // Retry on next poll tick
  }
}

function teardownRuntimeShell() {
  if (app.summaryTimer) {
    clearInterval(app.summaryTimer);
    app.summaryTimer = null;
  }
  if (app.alarmAnnunciator && typeof app.alarmAnnunciator.destroy === 'function') {
    try {
      app.alarmAnnunciator.destroy();
    } catch {
      // Ignore annunciator teardown error
    }
    app.alarmAnnunciator = null;
  }
  updateHornIndicator(null);
  if (app.redundancyFailover && typeof app.redundancyFailover.destroy === 'function') {
    try {
      app.redundancyFailover.destroy();
    } catch {
      // Ignore failover teardown error
    }
    app.redundancyFailover = null;
  }
  if (app.licenseMonitor && typeof app.licenseMonitor.destroy === 'function') {
    try {
      app.licenseMonitor.destroy();
    } catch {
      // Ignore license monitor teardown error
    }
    app.licenseMonitor = null;
  }
  if (app.displayProfileAutoFit && typeof app.displayProfileAutoFit.dispose === 'function') {
    try {
      app.displayProfileAutoFit.dispose();
    } catch {
      // Ignore display profile auto-fit teardown error
    }
    app.displayProfileAutoFit = null;
  }
}

// M-6: Default Chromeless HMI Fullscreen + One-Click Toggle for Go/Run, Browser & Installed Client Runtime.
// - Installed / START_RUNTIME.cmd launches Edge/Chrome with "--app=... --start-maximized --start-fullscreen"
//   (no tab bar, no localhost URL bar even after pressing ESC).
// - Standard browser tabs attempt immediate fullscreen on boot and automatically arm on the first trusted
//   user gesture (e.g., Login click or first interaction) to comply with Chrome/Edge user-activation policy.
// - Pressing ESC or clicking "Exit Fullscreen" cleanly disarms auto-fullscreen so the operator stays in control.
const RT_FS_ENTER_SVG = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="2,6 2,2 6,2"/><polyline points="10,2 14,2 14,6"/><polyline points="14,10 14,14 10,14"/><polyline points="6,14 2,14 2,10"/></svg>';
const RT_FS_EXIT_SVG = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="6,2 6,6 2,6"/><polyline points="10,2 10,6 14,6"/><polyline points="14,10 10,10 10,14"/><polyline points="2,10 6,10 6,14"/></svg>';

function isRuntimeFullscreenActive() {
  return Boolean(
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    window.matchMedia?.('(display-mode: fullscreen)')?.matches
  );
}

function syncFullscreenButtonState() {
  const btn = document.getElementById('rtFullscreenBtn');
  const lbl = document.getElementById('rtFullscreenLabel');
  const icon = document.getElementById('rtFullscreenIcon');
  if (!btn) return;
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  btn.classList.toggle('active', isFs);
  btn.setAttribute('aria-pressed', isFs ? 'true' : 'false');
  btn.title = isFs ? 'Exit Chromeless HMI Fullscreen (Esc)' : 'Enter Chromeless HMI Fullscreen';
  if (lbl) lbl.textContent = isFs ? 'Exit Fullscreen' : 'Fullscreen';
  if (icon) icon.innerHTML = isFs ? RT_FS_EXIT_SVG : RT_FS_ENTER_SVG;
}

async function enterRuntimeFullscreen({ silent = false, forceDom = false } = {}) {
  const docEl = document.documentElement;
  const alreadyFs = forceDom
    ? Boolean(document.fullscreenElement || document.webkitFullscreenElement)
    : isRuntimeFullscreenActive();
  if (alreadyFs) {
    syncFullscreenButtonState();
    return true;
  }
  try {
    if (typeof docEl?.requestFullscreen === 'function') {
      await docEl.requestFullscreen();
      syncFullscreenButtonState();
      return true;
    }
    if (typeof docEl?.webkitRequestFullscreen === 'function') {
      docEl.webkitRequestFullscreen();
      syncFullscreenButtonState();
      return true;
    }
  } catch (err) {
    if (!silent) {
      showToast(\`Fullscreen request blocked: \${err?.message || err}\`, 3000);
    }
  }
  syncFullscreenButtonState();
  return false;
}

function wireFullscreenToggle() {
  const btn = document.getElementById('rtFullscreenBtn');
  const docEl = document.documentElement;
  const supported = Boolean(
    document.fullscreenEnabled ||
    document.webkitFullscreenEnabled ||
    typeof docEl?.requestFullscreen === 'function' ||
    typeof docEl?.webkitRequestFullscreen === 'function'
  );
  if (!supported) {
    if (btn) btn.style.display = 'none';
    return;
  }

  // Track whether automatic first-launch fullscreen is still armed.
  // Disarms permanently once fullscreen succeeds or the operator manually toggles/exits (ESC).
  let autoFullscreenArmed = !isRuntimeFullscreenActive();

  const disarmAutoFullscreen = () => {
    if (!autoFullscreenArmed) return;
    autoFullscreenArmed = false;
    document.removeEventListener('pointerdown', handleFirstUserGestureForFullscreen, true);
    document.removeEventListener('keydown', handleFirstUserGestureForFullscreen, true);
  };

  function handleFirstUserGestureForFullscreen(evt) {
    if (!autoFullscreenArmed) {
      disarmAutoFullscreen();
      return;
    }
    // Never hijack ESC / F11 or manual clicks on the Fullscreen button itself.
    if (evt?.type === 'keydown' && (evt.key === 'Escape' || evt.key === 'F11')) {
      disarmAutoFullscreen();
      return;
    }
    if (btn && evt?.target && btn.contains(evt.target)) {
      disarmAutoFullscreen();
      return;
    }
    // Disarm first so an operator pressing ESC later is never forced back into fullscreen.
    disarmAutoFullscreen();
    void enterRuntimeFullscreen({ silent: true });
  }

  if (btn) {
    btn.addEventListener('click', async () => {
      disarmAutoFullscreen();
      try {
        const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
        if (isFs) {
          if (typeof document.exitFullscreen === 'function') {
            await document.exitFullscreen();
          } else if (typeof document.webkitExitFullscreen === 'function') {
            document.webkitExitFullscreen();
          }
        } else {
          await enterRuntimeFullscreen({ silent: false, forceDom: true });
        }
      } catch (err) {
        showToast(\`Fullscreen request blocked: \${err?.message || err}\`, 3000);
      } finally {
        syncFullscreenButtonState();
      }
    });
  }

  const onFullscreenChange = () => {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      disarmAutoFullscreen();
    }
    syncFullscreenButtonState();
  };

  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  syncFullscreenButtonState();

  // Default Fullscreen on client launch:
  // 1) Try immediate silent fullscreen (succeeds in permissive/kiosk/app contexts).
  // 2) If browser user-activation policy blocks automatic load-time fullscreen, arm on the
  //    very first trusted gesture (e.g. Login Sign-In click or first click on the screen).
  if (autoFullscreenArmed) {
    document.addEventListener('pointerdown', handleFirstUserGestureForFullscreen, true);
    document.addEventListener('keydown', handleFirstUserGestureForFullscreen, true);
    void enterRuntimeFullscreen({ silent: true }).then((ok) => {
      if (ok) disarmAutoFullscreen();
    });
  }
}

window.addEventListener('pagehide', teardownRuntimeShell);

async function init() {
  document.documentElement.setAttribute('data-theme', 'light');
  state.theme = 'light';
  injectStaticIcons();
  startClock();
  wireEntitlementConsole();
  wireFullscreenToggle();
  // Ensure initial DOM chrome strictly matches default collapsed sidebar before bootstrap paints.
  setSidebarCollapsed(true);

  document.getElementById('rtSidebarToggleBtn')?.addEventListener('click', () => {
    app.userToggledSidebar = true;
    setSidebarCollapsed(!app.sidebarCollapsed);
  });
  document.getElementById('rtRailTreeBtn')?.addEventListener('click', () => {
    app.userToggledSidebar = true;
    setSidebarCollapsed(!app.sidebarCollapsed);
  });
  document.getElementById('rtTreeHideBtn')?.addEventListener('click', () => {
    app.userToggledSidebar = true;
    setSidebarCollapsed(true);
  });
  document.getElementById('rtTreeExpandAllBtn')?.addEventListener('click', () => {
    const next = new Set(['operations', 'connectivity', 'admin', 'mod:trends', 'mod:design-studio', 'main:devices']);
    if (Array.isArray(app.subScadas) && app.subScadas.length > 0) {
      next.add('sub-scadas');
      for (const s of app.subScadas) {
        next.add(\`sub:\${s.id}\`);
        next.add(\`sub:\${s.id}:devices\`);
      }
    }
    app.expandedGroups = next;
    renderNavigation();
  });
  document.getElementById('rtTreeCollapseAllBtn')?.addEventListener('click', () => {
    app.expandedGroups = new Set();
    renderNavigation();
  });
  document.getElementById('rtAlarmChip')?.addEventListener('click', () => {
    if (app.enabledModules.some((m) => m.id === 'alarms') && canUserSeeNav('alarms')) {
      void activateView('alarms');
    }
  });
  document.getElementById('rtHornBtn')?.addEventListener('click', () => {
    const ann = app.alarmAnnunciator;
    if (!ann) return;
    const mode = ann.getHornStatus?.()?.mode || 'IDLE';
    if (mode === 'AUDIO_LOCKED') {
      void ann.unlockAudio?.();
    } else if (mode === 'SOUNDING') {
      ann.silenceHorn?.();
    } else if (mode === 'SILENCED') {
      ann.openIfUnack?.();
    }
  });

  try {
    // 1. Minimal public health probe to discover pinned projectId/projectName before Login Gate
    const healthRes = await fetch('/api/health', { cache: 'no-store' });
    const healthData = await healthRes.json();
    if (!healthRes.ok || !healthData.ok || !healthData.projectId) {
      throw new Error(healthData.error || \`Runtime health check failed (HTTP \${healthRes.status})\`);
    }

    // 1.5 Phase 4 First-Run License Activation Gate (fail-closed BEFORE RBAC login / drivers / HMI)
    if (healthData.license?.enforced && !healthData.license?.allowRuntimeStart) {
      const licGateMod = await import('/modules/runtime-license/ui/activationGate.js');
      if (typeof licGateMod?.runRuntimeActivationGate !== 'function') {
        throw new Error('Runtime license activation gate module unavailable.');
      }
      await licGateMod.runRuntimeActivationGate({
        projectId: healthData.projectId,
        projectName: healthData.projectName || healthData.projectId,
      });
    }

    // 2. Industrial Loading + Per-Project RBAC Login Gate (fail-closed)
    try {
      const gateMod = await import('/modules/rbac-admin/bootGate.js');
      if (typeof gateMod?.runProjectAuthGate !== 'function') {
        throw new Error('Standalone authentication module unavailable.');
      }
      const authResult = await gateMod.runProjectAuthGate({
        projectId: healthData.projectId,
        projectName: healthData.projectName || healthData.projectId,
      });
      if (!authResult?.user) {
        throw new Error('Authentication session not established.');
      }
      app.rbacUser = authResult.user;
    } catch (gateErr) {
      app.rbacUser = null;
      const modHost = document.getElementById('view-mod-host');
      if (modHost) {
        modHost.classList.add('active');
        modHost.innerHTML = \`
          <div class="tia-fieldset" style="max-width:460px;margin:48px auto;">
            <div class="tia-fieldset-title">
              <span style="display:inline-flex;align-items:center;gap:5px;">\${winccIcon('lock', 13)}<span>Authentication Required</span></span>
            </div>
            <p style="color:#c42b2b;font-size:11.5px;margin:0 0 10px 0;">\${escHtml(gateErr?.message || 'Unable to verify project login session.')}</p>
            <button type="button" class="tia-btn primary" id="rtRetryAuthBtn">Retry Sign-In</button>
          </div>
        \`;
        modHost.querySelector('#rtRetryAuthBtn')?.addEventListener('click', () => window.location.reload());
      }
      return;
    }

    // Load pure Device-wise / Protocol-wise project tree grouping helper (safe inline fallback if absent)
    try {
      const grpMod = await import('/js/project-tree-grouping.js');
      if (typeof grpMod?.groupDevicesForTree === 'function') {
        app.groupDevicesFn = grpMod.groupDevicesForTree;
      }
      if (typeof grpMod?.normalizeProtocolLabel === 'function') {
        app.normalizeProtocolLabelFn = grpMod.normalizeProtocolLabel;
      }
    } catch {
      app.groupDevicesFn = fallbackGroupDevicesForTree;
      app.normalizeProtocolLabelFn = fallbackNormalizeProtocolLabel;
    }

    // 3. Authenticated bootstrap (protected by requireStandaloneSession on server)
    const res = await fetch('/api/runtime/bootstrap', { cache: 'no-store', credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || \`Bootstrap failed (HTTP \${res.status})\`);
    }

    app.project = data.project;
    app.projectDevices = Array.isArray(data.devices) ? data.devices : [];
    app.subScadas = Array.isArray(data.subScadas) ? data.subScadas : [];
    if (app.subScadas.length > 0) {
      app.expandedGroups.add('sub-scadas');
    }
    app.enabledModules = Array.isArray(data.enabledModules) ? data.enabledModules : [];
    app.entitlement = data.entitlement || { enforced: false, keyFingerprint: null };
    app.designFeature = data.designFeature || null;
    app.startupView = data.startupView || null;
    app.displayProfile = data.displayProfile?.profile || data.displayProfile || null;
    window.__mergeActiveAiProject = data.project;
    state.activeProjectId = data.project.id;

    // Respect per-project startup sidebar preference (defaults to collapsed = true).
    const preferSidebarCollapsed = app.startupView?.sidebarCollapsed !== false;

    // Auto-fit typography, touch/desktop control density, and sidebar collapse across ALL SCADA features.
    // IMPORTANT: When startup sidebar policy is collapsed (default), wide desktop viewports must NOT
    // force-expand the sidebar; auto-fit only collapses on narrow viewports unless project explicitly requested expanded.
    try {
      const dpMod = await import('/display-profile/presentation/runtimeAutoFit.js');
      if (typeof dpMod?.initDisplayProfileAutoFit === 'function') {
        app.displayProfileAutoFit = dpMod.initDisplayProfileAutoFit({
          profile: app.displayProfile || undefined,
          onChange: (metrics) => {
            if (metrics && typeof metrics.sidebarCollapsed === 'boolean' && !app.userToggledSidebar) {
              const nextCollapsed = preferSidebarCollapsed ? true : metrics.sidebarCollapsed;
              setSidebarCollapsed(nextCollapsed);
            }
          },
        });
      }
    } catch {
      // Fail gracefully if display-profile runtime assets are absent.
    }
    if (!app.userToggledSidebar) {
      const autoFitCollapsed = Boolean(app.displayProfileAutoFit?.getMetrics?.()?.sidebarCollapsed);
      setSidebarCollapsed(preferSidebarCollapsed || autoFitCollapsed);
    }

    const userBadge = document.getElementById('rtUserBadge');
    const adminBtn = document.getElementById('rtAdminDashBtn');
    const entBtn = document.getElementById('rtEntitlementBtn');
    const logoutBtn = document.getElementById('rtLogoutBtn');
    if (app.rbacUser) {
      const roleName = app.rbacUser.roleName || app.rbacUser.role || (app.rbacUser.is_admin ? 'Admin' : 'User');
      if (userBadge) {
        userBadge.style.display = 'inline-flex';
        userBadge.innerHTML = \`\${winccIcon('user', 12)}<span>\${escHtml(app.rbacUser.username)} · \${escHtml(roleName)}</span>\`;
      }
      if (adminBtn && app.rbacUser.is_admin) {
        adminBtn.style.display = 'inline-flex';
        adminBtn.addEventListener('click', () => { void activateView('admin-dashboard'); });
      }
      const canUnlockTags = canUserUnlockTags(app.rbacUser);
      if (entBtn) {
        entBtn.style.display = canUnlockTags ? 'inline-flex' : 'none';
      }
      const unlockTagLimitBtn = document.getElementById('rtUnlockTagLimitBtn');
      if (unlockTagLimitBtn) {
        const showP5Btn = Boolean(healthData.license?.enforced && canUnlockTags);
        unlockTagLimitBtn.style.display = showP5Btn ? 'inline-flex' : 'none';
        if (showP5Btn) {
          unlockTagLimitBtn.addEventListener('click', async () => {
            try {
              const wbMod = await import('/modules/runtime-license/ui/tagLimitUnlockWorkbench.js');
              if (typeof wbMod?.openTagLimitUnlockWorkbench === 'function') {
                await wbMod.openTagLimitUnlockWorkbench({
                  initialStep: 'unlock',
                  showToast,
                  onCommitted: async () => {
                    await pollRuntimeSummary();
                    await rerenderActiveView();
                  },
                  onFeatureBuilderApplied: async () => {
                    await pollRuntimeSummary();
                    await rerenderActiveView();
                  },
                });
              }
            } catch (err) {
              showToast(\`Failed to open Unlock Tag Limit workbench: \${err?.message || err}\`, 4500);
            }
          });
        }
      }
      if (logoutBtn) {
        logoutBtn.style.display = 'inline-flex';
        logoutBtn.addEventListener('click', async () => {
          teardownRuntimeShell();
          try { await fetch('/api/modules/rbac-admin/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
          window.location.reload();
        });
      }
    }

    const projName = data.project.name || data.project.id;
    const projEl = document.getElementById('rtProjectName');
    if (projEl) projEl.textContent = \`- \${projName}\`;
    const scopeEl = document.getElementById('rtTreeScopeLabel');
    if (scopeEl) scopeEl.textContent = projName;
    const sbProjId = document.getElementById('rtSbProjId');
    if (sbProjId) sbProjId.textContent = data.project.id;
    document.title = \`\${projName} — MERGE SCADA Standalone Runtime\`;

    if (data.summary) {
      applyLiveConnectionState(data.summary);
    }

    // Install live Fixed-Offline License & IEC 62443 Safety-First Grace Monitor
    if (healthData.license?.enforced) {
      try {
        const licUiMod = await import('/modules/runtime-license/ui/activationGate.js');
        if (typeof licUiMod?.installRuntimeLicenseMonitor === 'function') {
          app.licenseMonitor = licUiMod.installRuntimeLicenseMonitor({
            pillEl: document.getElementById('rtLicensePill'),
            pollIntervalMs: 15000,
          });
        }
      } catch {
        // Non-fatal: continue standalone boot even if monitor fails to load
      }
    }

    // Install native multi-node HMI failover & WinCC status bar BEFORE activating initial view
    const hasRedundancyMod = app.enabledModules.some((m) => (typeof m === 'string' ? m === 'redundancy' : m?.id === 'redundancy'));
    if (hasRedundancyMod) {
      try {
        const mod = await import('/modules/redundancy/clientFailover.js');
        if (typeof mod?.installRedundancyClientFailover === 'function') {
          app.redundancyFailover = mod.installRedundancyClientFailover({
            pillEl: document.getElementById('rtRedundancyPill'),
            statusEl: document.getElementById('rtRedundancyStatusSeg'),
            onOpenDiagnostics: () => {
              if (canUserSeeNav('redundancy')) {
                void activateView('redundancy');
              }
            },
            showToast,
          });
        }
      } catch {
        // Non-fatal: continue standalone boot even if failover client fails to load
      }
    }

    renderNavigation();
    // If configured startup view targets a specific Design Studio zone, preload zones first so
    // the pure startup-view resolver can verify the zone exists and render accurate breadcrumbs.
    const configuredStartupTarget = typeof app.startupView?.targetViewId === 'string'
      ? app.startupView.targetViewId.trim()
      : '';
    if (configuredStartupTarget.startsWith('design-studio:zone:')) {
      await preloadDesignZones();
    } else {
      // Non-blocking preload for all other startup views (keeps boot latency unchanged).
      void preloadDesignZones();
    }

    // Resolve initial view strictly via the isolated pure domain contract (/startup-view/domain/startupViewContract.js)
    // with automatic RBAC + enabled-module validation and deterministic fallback to legacy order.
    let defaultView = null;
    try {
      const svMod = await import('/startup-view/domain/startupViewContract.js');
      if (typeof svMod?.resolveRuntimeStartupView === 'function') {
        const resolved = svMod.resolveRuntimeStartupView({
          startupView: app.startupView,
          enabledModules: app.enabledModules,
          designZones: app.designZones,
          canUserSeeNav,
          isAdmin: Boolean(app.rbacUser?.is_admin),
        });
        defaultView = resolved.viewId;
      }
    } catch {
      defaultView = null;
    }

    // Fail-safe fallback if startup-view asset is unavailable in an older/minimal runtime bundle.
    if (!defaultView) {
      const visibleMods = app.enabledModules.filter((m) => canUserSeeNav(m.id));
      defaultView = visibleMods.length
        ? visibleMods[0].id
        : (canUserSeeNav('comm')
          ? 'comm'
          : (canUserSeeNav('device-config')
            ? 'device-config'
            : (app.rbacUser?.is_admin ? 'admin-dashboard' : null)));
    }
    if (defaultView) {
      await activateView(defaultView);
    } else {
      const modHost = document.getElementById('view-mod-host');
      if (modHost) {
        modHost.classList.add('active');
        modHost.innerHTML = '<div class="tia-empty-state" style="margin:24px;padding:18px;">No runtime views are assigned to your account. Contact an administrator.</div>';
      }
    }

    fetch('/api/modules/runtime-db/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((dbInfo) => {
        if (dbInfo?.engine === 'postgres' && dbInfo?.connected) {
          app.storageLabel = 'PostgreSQL 16';
          const dbChip = document.getElementById('rtDbChip');
          if (dbChip) {
            dbChip.textContent = \`POSTGRES 16 (\${dbInfo.tableCount || 0}T)\`;
            dbChip.className = 'tia-badge ok';
            dbChip.title = 'Enterprise PostgreSQL 16 + TimescaleDB Connected';
          }
          const sbStorageVal = document.getElementById('sbStorageVal');
          if (sbStorageVal) {
            sbStorageVal.textContent = 'PostgreSQL 16';
          }
          const statusText = document.getElementById('rtStatusText');
          if (statusText) {
            const online = document.getElementById('appShell')?.classList.contains('is-online');
            statusText.textContent = online ? 'WinCC RT Online · PostgreSQL 16' : 'WinCC RT Ready · PostgreSQL 16';
          }
        }
      })
      .catch(() => {});

    void pollRuntimeSummary();
    app.summaryTimer = setInterval(() => { void pollRuntimeSummary(); }, 3000);

    // Install Global ISA-18.2 Center-Screen Blinking Alarm Annunciator (active across all views)
    const hasAlarmsMod = app.enabledModules.some((m) => (typeof m === 'string' ? m === 'alarms' : m?.id === 'alarms'));
    if (hasAlarmsMod && canUserSeeNav('alarms')) {
      try {
        const annMod = await import('/modules/alarms/annunciator.js');
        if (typeof annMod?.installGlobalAlarmAnnunciator === 'function') {
          app.alarmAnnunciator = annMod.installGlobalAlarmAnnunciator({
            projectId: app.project.id,
            apiBase: '/api/modules/alarms',
            getActor: () => app.rbacUser?.username || 'operator',
            canAccessAlarms: () => canUserSeeNav('alarms'),
            onOpenAlarmsView: () => {
              if (canUserSeeNav('alarms')) {
                void activateView('alarms');
              }
            },
            onAlarmMutated: () => {
              void pollRuntimeSummary();
            },
            onCountsUpdated: ({ unackCount }) => {
              if (Number.isFinite(Number(unackCount))) {
                updateAlarmIndicators(app.activeAlarmCount, Number(unackCount));
              }
            },
            onHornStateChange: (hornSnap) => {
              updateHornIndicator(hornSnap);
            },
            showToast,
            pollIntervalMs: 2000,
          });
        }
      } catch {
        // Non-fatal: continue standalone runtime even if annunciator fails to load
      }
    }
  } catch (err) {
    showToast(\`Runtime startup error: \${err?.message || err}\`, 6000);
    const modHost = document.getElementById('view-mod-host');
    if (modHost) {
      modHost.classList.add('active');
      modHost.innerHTML = \`<div class="tia-alert-banner crit"><span>Failed to bootstrap standalone SCADA runtime: \${escHtml(err?.message || err)}</span></div>\`;
    }
  }
}

void init();
`;
}
