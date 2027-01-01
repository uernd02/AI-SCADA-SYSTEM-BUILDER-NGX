// MERGE AI SCADA SYSTEM BUILDER — Install Protocol Driver (.ngxdriver) Modal
// WinCC TIA Portal design system, vanilla ES module, zero XSS.
// Strictly displays verified driver package metadata ONLY (no connected-projects list).

import { escHtml } from '../../../js/utils.js';
import { showToast } from '../../../js/store.js';
import { winccIcon } from '../../../js/wincc-icons.js';

const MODAL_ID = 'tiaInstallProtocolModalBackdrop';
let activeInstallModalCleanup = null;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000; // 32 KB chunks — safe for multi-MB archives without stack overflow
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode.apply(null, slice));
  }
  return btoa(parts.join(''));
}

function formatFileSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function renderInstallStatusBadge(status) {
  if (status === 'upgrade') {
    return '<span class="tia-badge info">Version Upgrade</span>';
  }
  if (status === 'already_installed') {
    return '<span class="tia-badge warn">Already Installed</span>';
  }
  return '<span class="tia-badge ok">New Protocol</span>';
}

/**
 * Open the WinCC TIA Portal "Install Protocol Driver (.ngxdriver)" modal.
 * @param {{ onInstalled?: (result: any) => void | Promise<void> }} [opts]
 */
