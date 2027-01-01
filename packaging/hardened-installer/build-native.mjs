// Build & Stage Helper for Native Rust License Enforcer Binaries (Phase 2).
// Copies release artifacts from `native/ngx-license-enforcer/target/release/` into
// `native/ngx-license-enforcer/dist/` with canonical names.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RUST_ROOT = path.join(REPO_ROOT, 'native', 'ngx-license-enforcer');
const RELEASE_DIR = path.join(RUST_ROOT, 'target', 'release');
const DIST_DIR = path.join(RUST_ROOT, 'dist');

export function stageNativeDistArtifacts() {
  mkdirSync(DIST_DIR, { recursive: true });
  const pairs = [
    ['ngx_license_enforcer_napi.dll', 'ngx-license-enforcer.win32-x64-msvc.node'],
    ['ngx-license-enforcer.exe', 'ngx-license-enforcer.exe'],
    ['ngx-installer-stub.exe', 'ngx-installer-stub.exe'],
  ];
  const staged = {};
  for (const [srcName, dstName] of pairs) {
    const src = path.join(RELEASE_DIR, srcName);
    const dst = path.join(DIST_DIR, dstName);
    if (!existsSync(src)) {
      throw new Error(`Missing release artifact: ${src}`);
    }
    copyFileSync(src, dst);
    staged[dstName] = dst;
  }
  return staged;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const skipCargo = process.argv.includes('--stage-only');
  if (!skipCargo) {
    const buildEnv = { ...process.env };
    if (!buildEnv.NGX_VENDOR_PUBLIC_KEYS_JSON && !buildEnv.NGX_ALLOW_UNPINNED_DEV_BUILD) {
      buildEnv.NGX_ALLOW_UNPINNED_DEV_BUILD = '1';
      console.warn('[WARN] Building native binaries in unpinned DEV/CI mode (set NGX_VENDOR_PUBLIC_KEYS_JSON for pinned production builds).');
    }
    execFileSync('cargo', ['build', '--release', '--offline'], {
      cwd: RUST_ROOT,
      env: buildEnv,
      stdio: 'inherit',
    });
  }
  const staged = stageNativeDistArtifacts();
  console.log('[OK] Staged native Phase 2 artifacts:', staged);
}
