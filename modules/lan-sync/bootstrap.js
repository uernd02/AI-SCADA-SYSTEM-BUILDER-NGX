// LAN Sync Module — Browser Composition Root (Bootstrap)
// Zero imports outside modules/lan-sync/* — mirrors modules/ui-theme/bootstrap.js pattern.

import { mountLanSyncWidget } from './presentation/lanSyncWidget.js';

export function bootstrapLanSyncModule({
  mountSelector = '#lanSyncSlot',
  doc = globalThis.document,
  win = globalThis.window,
} = {}) {
  if (!doc || !win) return null;
  let handle = null;

  function mount() {
    const slotEl = typeof mountSelector === 'string' ? doc.querySelector(mountSelector) : mountSelector;
    if (!slotEl) return;
    handle = mountLanSyncWidget({ slotEl, doc, win });
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }

  return {
    getHandle: () => handle,
    destroy: () => handle?.destroy?.(),
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  window.__ngxLanSync = bootstrapLanSyncModule();
}