export function openInstallProtocolModal({ onInstalled } = {}) {
  if (typeof activeInstallModalCleanup === 'function') {
    activeInstallModalCleanup();
  }
  const existing = document.getElementById(MODAL_ID);
  if (existing) existing.remove();

  const state = {
    fileName: '',
    fileSize: 0,
    archiveBase64: '',
    preview: null,
    verifying: false,
    installing: false,
    verifySeq: 0,
  };

  const backdrop = document.createElement('div');
  backdrop.id = MODAL_ID;
  backdrop.className = 'tia-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'instProtoModalTitle');

  backdrop.innerHTML = `
    <div class="tia-modal tia-modal-sm">
      <div class="tia-modal-head">
        <span class="tia-modal-title" id="instProtoModalTitle">
          ${winccIcon('protocol', 14)}
          <span>Install Protocol Driver (.ngxdriver)</span>
        </span>
        <button type="button" class="tia-modal-close" id="instProtoCloseBtn" title="Close (Esc)" aria-label="Close">
          ${winccIcon('close', 12)}
        </button>
      </div>

      <div class="tia-modal-body">
        <div id="instProtoErrorSlot"></div>

        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('folder-open', 13)}
              <span>Select Signed Driver Package</span>
            </span>
            <span class="tia-badge ok">ED25519</span>
          </div>

          <div class="tia-dropzone" id="instProtoDropzone">
            <input type="file" id="instProtoFileInput" accept=".ngxdriver" style="display:none;" />
            <div class="tia-dropzone-actions">
              <button type="button" class="tia-btn" id="instProtoChooseBtn">
                ${winccIcon('folder-open', 12)}
                <span>Choose .ngxdriver Installer File</span>
              </button>
            </div>
            <div class="tia-dropzone-sub" id="instProtoDropLabel">
              Drop a signed <code>.ngxdriver</code> package here to verify signature and install immediately
            </div>
          </div>
        </section>

        <div id="instProtoPreviewSlot"></div>
      </div>

      <div class="tia-modal-foot">
        <button type="button" class="tia-btn" id="instProtoCancelBtn">Cancel</button>
        <button type="button" class="tia-btn primary" id="instProtoSubmitBtn" disabled>
          ${winccIcon('check', 12)}
          <span>Install Protocol</span>
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const errorSlot = backdrop.querySelector('#instProtoErrorSlot');
  const dropzone = backdrop.querySelector('#instProtoDropzone');
  const fileInput = backdrop.querySelector('#instProtoFileInput');
  const chooseBtn = backdrop.querySelector('#instProtoChooseBtn');
  const dropLabel = backdrop.querySelector('#instProtoDropLabel');
  const previewSlot = backdrop.querySelector('#instProtoPreviewSlot');
  const closeBtn = backdrop.querySelector('#instProtoCloseBtn');
  const cancelBtn = backdrop.querySelector('#instProtoCancelBtn');
  const submitBtn = backdrop.querySelector('#instProtoSubmitBtn');

  function setError(message) {
    if (!message) {
      errorSlot.innerHTML = '';
      return;
    }
    errorSlot.innerHTML = `
      <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('error', 14)}
          <span>${escHtml(message)}</span>
        </span>
      </div>`;
  }

  function updateControls() {
    const canInstall =
      !state.verifying &&
      !state.installing &&
      Boolean(state.archiveBase64) &&
      state.preview?.signatureStatus === 'verified';

    submitBtn.disabled = !canInstall;
    cancelBtn.disabled = state.installing;
    closeBtn.disabled = state.installing;
    chooseBtn.disabled = state.installing;

    submitBtn.innerHTML = state.installing
      ? `${winccIcon('refresh', 12)}<span>Installing…</span>`
      : `${winccIcon('check', 12)}<span>Install Protocol</span>`;
  }

  function renderPreview() {
    if (!state.fileName) {
      dropLabel.innerHTML = 'Drop a signed <code>.ngxdriver</code> package here to verify signature and install immediately';
      previewSlot.innerHTML = '';
      updateControls();
      return;
    }

    dropLabel.innerHTML = `Selected: <strong class="mono">${escHtml(state.fileName)}</strong> (${escHtml(formatFileSize(state.fileSize))})`;

    if (state.verifying) {
      previewSlot.innerHTML = `
        <div class="tia-alert-banner info" style="margin-bottom:0;">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('refresh', 13)}
            <span>Verifying Ed25519 signature and package manifest…</span>
          </span>
        </div>`;
      updateControls();
      return;
    }

    const p = state.preview;
    if (!p) {
      previewSlot.innerHTML = '';
      updateControls();
      return;
    }

    const isVerified = p.signatureStatus === 'verified';
    const sha = String(p.sha256 || '');
    const shaShort = sha ? `${sha.slice(0, 24)}…` : '—';
    const transportLabel = String(p.transport || '—').toUpperCase();
    const accessLabel = p.canWrite ? 'READ / WRITE' : 'READ ONLY';
    const accessCls = p.canWrite ? 'rw' : 'ok';

    previewSlot.innerHTML = `
      <section class="tia-fieldset" style="margin-bottom:0;">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${winccIcon('feature-rbac', 13)}
            <span>Package Verification Result</span>
          </span>
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${isVerified
              ? '<span class="tia-badge ok">ED25519 VERIFIED</span>'
              : `<span class="tia-badge crit">${escHtml(String(p.signatureStatus || 'UNVERIFIED').toUpperCase())}</span>`}
            ${renderInstallStatusBadge(p.installStatus)}
          </span>
        </div>

        <dl class="tia-prop-grid">
          <dt>Protocol Name</dt>
          <dd><strong>${escHtml(p.displayName || p.protocolId || '—')}</strong> <span class="mono" style="color:var(--text-muted, #596678);">v${escHtml(String(p.version || '—'))}</span></dd>

          <dt>Driver ID / Family</dt>
          <dd class="mono"><strong>${escHtml(p.protocolId || '—')}</strong> · ${escHtml(p.family || '—')}</dd>

          <dt>Transport / Access</dt>
          <dd>
            <span class="tia-badge info">${escHtml(transportLabel)}</span>
            <span class="tia-badge ${accessCls}" style="margin-left:4px;">${accessLabel}</span>
          </dd>

          <dt>Publisher</dt>
          <dd class="mono">${escHtml(p.publisher || '—')}</dd>

          <dt>Signature</dt>
          <dd>
            ${isVerified
              ? '<span class="tia-badge ok">ED25519 VERIFIED</span>'
              : `<span class="tia-badge crit">${escHtml(String(p.signatureStatus || 'INVALID'))}</span>`}
          </dd>

          <dt>Install Status</dt>
          <dd>${renderInstallStatusBadge(p.installStatus)}</dd>

          <dt>Archive SHA-256</dt>
          <dd class="mono" title="${escHtml(sha)}">${escHtml(shaShort)}</dd>
        </dl>
      </section>
    `;

    updateControls();
  }

  async function handleFileSelected(file) {
    if (!file || state.installing) return;
    setError('');

    const name = String(file.name || '').trim();
    if (!name.toLowerCase().endsWith('.ngxdriver')) {
      state.fileName = '';
      state.fileSize = 0;
      state.archiveBase64 = '';
      state.preview = null;
      setError('Please select a valid .ngxdriver protocol installer file.');
      renderPreview();
      return;
    }

    const seq = ++state.verifySeq;
    state.fileName = name;
    state.fileSize = Number(file.size || 0);
    state.archiveBase64 = '';
    state.preview = null;
    state.verifying = true;
    renderPreview();

    try {
      const buffer = await file.arrayBuffer();
      if (seq !== state.verifySeq || !backdrop.isConnected) return;

      const archiveBase64 = arrayBufferToBase64(buffer);
      state.archiveBase64 = archiveBase64;

      const res = await fetch('/api/v1/protocols/preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: name,
          archiveBase64,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== state.verifySeq || !backdrop.isConnected) return;

      if (!res.ok || !data.ok || !data.preview) {
        throw new Error(data.error || `Package verification failed (HTTP ${res.status}).`);
      }

      state.preview = data.preview;
      setError('');
    } catch (err) {
      if (seq !== state.verifySeq || !backdrop.isConnected) return;
      state.preview = null;
      setError(err?.message || 'Unable to verify .ngxdriver package.');
    } finally {
      if (seq === state.verifySeq && backdrop.isConnected) {
        state.verifying = false;
        renderPreview();
      }
    }
  }

  async function handleInstall() {
    if (state.installing || state.verifying || !state.archiveBase64 || state.preview?.signatureStatus !== 'verified') {
      return;
    }
    setError('');
    state.installing = true;
    updateControls();

    try {
      const res = await fetch('/api/v1/protocols/install', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: state.fileName,
          archiveBase64: state.archiveBase64,
          expectedSha256: state.preview.sha256,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Protocol installation failed (HTTP ${res.status}).`);
      }

      const label = data?.protocol?.displayName || state.preview.displayName || state.preview.protocolId || 'Protocol driver';
      const ver = data?.protocol?.version || state.preview.version || '';
      const toastMsg = ver
        ? `Installed protocol driver ${label} v${ver}.`
        : `Installed protocol driver ${label}.`;

      state.installing = false;
      closeModal();
      showToast(toastMsg);
      if (typeof onInstalled === 'function') {
        await onInstalled(data);
      }
    } catch (err) {
      state.installing = false;
      if (backdrop.isConnected) {
        setError(err?.message || 'Unexpected error while installing protocol package.');
        updateControls();
      }
    }
  }

  function cleanupModal() {
    document.removeEventListener('keydown', onKeyDown);
    if (activeInstallModalCleanup === cleanupModal) {
      activeInstallModalCleanup = null;
    }
    backdrop.remove();
  }

  function closeModal() {
    if (state.installing) return;
    cleanupModal();
  }

  activeInstallModalCleanup = cleanupModal;

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
    }
  }

  document.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  submitBtn.addEventListener('click', handleInstall);

  chooseBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) handleFileSelected(file);
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', (e) => {
    if (!dropzone.contains(e.relatedTarget)) {
      dropzone.classList.remove('is-dragover');
    }
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFileSelected(file);
  });

  updateControls();
}
