// MERGE AI SCADA SYSTEM BUILDER — Communication Device Picker Pure Presentation View
// Pure HTML template functions: zero DOM access, zero event listeners, zero domain grouping/filtering.

function defaultEscHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveEscaper(escHtml) {
  return typeof escHtml === 'function' ? escHtml : defaultEscHtml;
}

function resolveIconRenderer(iconHtml) {
  return typeof iconHtml === 'function' ? iconHtml : () => '';
}

function normalizeMode(mode) {
  return mode === 'protocol' ? 'protocol' : 'device';
}

function formatDeviceCountLabel(count, totalCount, isFiltered) {
  const safeCount = Math.max(0, Number(count) || 0);
  const safeTotal = typeof totalCount === 'number' ? Math.max(0, totalCount) : safeCount;
  if (isFiltered && safeTotal !== safeCount) {
    return `${safeCount}/${safeTotal} ${safeTotal === 1 ? 'device' : 'devices'}`;
  }
  return `${safeCount} ${safeCount === 1 ? 'device' : 'devices'}`;
}

/**
 * Render the compact single-row Communication Device Picker toolbar and popover mount host.
 * Contains ONLY + New Device (unless enforced), Device (N), Protocol (M), and optional empty hint.
 * @param {object} [options]
 * @returns {string}
 */
export function renderToolbarHtml({
  model = null,
  enforced = false,
  iconHtml = null,
  escHtml = null,
} = {}) {
  const esc = resolveEscaper(escHtml);
  const renderIcon = resolveIconRenderer(iconHtml);

  const totalDevices = Math.max(0, Number(model?.totalDevices) || 0);
  const protocolGroupCount = Math.max(
    0,
    Number(model?.protocolMode?.groupCount ?? model?.protocolMode?.groups?.length) || 0,
  );

  const addGlyph = renderIcon('add', 12) || '<span aria-hidden="true">+</span>';
  const devicesGlyph = renderIcon('devices', 13);
  const protocolGlyph = renderIcon('protocol', 13);
  const caretGlyph = renderIcon('chevron-down', 11) || '<span aria-hidden="true">&#9662;</span>';

  const newDeviceBtnHtml = enforced
    ? ''
    : `<button type="button" id="commNewDeviceBtn" class="tia-btn sm primary" data-picker-new-device>${addGlyph}<span>New Device</span></button>`;

  const emptyHintHtml = totalDevices === 0
    ? '<span class="comm-picker-empty-hint">No devices configured yet</span>'
    : '';

  return (
    '<div class="tia-fieldset comm-picker-bar" data-comm-picker-root>' +
      '<div class="comm-picker-row">' +
        newDeviceBtnHtml +
        `<button type="button" class="tia-btn sm comm-picker-trigger" data-picker-trigger="device" aria-haspopup="dialog" aria-expanded="false">` +
          devicesGlyph +
          '<span class="comm-picker-trigger-label">Device</span>' +
          `<span class="comm-picker-trigger-count">(${esc(totalDevices)})</span>` +
          `<span class="comm-picker-trigger-caret" aria-hidden="true">${caretGlyph}</span>` +
        '</button>' +
        `<button type="button" class="tia-btn sm comm-picker-trigger" data-picker-trigger="protocol" aria-haspopup="dialog" aria-expanded="false">` +
          protocolGlyph +
          '<span class="comm-picker-trigger-label">Protocol</span>' +
          `<span class="comm-picker-trigger-count">(${esc(protocolGroupCount)})</span>` +
          `<span class="comm-picker-trigger-caret" aria-hidden="true">${caretGlyph}</span>` +
        '</button>' +
        emptyHintHtml +
      '</div>' +
      '<div class="comm-picker-popover-host" data-picker-popover-host></div>' +
    '</div>'
  );
}

/**
 * Render the floating popover outer shell (top search bar + columns container).
 * Keeping the shell separate from columns preserves search input focus during live filtering.
 * @param {object} [options]
 * @returns {string}
 */
