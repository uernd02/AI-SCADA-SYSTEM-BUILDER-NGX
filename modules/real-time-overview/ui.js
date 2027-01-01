// Thin browser UI entrypoint for the Real-Time Overview SCADA module.
// Strictly composes Application (overviewController) + Presentation (cardStyles, cardRenderer).
// ZERO cross-module imports, ZERO business logic, ZERO direct fetch calls.

import { createOverviewController } from './application/overviewController.js';
import { ensureScopedStyles } from './presentation/cardStyles.js';
import { createOverviewRenderer } from './presentation/cardRenderer.js';

/** @type {WeakMap<HTMLElement, { controller: ReturnType<typeof createOverviewController>, renderer: ReturnType<typeof createOverviewRenderer> }>} */
const paneInstances = new WeakMap();

/**
 * Unmount the Real-Time Overview module from a workstation pane, releasing timers,
 * abort controllers, SSE subscriptions, modals, and cached keyed DOM nodes.
 *
 * @param {HTMLElement} pane
 */
export function unmountModule(pane) {
  if (!pane) return;
  const inst = paneInstances.get(pane);
  if (!inst) return;
  inst.controller.dispose();
  inst.renderer.dispose();
  paneInstances.delete(pane);
}

/**
 * Render and mount the Real-Time Overview module inside the target workstation pane.
 *
 * @param {HTMLElement} pane
 * @param {Record<string, any>} [ctx]
 */
export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const projectId = String(ctx?.projectId || '').trim();
  const projectName = String(ctx?.projectName || '').trim();
  const apiBase = String(ctx?.apiBase || '/api/modules/real-time-overview').replace(/\/+$/, '');
  const alarmsApiBase = String(ctx?.alarmsApiBase || '/api/modules/alarms').replace(/\/+$/, '');
  const actor = String(ctx?.actor || ctx?.role || 'operator').trim() || 'operator';
  const role = String(ctx?.role || '').trim().toLowerCase();
  const canOperate = ctx?.isAdmin === true || role !== 'viewer';

  pane.innerHTML = '';
  ensureScopedStyles(pane);

  /** @type {ReturnType<typeof createOverviewController> | null} */
  let controller = null;
  /** @type {ReturnType<typeof createOverviewRenderer> | null} */
  let renderer = null;

  renderer = createOverviewRenderer(pane, {
    ctx,
    onAction(action) {
      if (!controller || !action || typeof action !== 'object') return;
      switch (action.type) {
        case 'openCommView':
          if (typeof ctx?.openCommView === 'function') {
            ctx.openCommView();
          }
          return;
        case 'setSearchQuery':
          controller.setSearchQuery(action.q);
          return;
        case 'setFilter':
          controller.setFilter(action.patch);
          return;
        case 'togglePinnedOnly':
          controller.togglePinnedOnly();
          return;
        case 'goToPage':
          controller.goToPage(action.page);
          return;
        case 'toggleFavorite':
          return controller.toggleFavorite(action.tagName, action.nextPinned);
        case 'setAckDraftComment':
          controller.setAckDraftComment(action.tagName, action.text);
          return;
        case 'submitAck':
          return controller.submitAck(action.tagName);
        case 'openWrite': {
          if (!canOperate) return;
          const tagRow = controller.getTagByMappingId(action.mappingId);
          if (tagRow && tagRow.canWrite) {
            renderer.openWriteModal(tagRow);
          }
          return;
        }
        case 'submitWrite':
          return controller.submitWrite({
            mappingId: action.mappingId,
            value: action.value,
            priority: action.priority,
          });
        default:
          return;
      }
    },
  });

  controller = createOverviewController({
    projectId,
    projectName,
    apiBase,
    alarmsApiBase,
    actor,
    canOperate,
    defaultLimit: 24,
    onStateChange(viewModel) {
      renderer.render(viewModel);
    },
  });

  paneInstances.set(pane, { controller, renderer });
  renderer.render(controller.getViewModel());
  await controller.start();
}
