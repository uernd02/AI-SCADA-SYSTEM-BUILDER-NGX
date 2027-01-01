// WinCC-style Target HMI Screen Ratio Picker modal.
// Thin presentation component: delegates validation to ../domain/validators.js
// and escapes every dynamic string via escHtml() before insertion.

import {
  DEFAULT_DISPLAY_PROFILE,
  FIT_MODES,
  INPUT_PROFILES,
  SCREEN_PRESETS,
  computeAspectRatioLabel,
  resolvePreset,
} from '../domain/screenPresets.js';
import {
  MAX_HEIGHT,
  MAX_WIDTH,
  MIN_HEIGHT,
  MIN_WIDTH,
  validateDisplayProfileInput,
} from '../domain/validators.js';

/**
 * Escape HTML metacharacters on any dynamic string rendered into modal markup.
 */
export function escHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function computePreviewSize(width, height, maxW = 210, maxH = 116) {
  const w = Number(width) > 0 ? Number(width) : DEFAULT_DISPLAY_PROFILE.width;
  const h = Number(height) > 0 ? Number(height) : DEFAULT_DISPLAY_PROFILE.height;
  const scale = Math.min(maxW / w, maxH / h);
  return {
    pxW: Math.max(48, Math.round(w * scale)),
    pxH: Math.max(36, Math.round(h * scale)),
  };
}

/**
 * Open the Target HMI Screen Ratio Picker modal.
 * Callers receive validated profile data via onSave(profile), or notification via onSkip().
 */
