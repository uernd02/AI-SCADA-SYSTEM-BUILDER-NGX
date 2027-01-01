// Pure HTML renderer for Step 2 — Siemens WinCC Professional Recipes Master-Detail Workbench.
// Top pane: Recipes master table (Name | Display name | Number | Version | Path | Type | Maximum number of data records | Communication | Safety | Actions)
//           with clickable APR toggle, handshake coordination status, pending-recipe creation & inline <Add new> row.
// Bottom pane: Elements (with inline Edit + standard WinCC Int bounds -32768..32767) & Data records sub-tabs.
// Zero DOM mutation, zero business rules, zero inline onclick handlers.

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtVal(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  return String(value);
}

function fmtWinccDataType(dt) {
  const s = String(dt || '').trim().toLowerCase();
  if (s === 'integer' || s === 'int' || s === 'dint' || s === 'sint' || s === 'uint' || s === 'int16' || s === 'int32' || s === 'uint16' || s === 'uint32') return 'Int';
  if (s === 'number' || s === 'real' || s === 'float' || s === 'double' || s === 'lreal') return 'Real';
  if (s === 'boolean' || s === 'bool' || s === 'bit' || s === 'coil') return 'Bool';
  if (s === 'string' || s === 'str' || s === 'text' || s === 'ascii') return 'String';
  return dt || 'Real';
}

function fmtWinccDataLength(dt) {
  const t = fmtWinccDataType(dt);
  if (t === 'Int') return '2';
  if (t === 'Real') return '4';
  if (t === 'Bool') return '1';
  if (t === 'String') return '64';
  return '4';
}

function fmtTs(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return d.toISOString();
  }
}

function statusChipClass(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'APPROVED' || s === 'VERIFIED' || s === 'GOOD') return 'ok';
  if (s === 'DRAFT' || s === 'PARTIAL' || s === 'WARN') return 'warn';
  if (s === 'FAILED' || s === 'BLOCKED' || s === 'BAD') return 'crit';
  return '';
}