export function renderPopoverShellHtml({
  mode = 'device',
  query = '',
  iconHtml = null,
  escHtml = null,
} = {}) {
  const esc = resolveEscaper(escHtml);
  const renderIcon = resolveIconRenderer(iconHtml);
  const normalizedMode = normalizeMode(mode);
  const safeQuery = String(query ?? '');

  const placeholder = normalizedMode === 'protocol'
    ? 'Search protocol or device...'
    : 'Search device or category...';
  const dialogLabel = normalizedMode === 'protocol'
    ? 'Select device by protocol'
    : 'Select device by category';

  const searchGlyph = renderIcon('search', 13);
  const clearGlyph = renderIcon('close', 11) || '<span aria-hidden="true">&times;</span>';

  return (
    `<div id="commPickerPopover" class="comm-picker-popover" data-picker-popover data-picker-mode="${esc(normalizedMode)}" role="dialog" aria-label="${esc(dialogLabel)}">` +
      '<div class="comm-picker-search-wrap">' +
        `<span class="comm-picker-search-icon" aria-hidden="true">${searchGlyph}</span>` +
        `<input type="search" class="comm-picker-search-input" data-picker-search value="${esc(safeQuery)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off" spellcheck="false" />` +
        `<button type="button" class="comm-picker-search-clear" data-picker-search-clear aria-label="Clear search" title="Clear search"${safeQuery ? '' : ' hidden'}>${clearGlyph}</button>` +
      '</div>' +
      '<div class="comm-picker-columns" data-picker-columns></div>' +
    '</div>'
  );
}

/**
 * Render ONLY the inner contents of the right cascading devices pane ([data-picker-devices]):
 * sticky sub-header + scrollable device list (or empty state).
 * Used both on initial/search column render and for targeted group switching without DOM churn.
 * @param {object} [options]
 * @returns {string}
 */
export function renderPopoverDevicesPaneHtml({
  mode = 'device',
  activeGroup = null,
  isFiltered = false,
  selectedDeviceId = null,
  iconHtml = null,
  escHtml = null,
} = {}) {
  const esc = resolveEscaper(escHtml);
  const renderIcon = resolveIconRenderer(iconHtml);
  normalizeMode(mode);

  if (!activeGroup || typeof activeGroup !== 'object') {
    return '<div class="comm-picker-empty">No devices in this group.</div>';
  }

  const checkGlyph = renderIcon('check', 13) || '<span aria-hidden="true">&#10003;</span>';
  const normalizedSelectedId = selectedDeviceId !== null && selectedDeviceId !== undefined && String(selectedDeviceId) !== ''
    ? String(selectedDeviceId)
    : null;

  const activeDevices = Array.isArray(activeGroup.devices) ? activeGroup.devices : [];
  const activeLabel = String(activeGroup.label ?? '');
  const activeCountLabel = formatDeviceCountLabel(
    activeGroup.count ?? activeDevices.length,
    activeGroup.totalCount,
    Boolean(isFiltered),
  );

  const deviceRowsHtml = activeDevices.length === 0
    ? '<div class="comm-picker-empty">No devices in this group.</div>'
    : activeDevices.map((dev) => {
      const id = String(dev.id ?? '');
      const name = String(dev.name ?? '');
      const subMeta = String(dev.subMeta ?? '');
      const isSelected = Boolean(dev.isSelected) || (normalizedSelectedId !== null && id === normalizedSelectedId);
      const isDraft = Boolean(dev.isDraft);
      const devGlyph = renderIcon(dev.icon || 'devices', 14);

      return (
        `<button type="button" class="comm-picker-device-row${isSelected ? ' is-selected' : ''}${isDraft ? ' is-draft' : ''}" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-picker-device-id="${esc(id)}">` +
          `<span class="comm-picker-device-icon" aria-hidden="true">${devGlyph}</span>` +
          '<span class="comm-picker-device-body">' +
            `<span class="comm-picker-device-name" title="${esc(name)}">${esc(name)}</span>` +
            `<span class="comm-picker-device-meta" title="${esc(subMeta)}">${esc(subMeta)}</span>` +
          '</span>' +
          `<span class="comm-picker-device-check" aria-hidden="true">${isSelected ? checkGlyph : ''}</span>` +
        '</button>'
      );
    }).join('');

  return (
    '<div class="comm-picker-devices-head">' +
      `<span class="comm-picker-devices-head-title" title="${esc(activeLabel)}">${esc(activeLabel)}</span>` +
      `<span class="comm-picker-devices-head-count">(${esc(activeCountLabel)})</span>` +
    '</div>' +
    `<div class="comm-picker-devices-list" role="listbox" aria-label="${esc(activeLabel)} devices">` +
      deviceRowsHtml +
    '</div>'
  );
}

