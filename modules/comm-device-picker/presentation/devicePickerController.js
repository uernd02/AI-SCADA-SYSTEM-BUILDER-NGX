// MERGE AI SCADA SYSTEM BUILDER — Communication Device Picker DOM Controller
// Manages popover lifecycle, cascading group hover/click, live search, keyboard navigation,
// viewport edge clamping, and leak-free teardown. Contains zero domain grouping/filtering logic.

function focusSafely(el) {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

function scrollIntoViewSafely(el) {
  if (!el || typeof el.scrollIntoView !== 'function') return;
  try {
    el.scrollIntoView({ block: 'nearest' });
  } catch {
    el.scrollIntoView();
  }
}

/**
 * Create and bind the interactive Communication Device Picker DOM controller.
 * @param {object} options
 * @returns {{ destroy: () => void, close: () => void, isOpen: () => boolean }}
 */
export function createDevicePickerController({
  rootEl = null,
  model = null,
  filterPickerGroups = null,
  resolveActiveGroupKey = null,
  renderPopoverShellHtml = null,
  renderPopoverColumnsHtml = null,
  renderPopoverDevicesPaneHtml = null,
  iconHtml = null,
  escHtml = null,
  onSelectDevice = null,
} = {}) {
  const barEl = rootEl && typeof rootEl.matches === 'function' && rootEl.matches('[data-comm-picker-root], .comm-picker-bar')
    ? rootEl
    : (rootEl && typeof rootEl.querySelector === 'function'
      ? rootEl.querySelector('[data-comm-picker-root], .comm-picker-bar')
      : null);

  const popoverHost = barEl && typeof barEl.querySelector === 'function'
    ? barEl.querySelector('[data-picker-popover-host]')
    : null;

  if (
    !barEl ||
    !popoverHost ||
    typeof filterPickerGroups !== 'function' ||
    typeof resolveActiveGroupKey !== 'function' ||
    typeof renderPopoverShellHtml !== 'function' ||
    typeof renderPopoverColumnsHtml !== 'function' ||
    typeof renderPopoverDevicesPaneHtml !== 'function'
  ) {
    return {
      destroy() {},
      close() {},
      isOpen() { return false; },
    };
  }

  const doc = barEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);

  const abortController = typeof AbortController === 'function' ? new AbortController() : null;
  const cleanups = [];

  function listen(target, type, handler, options = false) {
    if (!target || typeof target.addEventListener !== 'function') return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    if (abortController) {
      target.addEventListener(type, handler, { capture, signal: abortController.signal });
    } else {
      target.addEventListener(type, handler, capture);
      cleanups.push(() => target.removeEventListener(type, handler, capture));
    }
  }

  const state = {
    openMode: null,
    query: '',
    preferredGroupKey: null,
    activeGroupKey: null,
    lastFilterResult: null,
    destroyed: false,
  };

  let lastHandledBarEvent = null;

  function getModeGroups(mode) {
    if (mode === 'protocol') {
      return Array.isArray(model?.protocolMode?.groups) ? model.protocolMode.groups : [];
    }
    return Array.isArray(model?.deviceMode?.groups) ? model.deviceMode.groups : [];
  }

  function getSelectedDeviceId() {
    return model?.selectedDeviceId ?? null;
  }

  function getTriggerEl(mode) {
    const triggers = barEl.querySelectorAll('[data-picker-trigger]');
    for (const btn of triggers) {
      if (btn.getAttribute('data-picker-trigger') === mode) return btn;
    }
    return null;
  }

  function syncTriggerStates() {
    const triggers = barEl.querySelectorAll('[data-picker-trigger]');
    for (const btn of triggers) {
      const mode = btn.getAttribute('data-picker-trigger');
      const expanded = state.openMode !== null && mode === state.openMode;
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      if (expanded) {
        btn.setAttribute('aria-controls', 'commPickerPopover');
      } else {
        btn.removeAttribute('aria-controls');
      }
      btn.classList.toggle('is-open', expanded);
    }
  }

  function findGroupButtonByKey(key) {
    if (key === null || key === undefined) return null;
    const targetKey = String(key);
    const buttons = popoverHost.querySelectorAll('[data-picker-group-key]');
    for (const btn of buttons) {
      if (btn.getAttribute('data-picker-group-key') === targetKey) return btn;
    }
    return null;
  }

  function findClippingAncestor(el) {
    if (!el) return null;
    if (typeof el.closest === 'function') {
      const tiaScroll = el.closest('.tia-editor-scroll');
      if (tiaScroll) return tiaScroll;
    }
    const getStyle = typeof win?.getComputedStyle === 'function'
      ? win.getComputedStyle.bind(win)
      : null;
    let curr = el.parentElement || null;
    while (curr && curr !== doc?.body && curr !== doc?.documentElement) {
      if (getStyle) {
        const style = getStyle(curr);
        const overflowX = style?.overflowX || style?.overflow || 'visible';
        if (overflowX && overflowX !== 'visible') {
          return curr;
        }
      }
      curr = curr.parentElement || null;
    }
    return null;
  }

  function positionPopover() {
    if (!state.openMode) return;
    const popoverEl = popoverHost.querySelector('[data-picker-popover]');
    const triggerEl = getTriggerEl(state.openMode);
    if (!popoverEl || !triggerEl) return;
    if (typeof barEl.getBoundingClientRect !== 'function' || typeof popoverEl.getBoundingClientRect !== 'function') {
      return;
    }

    const barRect = barEl.getBoundingClientRect();
    const triggerRect = triggerEl.getBoundingClientRect();
    const viewportWidth = Number(win?.innerWidth || doc?.documentElement?.clientWidth || 0);
    const edgePadding = 12;

    let boundLeft = edgePadding;
    let boundRight = viewportWidth > 0 ? viewportWidth - edgePadding : 0;

    const clipAncestor = findClippingAncestor(barEl);
    if (clipAncestor && typeof clipAncestor.getBoundingClientRect === 'function') {
      const containerRect = clipAncestor.getBoundingClientRect();
      if (containerRect.width > 0) {
        boundLeft = Math.max(edgePadding, containerRect.left + edgePadding);
        boundRight = viewportWidth > 0
          ? Math.min(viewportWidth - edgePadding, containerRect.right - edgePadding)
          : (containerRect.right - edgePadding);
      }
    }

    // Reset inline sizing/offset to measure natural popover width
    popoverEl.style.left = '0px';
    popoverEl.style.maxWidth = '';
    popoverEl.style.minWidth = '';

    const availableWidth = boundRight - boundLeft;
    let popWidth = popoverEl.getBoundingClientRect().width || 0;

    if (availableWidth > 0) {
      const clampedMax = Math.max(260, Math.floor(availableWidth));
      if (popWidth > clampedMax) {
        popoverEl.style.maxWidth = `${clampedMax}px`;
        popoverEl.style.minWidth = '0px';
        popWidth = popoverEl.getBoundingClientRect().width || clampedMax;
      }
    }

    let targetViewportLeft = triggerRect.left;
    if (boundRight > boundLeft && popWidth > 0) {
      if (targetViewportLeft + popWidth > boundRight) {
        targetViewportLeft = boundRight - popWidth;
      }
      if (targetViewportLeft < boundLeft) {
        targetViewportLeft = boundLeft;
      }
    }

    const left = targetViewportLeft - barRect.left;
    popoverEl.style.left = `${Math.round(left)}px`;
  }

  function syncClearButton() {
    const clearBtn = popoverHost.querySelector('[data-picker-search-clear]');
    if (clearBtn) {
      clearBtn.hidden = !state.query;
    }
  }

  function renderColumns() {
    if (!state.openMode) return;
    const columnsEl = popoverHost.querySelector('[data-picker-columns]');
    if (!columnsEl) return;

    const modeGroups = getModeGroups(state.openMode);
    const filterResult = filterPickerGroups(modeGroups, state.query);
    const activeGroupKey = resolveActiveGroupKey(
      filterResult?.groups || [],
      getSelectedDeviceId(),
      state.preferredGroupKey,
    );

    state.lastFilterResult = filterResult;
    state.activeGroupKey = activeGroupKey;

    columnsEl.innerHTML = renderPopoverColumnsHtml({
      mode: state.openMode,
      filterResult,
      activeGroupKey,
      selectedDeviceId: getSelectedDeviceId(),
      iconHtml,
      escHtml,
    });

    syncClearButton();
  }

  function close({ restoreFocus = false } = {}) {
    if (!state.openMode) return;
    const prevMode = state.openMode;
    state.openMode = null;
    state.query = '';
    state.preferredGroupKey = null;
    state.activeGroupKey = null;
    state.lastFilterResult = null;
    popoverHost.innerHTML = '';
    syncTriggerStates();

    if (restoreFocus && !state.destroyed) {
      focusSafely(getTriggerEl(prevMode));
    }
  }

  function ensureActiveOrCleanup() {
    if (state.destroyed) return false;
    if (!barEl.isConnected) {
      destroy();
      return false;
    }
    if (typeof barEl.getClientRects === 'function' && barEl.getClientRects().length === 0) {
      if (state.openMode !== null) {
        close({ restoreFocus: false });
      }
      return false;
    }
    return true;
  }

  function open(mode) {
    if (state.destroyed) return;
    const normalizedMode = mode === 'protocol' ? 'protocol' : 'device';
    state.openMode = normalizedMode;
    state.query = '';
    state.preferredGroupKey = null;
    state.activeGroupKey = null;
    state.lastFilterResult = null;

    popoverHost.innerHTML = renderPopoverShellHtml({
      mode: normalizedMode,
      query: '',
      iconHtml,
      escHtml,
    });

    renderColumns();
    syncTriggerStates();
    positionPopover();

    const searchInput = popoverHost.querySelector('[data-picker-search]');
    focusSafely(searchInput);
  }

  function selectDevice(deviceId) {
    close({ restoreFocus: false });
    if (typeof onSelectDevice === 'function' && deviceId !== null && deviceId !== undefined) {
      onSelectDevice(String(deviceId));
    }
  }

  function activateGroup(groupKey, { focusGroup = false } = {}) {
    if (!state.openMode || !groupKey) return;
    const targetKey = String(groupKey);
    const groups = Array.isArray(state.lastFilterResult?.groups) ? state.lastFilterResult.groups : [];
    const activeGroup = groups.find((g) => g && String(g.key) === targetKey);
    if (!activeGroup) return;

    const isGroupChange = targetKey !== state.activeGroupKey;
    state.preferredGroupKey = targetKey;
    state.activeGroupKey = targetKey;

    if (!isGroupChange) {
      if (focusGroup) {
        const currentBtn = findGroupButtonByKey(targetKey);
        if (currentBtn) {
          focusSafely(currentBtn);
          scrollIntoViewSafely(currentBtn);
        }
      }
      return;
    }

    const groupButtons = popoverHost.querySelectorAll('[data-picker-group-key]');
    let activeBtn = null;
    for (const btn of groupButtons) {
      const isMatch = btn.getAttribute('data-picker-group-key') === targetKey;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
      if (isMatch) activeBtn = btn;
    }

    const devicesEl = popoverHost.querySelector('[data-picker-devices]');
    if (devicesEl) {
      devicesEl.innerHTML = renderPopoverDevicesPaneHtml({
        mode: state.openMode,
        activeGroup,
        isFiltered: Boolean(state.lastFilterResult?.isFiltered),
        selectedDeviceId: getSelectedDeviceId(),
        iconHtml,
        escHtml,
      });
      devicesEl.scrollTop = 0;
    }

    if (focusGroup && activeBtn) {
      focusSafely(activeBtn);
      scrollIntoViewSafely(activeBtn);
    }
  }

  function focusDeviceByIndex(index) {
    const deviceRows = Array.from(popoverHost.querySelectorAll('[data-picker-device-id]'));
    if (deviceRows.length === 0) return false;
    const normalizedIdx = ((index % deviceRows.length) + deviceRows.length) % deviceRows.length;
    const target = deviceRows[normalizedIdx];
    focusSafely(target);
    scrollIntoViewSafely(target);
    return true;
  }

  function focusPreferredDeviceInActiveGroup() {
    const selectedRow = popoverHost.querySelector('[data-picker-device-id].is-selected');
    if (selectedRow) {
      focusSafely(selectedRow);
      scrollIntoViewSafely(selectedRow);
      return true;
    }
    return focusDeviceByIndex(0);
  }

  // --- EVENT BINDINGS ---

  listen(barEl, 'click', (e) => {
    if (state.destroyed) return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    const triggerBtn = target.closest('[data-picker-trigger]');
    if (triggerBtn && barEl.contains(triggerBtn)) {
      lastHandledBarEvent = e;
      const mode = triggerBtn.getAttribute('data-picker-trigger');
      if (state.openMode === mode) {
        close({ restoreFocus: false });
      } else {
        open(mode);
      }
      return;
    }

    const clearBtn = target.closest('[data-picker-search-clear]');
    if (clearBtn && popoverHost.contains(clearBtn)) {
      lastHandledBarEvent = e;
      state.query = '';
      state.preferredGroupKey = null;
      const searchInput = popoverHost.querySelector('[data-picker-search]');
      if (searchInput) {
        searchInput.value = '';
      }
      renderColumns();
      positionPopover();
      focusSafely(searchInput);
      return;
    }

    const groupBtn = target.closest('[data-picker-group-key]');
    if (groupBtn && popoverHost.contains(groupBtn)) {
      lastHandledBarEvent = e;
      const key = groupBtn.getAttribute('data-picker-group-key');
      activateGroup(key, { focusGroup: true });
      return;
    }

    const deviceBtn = target.closest('[data-picker-device-id]');
    if (deviceBtn && popoverHost.contains(deviceBtn)) {
      lastHandledBarEvent = e;
      const deviceId = deviceBtn.getAttribute('data-picker-device-id');
      selectDevice(deviceId);
    }
  });

  // Capture mouseenter so hovering any left-column group row switches the right cascading sub-dropdown immediately
  listen(popoverHost, 'mouseenter', (e) => {
    if (state.destroyed || !state.openMode) return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    const groupBtn = target.closest('[data-picker-group-key]');
    if (!groupBtn || !popoverHost.contains(groupBtn)) return;
    const key = groupBtn.getAttribute('data-picker-group-key');
    if (key && key !== state.activeGroupKey) {
      activateGroup(key, { focusGroup: false });
    }
  }, true);

  listen(popoverHost, 'input', (e) => {
    if (state.destroyed || !state.openMode) return;
    const target = e.target;
    if (!target || typeof target.matches !== 'function' || !target.matches('[data-picker-search]')) {
      return;
    }
    state.query = String(target.value ?? '');
    renderColumns();
    positionPopover();
  });

  listen(popoverHost, 'keydown', (e) => {
    if (state.destroyed || !state.openMode) return;
    const target = e.target;
    if (!target || typeof target.matches !== 'function') return;

    // 1. Inside search input
    if (target.matches('[data-picker-search]')) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!focusDeviceByIndex(0)) {
          const activeGroupBtn = findGroupButtonByKey(state.activeGroupKey);
          focusSafely(activeGroupBtn);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        focusDeviceByIndex(-1);
      } else if (e.key === 'Enter') {
        const groups = Array.isArray(state.lastFilterResult?.groups) ? state.lastFilterResult.groups : [];
        if (state.lastFilterResult?.totalMatches === 1 && groups[0]?.devices?.[0]) {
          e.preventDefault();
          selectDevice(groups[0].devices[0].id);
        } else {
          const deviceRows = popoverHost.querySelectorAll('[data-picker-device-id]');
          if (deviceRows.length > 0) {
            e.preventDefault();
            focusDeviceByIndex(0);
          }
        }
      }
      return;
    }

    // 2. Inside left group column
    const groupBtn = target.closest('[data-picker-group-key]');
    if (groupBtn && popoverHost.contains(groupBtn)) {
      const groupRows = Array.from(popoverHost.querySelectorAll('[data-picker-group-key]'));
      const currentIdx = groupRows.indexOf(groupBtn);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (groupRows.length === 0) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = ((currentIdx + delta) % groupRows.length + groupRows.length) % groupRows.length;
        const nextKey = groupRows[nextIdx].getAttribute('data-picker-group-key');
        activateGroup(nextKey, { focusGroup: true });
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        focusPreferredDeviceInActiveGroup();
      }
      return;
    }

    // 3. Inside right cascading device column
    const deviceBtn = target.closest('[data-picker-device-id]');
    if (deviceBtn && popoverHost.contains(deviceBtn)) {
      const deviceRows = Array.from(popoverHost.querySelectorAll('[data-picker-device-id]'));
      const currentIdx = deviceRows.indexOf(deviceBtn);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (deviceRows.length === 0) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        focusDeviceByIndex(currentIdx + delta);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const activeGroupBtn = findGroupButtonByKey(state.activeGroupKey);
        focusSafely(activeGroupBtn);
        scrollIntoViewSafely(activeGroupBtn);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const deviceId = deviceBtn.getAttribute('data-picker-device-id');
        selectDevice(deviceId);
      }
    }
  });

  if (doc) {
    listen(doc, 'keydown', (e) => {
      if (!ensureActiveOrCleanup() || !state.openMode) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close({ restoreFocus: true });
      }
    });

    const handleOutsideInteraction = (e) => {
      if (!ensureActiveOrCleanup() || !state.openMode) return;
      if (e === lastHandledBarEvent) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path && path.includes(barEl)) return;
      if (e.target && barEl.contains(e.target)) return;
      close({ restoreFocus: false });
    };

    listen(doc, 'mousedown', handleOutsideInteraction);
    listen(doc, 'click', handleOutsideInteraction);
  }

  if (win) {
    listen(win, 'resize', () => {
      if (!ensureActiveOrCleanup() || !state.openMode) return;
      positionPopover();
    });
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    close({ restoreFocus: false });
    if (abortController) {
      abortController.abort();
    }
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        fn();
      } catch {
        // Ignore teardown errors on detached nodes
      }
    }
  }

  return {
    destroy,
    close: () => close({ restoreFocus: false }),
    isOpen: () => state.openMode !== null,
  };
}