export function renderEngineeringWorkbenchHtml({
  templates = [],
  recipes = [],
  selectedTemplateId = '',
  activeSubTab = 'elements',
  internalTags = [],
  writableTags = [],
  handshakeMap = {},
  pendingRecipe = null,
  inlineTplDraft = null,
  inlineElemDraft = null,
  editingElemKey = '',
  editingElemDraft = null,
  inlineRecDraft = null,
  editingRecordId = '',
  editingValues = null,
  canEngineer = false,
  canOperate = false,
} = {}) {
  const engDisabled = canEngineer ? '' : 'disabled title="Requires Engineer or Admin role"';
  const opDisabled = canOperate ? '' : 'disabled title="Requires Operator, Engineer, or Admin role"';

  const sortedTemplates = [...templates].sort(
    (a, b) => Number(a.templateNumber ?? 999999) - Number(b.templateNumber ?? 999999) || a.name.localeCompare(b.name)
  );
  const selectedPending = Boolean(pendingRecipe && selectedTemplateId === '__pending__');
  const selectedTpl = selectedPending
    ? null
    : (sortedTemplates.find((t) => t.id === selectedTemplateId) || sortedTemplates[0] || null);
  const effectivePending = !selectedTpl && pendingRecipe ? pendingRecipe : (selectedPending ? pendingRecipe : null);

  const internalNameSet = new Set((internalTags || []).map((it) => it.tagName));
  const tagMetaMap = new Map((writableTags || []).map((t) => [t.tag, t]));
  const hasWritableTags = (writableTags || []).length > 0;
  const td = inlineTplDraft || { templateNumber: '', name: '', displayName: '' };
  const hsMap = handshakeMap || {};

  const masterRowsHtml = sortedTemplates.length === 0 && !pendingRecipe
    ? `<tr><td colspan="10" style="text-align:center;padding:12px;color:var(--text-muted);">No recipes yet. Type a recipe name in the <strong>&lt;Add new&gt;</strong> row below and press <strong>Enter</strong> or click <strong>+ Add</strong>.</td></tr>`
    : sortedTemplates.map((tpl) => {
        const isSel = selectedTpl && tpl.id === selectedTpl.id;
        const tplRecCount = recipes.filter((r) => r.templateId === tpl.id).length;
        const rowBg = isSel ? 'background:var(--flow-cyan-bg, rgba(14,165,233,0.12));' : '';
        const hsEnabled = Boolean(hsMap[tpl.id]);
        const commLabel = hsEnabled
          ? 'Coordinated (Handshake)'
          : `Tags${tpl.verifyReadback ? ' + RB' : ''}`;
        return `
          <tr style="${rowBg}cursor:pointer;" data-rec-action="eng-select-template" data-rec-id="${esc(tpl.id)}">
            <td><strong>${esc(tpl.name)}</strong>${tpl.equipmentArea ? `<div style="font-size:10px;color:var(--text-muted);">${esc(tpl.equipmentArea)}</div>` : ''}</td>
            <td>${esc(tpl.displayName || tpl.name)}</td>
            <td class="mono" style="font-weight:700;">${esc(tpl.templateNumber ?? '—')}</td>
            <td class="mono" style="font-size:10.5px;color:var(--text-secondary);white-space:nowrap;">${esc(fmtTs(tpl.updatedAt))}</td>
            <td class="mono" style="font-size:10px;color:var(--text-muted);white-space:nowrap;">SQLite://Recipes</td>
            <td class="mono" style="font-size:10.5px;">Limited</td>
            <td class="mono" style="font-size:10.5px;white-space:nowrap;">5000 <span style="color:var(--text-muted);">(${esc(tplRecCount)})</span></td>
            <td class="mono" style="font-size:10.5px;white-space:nowrap;">${hsEnabled ? `<span class="chip cyan" style="font-size:9px;padding:0 5px;">${esc(commLabel)}</span>` : esc(commLabel)}</td>
            <td>
              <div style="display:flex;gap:3px;flex-wrap:wrap;align-items:center;">
                <span class="chip ${tpl.blockOnCriticalAlarms ? 'ok' : ''}" style="font-size:9px;padding:0 4px;">ALM:${tpl.blockOnCriticalAlarms ? 'ON' : 'OFF'}</span>
                <button type="button" class="chip ${tpl.requireApproved ? 'ok' : ''}" style="font-size:9px;padding:0 4px;cursor:${canEngineer ? 'pointer' : 'default'};" data-rec-action="eng-toggle-apr" data-rec-id="${esc(tpl.id)}" ${engDisabled} title="Toggle Require APPROVED status before PLC download">APR:${tpl.requireApproved ? 'ON' : 'OFF'}</button>
                ${tpl.interlockTag ? `<span class="chip warn" style="font-size:9px;padding:0 4px;" title="${esc(tpl.interlockTag)}">IL</span>` : ''}
              </div>
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="btn sm" style="height:23px;padding:0 7px;" data-rec-action="edit-template" data-rec-id="${esc(tpl.id)}" ${engDisabled}>Edit</button>
              <button type="button" class="btn sm" style="height:23px;padding:0 7px;" data-rec-action="open-handshake" data-template-id="${esc(tpl.id)}">Handshake</button>
              <button type="button" class="btn sm crit" style="height:23px;padding:0 7px;" data-rec-action="delete-template" data-rec-id="${esc(tpl.id)}" ${engDisabled}>Del</button>
            </td>
          </tr>
        `;
      }).join('');

  const pendingRowHtml = pendingRecipe ? `
    <tr style="${effectivePending ? 'background:var(--status-warn-bg, rgba(245,158,11,0.14));' : ''}cursor:pointer;" data-rec-action="eng-select-template" data-rec-id="__pending__">
      <td><strong>${esc(pendingRecipe.name)}</strong></td>
      <td>${esc(pendingRecipe.displayName || pendingRecipe.name)}</td>
      <td class="mono" style="font-weight:700;">${esc(pendingRecipe.templateNumber || 'Auto')}</td>
      <td><span class="chip warn" style="font-size:9px;padding:0 5px;">NEW — ADD ELEMENTS</span></td>
      <td class="mono" style="font-size:10px;color:var(--text-muted);white-space:nowrap;">SQLite://Recipes</td>
      <td class="mono" style="font-size:10.5px;">Limited</td>
      <td class="mono" style="font-size:10.5px;">5000 (0)</td>
      <td class="mono" style="font-size:10.5px;">Tags</td>
      <td class="mono" style="font-size:10px;color:var(--text-muted);">APR:OFF</td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn sm" style="height:23px;padding:0 7px;" data-rec-action="eng-cancel-pending-tpl">Cancel</button>
      </td>
    </tr>
  ` : '';

  const addNewTplRow = `
    <tr style="background:var(--bg-elevated);">
      <td><input type="text" class="tb-input" style="height:25px;min-width:130px;" placeholder="<Add new>" value="${esc(td.name || '')}" data-rec-eng-newtpl="name" ${engDisabled} /></td>
      <td><input type="text" class="tb-input" style="height:25px;min-width:130px;" placeholder="Display name" value="${esc(td.displayName || '')}" data-rec-eng-newtpl="displayName" ${engDisabled} /></td>
      <td><input type="number" min="1" class="tb-input mono" style="height:25px;width:58px;" placeholder="Auto" value="${esc(td.templateNumber ?? '')}" data-rec-eng-newtpl="templateNumber" ${engDisabled} /></td>
      <td><span class="mono" style="font-size:10px;color:var(--text-muted);">auto</span></td>
      <td><span class="mono" style="font-size:10px;color:var(--text-muted);white-space:nowrap;">SQLite://Recipes</span></td>
      <td><span class="mono" style="font-size:10.5px;color:var(--text-muted);">Limited</span></td>
      <td><span class="mono" style="font-size:10.5px;color:var(--text-muted);">5000</span></td>
      <td><span class="mono" style="font-size:10.5px;color:var(--text-muted);">Tags</span></td>
      <td><span class="mono" style="font-size:10px;color:var(--text-muted);">APR:OFF</span></td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn sm primary" style="height:25px;padding:0 9px;" data-rec-action="eng-quick-add-template" ${engDisabled}>+ Add</button>
      </td>
    </tr>
  `;

  let detailHtml = '';
  if (!selectedTpl && !effectivePending) {
    detailHtml = `
      <div class="panel">
        <div class="panel-body">
          <div class="mod-rec-empty">Create a recipe in the <strong>&lt;Add new&gt;</strong> row above (or select an existing row) to configure its <strong>Elements</strong> and <strong>Data records</strong>.</div>
        </div>
      </div>
    `;
  } else {
    const isPendingDetail = Boolean(effectivePending);
    const params = isPendingDetail ? [] : (Array.isArray(selectedTpl.parameters) ? selectedTpl.parameters : []);
    const mappedTagSet = new Set(params.map((p) => p.tagName));
    const unmappedTags = (writableTags || []).filter((t) => !mappedTagSet.has(t.tag));
    const tplRecipes = isPendingDetail
      ? []
      : recipes
          .filter((r) => r.templateId === selectedTpl.id)
          .sort((a, b) => Number(a.recordNumber ?? 999999) - Number(b.recordNumber ?? 999999) || b.version - a.version);

    const activeDetailTab = isPendingDetail ? 'elements' : activeSubTab;
    const panelTitleText = isPendingDetail
      ? `New Recipe: ${effectivePending.displayName || effectivePending.name} (Add at least 1 Element below to save)`
      : `Recipe #${selectedTpl.templateNumber ?? '—'}: ${selectedTpl.displayName || selectedTpl.name}`;

    const rightToolbarHtml = isPendingDetail
      ? `
        <button type="button" class="btn sm primary" data-rec-action="eng-add-all-tags" data-template-id="__pending__" ${!canEngineer || !hasWritableTags ? `disabled title="${esc(!canEngineer ? 'Requires Engineer or Admin role' : 'Add tags in Step 1: HMI Tags first')}"` : ''}>+ Add All Tags [${(writableTags || []).length}]</button>
      `
      : `
        ${unmappedTags.length > 0 ? `<button type="button" class="btn sm" data-rec-action="eng-add-all-tags" data-template-id="${esc(selectedTpl.id)}" ${engDisabled}>+ Add All Unmapped Tags [${unmappedTags.length}]</button>` : ''}
        <button type="button" class="btn sm" data-rec-action="export-records-csv" data-template-id="${esc(selectedTpl.id)}">Export CSV</button>
        <button type="button" class="btn sm" data-rec-action="open-import-csv" data-template-id="${esc(selectedTpl.id)}" ${engDisabled}>Import CSV</button>
        <button type="button" class="btn sm" data-rec-action="open-compare" data-template-id="${esc(selectedTpl.id)}" ${tplRecipes.length < 2 ? 'disabled' : ''}>Compare</button>
      `;

    const subTabBar = `
      <div class="panel-head" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="panel-title">${esc(panelTitleText)}</span>
          <div class="seg-group" role="tablist" aria-label="Recipe Engineering Details">
            <button type="button" class="seg-btn${activeDetailTab === 'elements' ? ' active' : ''}" data-rec-action="eng-subtab" data-rec-subtab="elements">Elements [${params.length}]</button>
            <button type="button" class="seg-btn${activeDetailTab === 'records' ? ' active' : ''}" data-rec-action="eng-subtab" data-rec-subtab="records" ${isPendingDetail ? 'disabled title="Add at least 1 Element first to save this Recipe"' : ''}>Data records [${tplRecipes.length}]</button>
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${rightToolbarHtml}
        </div>
      </div>
    `;

    if (activeDetailTab === 'elements') {
      const ed = inlineElemDraft || { paramKey: '', tagName: '', label: '', dataType: 'integer', unit: '', defaultValue: '0', minValue: '-32768', maxValue: '32767', tolerance: '0' };
      const availableForSelect = unmappedTags;
      const tagOptions = [`<option value="">${availableForSelect.length > 0 ? '— Select Tag —' : (hasWritableTags ? '— All Tags Already Mapped —' : '— Add Tags in Step 1 first —')}</option>`]
        .concat(
          availableForSelect.map((t) => {
            const isInt = t.isInternal === true || internalNameSet.has(t.tag);
            const prefix = isInt ? '[INT]' : `[${t.deviceName || 'PLC'}]`;
            return `<option value="${esc(t.tag)}"${t.tag === ed.tagName ? ' selected' : ''}>${esc(prefix)} ${esc(t.tag)}</option>`;
          })
        )
        .join('');

      const elemRows = params.length === 0
        ? `<tr><td colspan="10" style="text-align:center;padding:12px;color:var(--text-muted);">${isPendingDetail ? 'Bind your first tag below (or click <strong>+ Add All Tags</strong>) to save this recipe.' : 'No elements configured yet.'}</td></tr>`
        : params.map((p) => {
            const isEditingElem = Boolean(!isPendingDetail && editingElemKey && editingElemKey === p.paramKey && editingElemDraft);
            if (isEditingElem) {
              const eed = editingElemDraft;
              const editTagPool = (writableTags || []).filter((t) => t.tag === p.tagName || !mappedTagSet.has(t.tag));
              const editTagOpts = editTagPool.map((t) => {
                const isInt = t.isInternal === true || internalNameSet.has(t.tag);
                const prefix = isInt ? '[INT]' : `[${t.deviceName || 'PLC'}]`;
                return `<option value="${esc(t.tag)}"${t.tag === eed.tagName ? ' selected' : ''}>${esc(prefix)} ${esc(t.tag)}</option>`;
              }).join('');
              return `
                <tr style="background:var(--flow-cyan-bg, rgba(14,165,233,0.08));">
                  <td class="mono">${esc(p.paramKey)}</td>
                  <td><input type="text" class="tb-input" style="height:25px;min-width:105px;" value="${esc(eed.label ?? '')}" data-rec-eng-editelem="label" ${engDisabled} /></td>
                  <td><select class="tb-select" style="height:25px;min-width:145px;width:100%;" data-rec-eng-editelem="tagName" ${engDisabled}>${editTagOpts}</select></td>
                  <td>
                    <select class="tb-select" style="height:25px;" data-rec-eng-editelem="dataType" ${engDisabled}>
                      <option value="integer"${eed.dataType === 'integer' ? ' selected' : ''}>Int</option>
                      <option value="number"${eed.dataType === 'number' ? ' selected' : ''}>Real</option>
                      <option value="boolean"${eed.dataType === 'boolean' ? ' selected' : ''}>Bool</option>
                      <option value="string"${eed.dataType === 'string' ? ' selected' : ''}>String</option>
                    </select>
                  </td>
                  <td class="mono" style="font-size:10.5px;color:var(--text-muted);">${esc(fmtWinccDataLength(eed.dataType))}</td>
                  <td><input type="text" class="tb-input mono" style="height:25px;width:64px;" value="${esc(eed.defaultValue ?? '0')}" data-rec-eng-editelem="defaultValue" ${engDisabled} /></td>
                  <td><input type="number" step="any" class="tb-input mono" style="height:25px;width:72px;" value="${esc(eed.minValue ?? '')}" data-rec-eng-editelem="minValue" ${engDisabled} /></td>
                  <td><input type="number" step="any" class="tb-input mono" style="height:25px;width:72px;" value="${esc(eed.maxValue ?? '')}" data-rec-eng-editelem="maxValue" ${engDisabled} /></td>
                  <td><input type="text" class="tb-input" style="height:25px;width:54px;" value="${esc(eed.unit ?? '')}" data-rec-eng-editelem="unit" ${engDisabled} /></td>
                  <td style="text-align:right;white-space:nowrap;">
                    <button type="button" class="btn sm primary" style="height:22px;padding:0 7px;font-size:10px;" data-rec-action="eng-save-element" data-template-id="${esc(selectedTpl.id)}" data-param-key="${esc(p.paramKey)}" ${engDisabled}>Save</button>
                    <button type="button" class="btn sm" style="height:22px;padding:0 7px;font-size:10px;" data-rec-action="eng-cancel-element">Cancel</button>
                  </td>
                </tr>
              `;
            }

            const isInt = internalNameSet.has(p.tagName);
            const meta = tagMetaMap.get(p.tagName);
            const connLabel = isInt
              ? '<Internal tag>'
              : `${meta?.deviceName || meta?.deviceId || 'PLC'}${meta?.addressDisplay ? ` · ${meta.addressDisplay}` : ''}`;
            const canRemove = canEngineer && params.length > 1;
            return `
              <tr>
                <td class="mono">${esc(p.paramKey)}</td>
                <td><strong>${esc(p.label)}</strong></td>
                <td>
                  <span class="chip ${isInt ? 'cyan' : 'ok'}" style="font-size:9px;padding:0 5px;">${esc(isInt ? 'INT' : 'PLC')}</span>
                  <span class="mono" style="margin-left:4px;">${esc(p.tagName)}</span>
                  <div class="mono" style="font-size:9.5px;color:var(--text-muted);">${esc(connLabel)}</div>
                </td>
                <td class="mono">${esc(fmtWinccDataType(p.dataType))}</td>
                <td class="mono">${esc(fmtWinccDataLength(p.dataType))}</td>
                <td class="mono">${esc(fmtVal(p.defaultValue))}</td>
                <td class="mono">${p.minValue !== null && p.minValue !== undefined ? esc(p.minValue) : '—'}</td>
                <td class="mono">${p.maxValue !== null && p.maxValue !== undefined ? esc(p.maxValue) : '—'}</td>
                <td class="mono">${esc(p.unit || '—')}</td>
                <td style="text-align:right;white-space:nowrap;">
                  <button type="button" class="btn sm" style="height:22px;padding:0 6px;font-size:10px;" data-rec-action="eng-edit-element" data-template-id="${esc(selectedTpl.id)}" data-param-key="${esc(p.paramKey)}" ${engDisabled}>Edit</button>
                  <button type="button" class="btn sm crit" style="height:22px;padding:0 6px;font-size:10px;" data-rec-action="eng-remove-element" data-template-id="${esc(selectedTpl.id)}" data-param-key="${esc(p.paramKey)}" ${canRemove ? '' : 'disabled title="Recipe requires at least 1 element"'}>Remove</button>
                </td>
              </tr>
            `;
          }).join('');

      const targetTemplateId = isPendingDetail ? '__pending__' : selectedTpl.id;
      const defaultElemPlaceholder = `Recipe_element_${params.length + 1}`;
      const quickAddElemRow = `
        <tr style="background:var(--bg-elevated);">
          <td><input type="text" class="tb-input mono" style="height:25px;min-width:118px;" placeholder="${esc(defaultElemPlaceholder)}" value="${esc(ed.paramKey || '')}" data-rec-eng-elem="paramKey" ${engDisabled} /></td>
          <td><input type="text" class="tb-input" style="height:25px;min-width:105px;" placeholder="Display name" value="${esc(ed.label || '')}" data-rec-eng-elem="label" ${engDisabled} /></td>
          <td><select class="tb-select" style="height:25px;min-width:145px;width:100%;" data-rec-eng-elem="tagName" ${!canEngineer || availableForSelect.length === 0 ? 'disabled' : ''}>${tagOptions}</select></td>
          <td>
            <select class="tb-select" style="height:25px;" data-rec-eng-elem="dataType" ${engDisabled}>
              <option value="integer"${ed.dataType === 'integer' ? ' selected' : ''}>Int</option>
              <option value="number"${ed.dataType === 'number' ? ' selected' : ''}>Real</option>
              <option value="boolean"${ed.dataType === 'boolean' ? ' selected' : ''}>Bool</option>
              <option value="string"${ed.dataType === 'string' ? ' selected' : ''}>String</option>
            </select>
          </td>
          <td class="mono" style="font-size:10.5px;color:var(--text-muted);">${esc(fmtWinccDataLength(ed.dataType))}</td>
          <td><input type="text" class="tb-input mono" style="height:25px;width:64px;" placeholder="0" value="${esc(ed.defaultValue ?? '0')}" data-rec-eng-elem="defaultValue" ${engDisabled} /></td>
          <td><input type="number" step="any" class="tb-input mono" style="height:25px;width:72px;" placeholder="-32768" value="${esc(ed.minValue ?? '')}" data-rec-eng-elem="minValue" ${engDisabled} /></td>
          <td><input type="number" step="any" class="tb-input mono" style="height:25px;width:72px;" placeholder="32767" value="${esc(ed.maxValue ?? '')}" data-rec-eng-elem="maxValue" ${engDisabled} /></td>
          <td><input type="text" class="tb-input" style="height:25px;width:54px;" placeholder="Unit" value="${esc(ed.unit || '')}" data-rec-eng-elem="unit" ${engDisabled} /></td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn sm primary" style="height:25px;padding:0 8px;" data-rec-action="eng-quick-add-element" data-template-id="${esc(targetTemplateId)}" ${!canEngineer || availableForSelect.length === 0 ? 'disabled' : ''}>+ Add</button>
          </td>
        </tr>
      `;

      detailHtml = `
        <div class="panel">
          ${subTabBar}
          <div style="overflow-x:auto;">
            <table class="data-table compact mod-rec-table" style="width:100%;">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Display name</th>
                  <th>Tag</th>
                  <th>Data type</th>
                  <th>Data length</th>
                  <th>Default value</th>
                  <th>Minimum value</th>
                  <th>Maximum value</th>
                  <th>Unit</th>
                  <th style="text-align:right;">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${elemRows}
                ${quickAddElemRow}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } else {
      // Data records inline spreadsheet tab + merged MERGE SCADA lifecycle actions
      const rd = inlineRecDraft || { recordNumber: '', name: '', code: '', values: {} };
      const paramHeaders = params.map((p) => `<th style="min-width:92px;">${esc(p.label)}${p.unit ? ` <span style="color:var(--text-muted);font-weight:400;">(${esc(p.unit)})</span>` : ''}</th>`).join('');

      const recRows = tplRecipes.map((r) => {
        const isEditing = editingRecordId === r.id && r.status === 'DRAFT';
        const isDraft = r.status === 'DRAFT';
        const isArchived = r.status === 'ARCHIVED';
        const valCells = params.map((p) => {
          const val = isEditing && editingValues && Object.prototype.hasOwnProperty.call(editingValues, p.paramKey)
            ? editingValues[p.paramKey]
            : r.valuesMap?.[p.paramKey];
          if (isEditing) {
            return `<td><input type="text" class="tb-input mono" style="height:24px;width:82px;" value="${esc(fmtVal(val))}" data-rec-eng-edit-val="${esc(p.paramKey)}" /></td>`;
          }
          return `<td class="mono">${esc(fmtVal(val))}</td>`;
        }).join('');

        return `
          <tr>
            <td class="mono" style="font-weight:700;">${esc(r.recordNumber ?? '—')}</td>
            <td><strong>${esc(r.name)}</strong></td>
            <td class="mono" style="font-size:10.5px;color:var(--text-secondary);">${esc(r.code || '—')}</td>
            <td><span class="chip ${statusChipClass(r.status)}" style="font-size:9px;padding:1px 5px;">v${esc(r.version)} ${esc(r.status)}</span></td>
            ${valCells}
            <td style="text-align:right;white-space:nowrap;">
              ${isEditing
                ? `<button type="button" class="btn sm primary" style="height:23px;padding:0 7px;" data-rec-action="eng-save-inline-rec" data-rec-id="${esc(r.id)}">Save</button>
                   <button type="button" class="btn sm" style="height:23px;padding:0 7px;" data-rec-action="eng-cancel-inline-rec">Cancel</button>`
                : `${isDraft ? `<button type="button" class="btn sm" style="height:23px;padding:0 6px;" data-rec-action="eng-edit-inline-rec" data-rec-id="${esc(r.id)}" ${engDisabled}>Edit</button>` : ''}
                   ${isDraft ? `<button type="button" class="btn sm ok" style="height:23px;padding:0 6px;" data-rec-action="approve-recipe" data-rec-id="${esc(r.id)}" ${engDisabled}>Approve</button>` : ''}
                   ${!isArchived ? `<button type="button" class="btn sm warn" style="height:23px;padding:0 6px;" data-rec-action="archive-recipe" data-rec-id="${esc(r.id)}" ${engDisabled}>Archive</button>` : ''}
                   <button type="button" class="btn sm" style="height:23px;padding:0 6px;" data-rec-action="clone-recipe" data-rec-id="${esc(r.id)}" ${engDisabled}>Clone</button>
                   <button type="button" class="btn sm" style="height:23px;padding:0 6px;" data-rec-action="open-scale" data-recipe-id="${esc(r.id)}">Scale</button>
                   <button type="button" class="btn sm" style="height:23px;padding:0 6px;" data-rec-action="export-recipe" data-rec-id="${esc(r.id)}">Export</button>
                   <button type="button" class="btn sm primary" style="height:23px;padding:0 6px;" data-rec-action="quick-download" data-recipe-id="${esc(r.id)}" ${opDisabled}>Load</button>
                   <button type="button" class="btn sm crit" style="height:23px;padding:0 6px;" data-rec-action="delete-recipe" data-rec-id="${esc(r.id)}" ${engDisabled}>Del</button>`
              }
            </td>
          </tr>
        `;
      }).join('');

      const addParamCells = params.map((p) => {
        const cur = rd.values && Object.prototype.hasOwnProperty.call(rd.values, p.paramKey)
          ? rd.values[p.paramKey]
          : p.defaultValue;
        return `<td><input type="text" class="tb-input mono" style="height:25px;width:82px;" value="${esc(fmtVal(cur))}" data-rec-eng-newrec-val="${esc(p.paramKey)}" ${engDisabled} /></td>`;
      }).join('');

      const addRecRow = `
        <tr style="background:var(--bg-elevated);">
          <td><input type="number" min="1" class="tb-input mono" style="height:25px;width:54px;" placeholder="Auto" value="${esc(rd.recordNumber || '')}" data-rec-eng-newrec="recordNumber" ${engDisabled} /></td>
          <td><input type="text" class="tb-input" style="height:25px;min-width:130px;" placeholder="<Add new>" value="${esc(rd.name || '')}" data-rec-eng-newrec="name" ${engDisabled} /></td>
          <td><input type="text" class="tb-input mono" style="height:25px;width:80px;" placeholder="REC-01" value="${esc(rd.code || '')}" data-rec-eng-newrec="code" ${engDisabled} /></td>
          <td><span class="chip warn" style="font-size:9px;padding:0 5px;">DRAFT</span></td>
          ${addParamCells}
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn sm primary" style="height:25px;padding:0 8px;" data-rec-action="eng-quick-add-record" data-template-id="${esc(selectedTpl.id)}" ${engDisabled}>+ Add Record</button>
          </td>
        </tr>
      `;

      detailHtml = `
        <div class="panel">
          ${subTabBar}
          <div style="overflow-x:auto;">
            <table class="data-table compact mod-rec-table" style="width:100%;">
              <thead>
                <tr>
                  <th style="width:62px;">Number</th>
                  <th style="min-width:160px;">Name</th>
                  <th style="width:90px;">Code</th>
                  <th style="width:105px;">Status</th>
                  ${paramHeaders}
                  <th style="text-align:right;min-width:340px;">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${recRows}
                ${addRecRow}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }
  }

  return `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <div class="mod-rec-toolbar" style="justify-content:space-between;align-items:center;">
        <div style="display:flex;flex-direction:column;gap:2px;">
          <strong style="font-size:12px;">Step 2 — Recipes (Elements &amp; Data records)</strong>
          <span class="mod-rec-muted">Create a Recipe in the top <strong>&lt;Add new&gt;</strong> row, bind <strong>Elements</strong> to your Step 1 tags, then enter <strong>Data records</strong>. Toggle <strong>APR:ON</strong> anytime to enforce approval before PLC transfer.</span>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn sm" data-rec-tab-jump="tags">← Step 1: HMI Tags [${(writableTags || []).length}]</button>
          <button type="button" class="btn sm" data-rec-action="import-recipe" ${!canEngineer || sortedTemplates.length === 0 ? 'disabled' : ''}>Import JSON</button>
          <button type="button" class="btn sm" data-rec-action="new-template" ${engDisabled}>+ New Recipe (Advanced)</button>
          <button type="button" class="btn sm ${sortedTemplates.length > 0 ? 'primary' : ''}" data-rec-tab-jump="console">Next: Step 3 — Recipe View →</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Recipes [${sortedTemplates.length}]</span>
          <span class="mono" style="font-size:10.5px;color:var(--text-muted);">Click a row to edit Elements &amp; Data records below</span>
        </div>
        <div style="overflow-x:auto;">
          <table class="data-table compact mod-rec-table" style="width:100%;">
            <thead>
              <tr>
                <th>Name</th>
                <th>Display name</th>
                <th>Number</th>
                <th>Version</th>
                <th>Path</th>
                <th>Type</th>
                <th>Maximum number of data records</th>
                <th>Communication</th>
                <th>Safety</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${masterRowsHtml}
              ${pendingRowHtml}
              ${addNewTplRow}
            </tbody>
          </table>
        </div>
      </div>

      ${detailHtml}
    </div>
  `;
}