/**
 * Render ONLY the two cascading columns (left group list + right device sub-dropdown).
 * Expects pre-filtered domain results from filterPickerGroups() and an activeGroupKey from resolveActiveGroupKey().
 * @param {object} [options]
 * @returns {string}
 */
export function renderPopoverColumnsHtml({
  mode = 'device',
  filterResult = null,
  activeGroupKey = null,
  selectedDeviceId = null,
  iconHtml = null,
  escHtml = null,
} = {}) {
  const esc = resolveEscaper(escHtml);
  const renderIcon = resolveIconRenderer(iconHtml);
  const normalizedMode = normalizeMode(mode);

  const groups = Array.isArray(filterResult?.groups) ? filterResult.groups : [];
  const isFiltered = Boolean(filterResult?.isFiltered);
  const query = String(filterResult?.query ?? '');

  if (groups.length === 0) {
    const emptyMessage = isFiltered
      ? `No matching devices for &ldquo;${esc(query)}&rdquo;.`
      : 'No devices configured in this project.';
    return `<div class="comm-picker-empty">${emptyMessage}</div>`;
  }

  const chevronRightGlyph = renderIcon('chevron-right', 11) || '<span aria-hidden="true">&#9656;</span>';
  const defaultGroupIcon = normalizedMode === 'protocol' ? 'protocol' : 'devices';
  const groupListLabel = normalizedMode === 'protocol' ? 'Protocols' : 'Device categories';

  const activeKeyStr = activeGroupKey !== null && activeGroupKey !== undefined ? String(activeGroupKey) : null;
  const activeGroup = (activeKeyStr !== null
    ? groups.find((g) => g && String(g.key) === activeKeyStr)
    : null) || groups[0];

  const groupRowsHtml = groups.map((group) => {
    const key = String(group.key ?? '');
    const label = String(group.label ?? '');
    const count = Math.max(0, Number(group.count ?? group.devices?.length) || 0);
    const totalCount = typeof group.totalCount === 'number' ? Math.max(0, group.totalCount) : count;
    const isActive = activeGroup && String(activeGroup.key ?? '') === key;
    const hasSelected = Boolean(group.hasSelected);
    const countText = isFiltered ? `${count}/${totalCount}` : `${count}`;
    const groupGlyph = renderIcon(group.icon || defaultGroupIcon, 14);
    const selDotHtml = hasSelected
      ? '<span class="comm-picker-group-sel-dot" title="Contains selected device" aria-hidden="true"></span>'
      : '';

    return (
      `<button type="button" class="comm-picker-group-row${isActive ? ' is-active' : ''}${hasSelected ? ' has-selected' : ''}" role="option" aria-selected="${isActive ? 'true' : 'false'}" data-picker-group-key="${esc(key)}">` +
        `<span class="comm-picker-group-icon" aria-hidden="true">${groupGlyph}</span>` +
        `<span class="comm-picker-group-label" title="${esc(label)}">${esc(label)}</span>` +
        selDotHtml +
        `<span class="comm-picker-group-count">${esc(countText)}</span>` +
        `<span class="comm-picker-group-chevron" aria-hidden="true">${chevronRightGlyph}</span>` +
      '</button>'
    );
  }).join('');

  const devicesPaneHtml = renderPopoverDevicesPaneHtml({
    mode: normalizedMode,
    activeGroup,
    isFiltered,
    selectedDeviceId,
    iconHtml,
    escHtml,
  });

  return (
    `<div class="comm-picker-groups" role="listbox" aria-label="${esc(groupListLabel)}" data-picker-groups>` +
      groupRowsHtml +
    '</div>' +
    `<div class="comm-picker-devices" data-picker-devices>${devicesPaneHtml}</div>`
  );
}