export function openDisplayRatioModal({
  initialProfile = DEFAULT_DISPLAY_PROFILE,
  title = 'Target HMI Display Profile',
  subtitle = 'Choose the target operator screen resolution so layouts, fonts, and controls scale cleanly.',
  saveLabel = 'Save Profile',
  skipLabel = 'Skip',
  mountEl,
  onSave,
  onSkip,
} = {}) {
  if (typeof document === 'undefined') {
    throw new Error('openDisplayRatioModal requires a browser DOM environment.');
  }

  const host = mountEl || document.body;
  const seed = { ...DEFAULT_DISPLAY_PROFILE, ...(initialProfile || {}) };

  const state = {
    presetId: resolvePreset(seed.presetId) ? seed.presetId : DEFAULT_DISPLAY_PROFILE.presetId,
    width: Number(seed.width) || DEFAULT_DISPLAY_PROFILE.width,
    height: Number(seed.height) || DEFAULT_DISPLAY_PROFILE.height,
    inputProfile: seed.inputProfile === 'touch' ? 'touch' : 'desktop',
    fitMode: seed.fitMode === 'reflow' ? 'reflow' : 'contain',
    showSafeFrame: seed.showSafeFrame !== false,
    minReadableFontPx: Number(seed.minReadableFontPx) || DEFAULT_DISPLAY_PROFILE.minReadableFontPx,
    autoCollapseSidebarBelowPx:
      Number(seed.autoCollapseSidebarBelowPx) || DEFAULT_DISPLAY_PROFILE.autoCollapseSidebarBelowPx,
  };

  const backdrop = document.createElement('div');
  backdrop.className = 'dp-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'dp-modal-title');

  const presetCardsHtml = SCREEN_PRESETS.map((preset) => {
    const isCustom = preset.id === 'custom';
    const resLabel = isCustom ? 'W × H' : `${preset.width}×${preset.height}`;
    const ratioLabel = isCustom ? 'Custom' : preset.aspectRatio;
    const recBadge = preset.recommended ? '<span class="dp-preset-rec">Recommended</span>' : '';
    const selectedClass = state.presetId === preset.id ? ' is-selected' : '';
    return `
      <button type="button" class="dp-preset-card${selectedClass}" data-preset-id="${escHtml(preset.id)}">
        <span class="dp-preset-top">
          <span class="dp-preset-res">${escHtml(resLabel)}</span>
          <span class="dp-preset-ratio">${escHtml(ratioLabel)}</span>
        </span>
        <span class="dp-preset-name">${escHtml(preset.label)}</span>
        ${recBadge}
      </button>
    `;
  }).join('');

  const inputButtonsHtml = INPUT_PROFILES.map((item) => {
    const selectedClass = state.inputProfile === item.id ? ' is-selected' : '';
    const shortName = item.id === 'touch' ? 'Touch HMI' : 'Desktop';
    return `
      <button type="button" class="dp-seg-btn${selectedClass}" data-input-profile="${escHtml(item.id)}" title="${escHtml(item.description)}">
        ${escHtml(shortName)}
      </button>
    `;
  }).join('');

  const fitButtonsHtml = FIT_MODES.map((item) => {
    const selectedClass = state.fitMode === item.id ? ' is-selected' : '';
    const shortName = item.id === 'reflow' ? 'Reflow' : 'Contain';
    return `
      <button type="button" class="dp-seg-btn${selectedClass}" data-fit-mode="${escHtml(item.id)}" title="${escHtml(item.description)}">
        ${escHtml(shortName)}
      </button>
    `;
  }).join('');

  backdrop.innerHTML = `
    <div class="dp-modal">
      <div class="dp-modal-header">
        <div>
          <h2 id="dp-modal-title" class="dp-modal-title">${escHtml(title)}</h2>
          <p class="dp-modal-subtitle">${escHtml(subtitle)}</p>
        </div>
        <button type="button" class="dp-btn-close" data-action="skip" aria-label="Close">&times;</button>
      </div>
      <div class="dp-modal-body">
        <div>
          <span class="dp-section-label">Target Screen Preset</span>
          <div class="dp-preset-grid" data-role="preset-grid">
            ${presetCardsHtml}
          </div>
          <div class="dp-custom-dims" data-role="custom-dims"${state.presetId === 'custom' ? '' : ' hidden'}>
            <div class="dp-field">
              <label for="dp-custom-w">Width (px)</label>
              <input id="dp-custom-w" class="dp-input" type="number" min="${escHtml(MIN_WIDTH)}" max="${escHtml(MAX_WIDTH)}" value="${escHtml(state.width)}" />
            </div>
            <div class="dp-field">
              <label for="dp-custom-h">Height (px)</label>
              <input id="dp-custom-h" class="dp-input" type="number" min="${escHtml(MIN_HEIGHT)}" max="${escHtml(MAX_HEIGHT)}" value="${escHtml(state.height)}" />
            </div>
          </div>
        </div>
        <div class="dp-side-panel">
          <div>
            <span class="dp-section-label">Live Aspect Preview</span>
            <div class="dp-preview-stage">
              <div class="dp-preview-rect" data-role="preview-rect">
                <span data-role="preview-res"></span>
                <small data-role="preview-meta"></small>
              </div>
            </div>
          </div>
          <div>
            <span class="dp-section-label">Input Profile</span>
            <div class="dp-segmented">${inputButtonsHtml}</div>
          </div>
          <div>
            <span class="dp-section-label">Fit Mode</span>
            <div class="dp-segmented">${fitButtonsHtml}</div>
          </div>
          <label class="dp-toggle">
            <input type="checkbox" data-role="safe-frame"${state.showSafeFrame ? ' checked' : ''} />
            <span>Show authoring safe frame overlay</span>
          </label>
          <div class="dp-error" data-role="error" hidden></div>
        </div>
      </div>
      <div class="dp-modal-footer">
        <button type="button" class="dp-btn" data-action="skip">${escHtml(skipLabel)}</button>
        <button type="button" class="dp-btn dp-btn-primary" data-action="save">${escHtml(saveLabel)}</button>
      </div>
    </div>
  `;

  const customDimsEl = backdrop.querySelector('[data-role="custom-dims"]');
  const customWEl = backdrop.querySelector('#dp-custom-w');
  const customHEl = backdrop.querySelector('#dp-custom-h');
  const previewRectEl = backdrop.querySelector('[data-role="preview-rect"]');
  const previewResEl = backdrop.querySelector('[data-role="preview-res"]');
  const previewMetaEl = backdrop.querySelector('[data-role="preview-meta"]');
  const safeFrameEl = backdrop.querySelector('[data-role="safe-frame"]');
  const errorEl = backdrop.querySelector('[data-role="error"]');

  function clearError() {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }

  function showError(message) {
    errorEl.textContent = String(message || 'Invalid display profile.');
    errorEl.hidden = false;
  }

  function syncUi() {
    for (const card of backdrop.querySelectorAll('[data-preset-id]')) {
      card.classList.toggle('is-selected', card.dataset.presetId === state.presetId);
    }
    for (const btn of backdrop.querySelectorAll('[data-input-profile]')) {
      btn.classList.toggle('is-selected', btn.dataset.inputProfile === state.inputProfile);
    }
    for (const btn of backdrop.querySelectorAll('[data-fit-mode]')) {
      btn.classList.toggle('is-selected', btn.dataset.fitMode === state.fitMode);
    }

    customDimsEl.hidden = state.presetId !== 'custom';
    const { pxW, pxH } = computePreviewSize(state.width, state.height);
    const ratio = computeAspectRatioLabel(state.width, state.height);
    previewRectEl.style.width = `${pxW}px`;
    previewRectEl.style.height = `${pxH}px`;
    previewResEl.textContent = `${state.width} × ${state.height}`;
    const inputTag = state.inputProfile === 'touch' ? 'TOUCH ≥40px' : 'DESKTOP';
    previewMetaEl.textContent = `${ratio} · ${state.fitMode.toUpperCase()} · ${inputTag}`;
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
  }

  function handleSkip() {
    close();
    if (typeof onSkip === 'function') {
      onSkip();
    }
  }

  function handleSave() {
    clearError();
    const candidate = {
      presetId: state.presetId,
      width: Number(state.width),
      height: Number(state.height),
      inputProfile: state.inputProfile,
      fitMode: state.fitMode,
      showSafeFrame: Boolean(state.showSafeFrame),
      minReadableFontPx: state.minReadableFontPx,
      autoCollapseSidebarBelowPx: state.autoCollapseSidebarBelowPx,
    };
    const result = validateDisplayProfileInput(candidate);
    if (!result.ok) {
      showError(result.errors.join(' '));
      return;
    }
    if (typeof onSave === 'function') {
      onSave(result.profile);
    }
    close();
  }

  function onKeyDown(evt) {
    if (evt.key === 'Escape') {
      handleSkip();
    }
  }

  backdrop.addEventListener('click', (evt) => {
    if (evt.target === backdrop) {
      handleSkip();
      return;
    }
    const presetBtn = evt.target.closest?.('[data-preset-id]');
    if (presetBtn) {
      const preset = resolvePreset(presetBtn.dataset.presetId);
      if (preset) {
        state.presetId = preset.id;
        if (preset.id !== 'custom') {
          state.width = preset.width;
          state.height = preset.height;
          customWEl.value = String(preset.width);
          customHEl.value = String(preset.height);
        }
        clearError();
        syncUi();
      }
      return;
    }
    const inputBtn = evt.target.closest?.('[data-input-profile]');
    if (inputBtn) {
      state.inputProfile = inputBtn.dataset.inputProfile === 'touch' ? 'touch' : 'desktop';
      syncUi();
      return;
    }
    const fitBtn = evt.target.closest?.('[data-fit-mode]');
    if (fitBtn) {
      state.fitMode = fitBtn.dataset.fitMode === 'reflow' ? 'reflow' : 'contain';
      syncUi();
      return;
    }
    const actionBtn = evt.target.closest?.('[data-action]');
    if (actionBtn) {
      if (actionBtn.dataset.action === 'save') {
        handleSave();
      } else if (actionBtn.dataset.action === 'skip') {
        handleSkip();
      }
    }
  });

  customWEl.addEventListener('input', () => {
    state.width = Number(customWEl.value) || 0;
    clearError();
    syncUi();
  });

  customHEl.addEventListener('input', () => {
    state.height = Number(customHEl.value) || 0;
    clearError();
    syncUi();
  });

  safeFrameEl.addEventListener('change', () => {
    state.showSafeFrame = Boolean(safeFrameEl.checked);
  });

  document.addEventListener('keydown', onKeyDown);
  host.appendChild(backdrop);
  syncUi();

  return {
    el: backdrop,
    close,
  };
}
