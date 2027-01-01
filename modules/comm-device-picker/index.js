// MERGE AI SCADA SYSTEM BUILDER — Communication Device Picker Module Composition Root
// Public facade wiring Domain (devicePickerModel) and Presentation (View + Controller).
// Zero dependency on host views or global application state.

import {
  buildDevicePickerModel,
  filterPickerGroups,
  resolveActiveGroupKey,
} from './domain/devicePickerModel.js';
import {
  renderToolbarHtml,
  renderPopoverShellHtml,
  renderPopoverColumnsHtml,
  renderPopoverDevicesPaneHtml,
} from './presentation/devicePickerView.js';
import { createDevicePickerController } from './presentation/devicePickerController.js';

/**
 * Build the normalized dual-mode Communication Device Picker state model.
 * @param {object} [options]
 * @returns {{ totalDevices: number, selectedDeviceId: string|null, deviceMode: object, protocolMode: object }}
 */
export function createCommDevicePickerState({
  devices = [],
  selectedDeviceId = null,
  groupDevices = null,
  getDeviceTagCount = null,
  pickDeviceIcon = null,
  normalizeDeviceType = null,
  normalizeProtocol = null,
} = {}) {
  return buildDevicePickerModel({
    devices,
    selectedDeviceId,
    groupDevices,
    getDeviceTagCount,
    pickDeviceIcon,
    normalizeDeviceType,
    normalizeProtocol,
  });
}

/**
 * Render the Communication Device Picker toolbar HTML string.
 * @param {object} [options]
 * @returns {string}
 */
export function renderCommDevicePickerHtml({
  model = null,
  enforced = false,
  iconHtml = null,
  escHtml = null,
} = {}) {
  return renderToolbarHtml({
    model,
    enforced,
    iconHtml,
    escHtml,
  });
}

/**
 * Mount interactive dropdown behavior on a container containing the rendered picker toolbar.
 * @param {object} [options]
 * @returns {{ destroy: () => void, close: () => void, isOpen: () => boolean }}
 */
export function mountCommDevicePicker({
  containerEl = null,
  model = null,
  iconHtml = null,
  escHtml = null,
  onSelectDevice = null,
} = {}) {
  return createDevicePickerController({
    rootEl: containerEl,
    model,
    filterPickerGroups,
    resolveActiveGroupKey,
    renderPopoverShellHtml,
    renderPopoverColumnsHtml,
    renderPopoverDevicesPaneHtml,
    iconHtml,
    escHtml,
    onSelectDevice,
  });
}
