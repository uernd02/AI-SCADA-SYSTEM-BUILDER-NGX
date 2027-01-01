// Isolated Dynamic Raw TCP Receive / Send Area Layout Module
// Ported cleanly from AI SCADA SYSTEM BUILDER (zero external dependencies, no shared business logic).

export const RAW_TCP_SCALAR_TYPES = [
  { value: 'int16', tiaLabel: 'INT (2B)', bytes: 2 },
  { value: 'uint16', tiaLabel: 'UINT (2B)', bytes: 2 },
  { value: 'int32', tiaLabel: 'DINT (4B)', bytes: 4 },
  { value: 'uint32', tiaLabel: 'UDINT (4B)', bytes: 4 },
  { value: 'float32', tiaLabel: 'REAL (4B)', bytes: 4 },
  { value: 'number', tiaLabel: 'LREAL (8B)', bytes: 8 },
  { value: 'boolean', tiaLabel: 'BOOL (1B)', bytes: 1 },
  { value: 'string', tiaLabel: 'STRING', bytes: null },
];

export const RAW_TCP_BYTE_ORDERS = ['BE', 'LE', 'BE_SWAP', 'LE_SWAP'];

function makeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rtcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function rawTcpScalarWidth(type, byteLength) {
  if (type === 'string') return Math.max(1, Math.min(4096, Math.trunc(Number(byteLength) || 16)));
  return RAW_TCP_SCALAR_TYPES.find(t => t.value === type)?.bytes ?? 2;
}

export function emptyRawTcpLayout(byteOrder = 'BE') {
  return { byteOrder, tiaAlign: false, rows: [] };
}

export function makeRawTcpRow(area, dataType = 'int16') {
  return { id: makeUuid(), area, kind: 'scalar', dataType };
}

export function computeRawTcpLayout(spec) {
  let receiveCursor = 0;
  let sendCursor = 0;
  let receiveIndex = 0;
  let sendIndex = 0;
  let receiveTags = 0;
  let sendTags = 0;
  const rows = [];
  const list = Array.isArray(spec?.rows) ? spec.rows : [];

  for (const row of list) {
    const compactInt = row.byteLength === 1 && (row.dataType === 'int16' || row.dataType === 'uint16');
    const elementBytes = compactInt ? 1 : rawTcpScalarWidth(row.dataType, row.byteLength);
    let cursor = row.area === 'receive' ? receiveCursor : sendCursor;
    if (spec.tiaAlign && elementBytes >= 2 && cursor % 2 !== 0) cursor += 1;
    const startOffset =
      row.byteOffset !== undefined && Number.isInteger(row.byteOffset) && row.byteOffset >= 0
        ? row.byteOffset
        : cursor;
    const rowNumber = row.area === 'receive' ? ++receiveIndex : ++sendIndex;
    const autoName = row.area === 'receive' ? `Recv_${rowNumber}` : `Send_${rowNumber}`;
    const tagCount = row.kind === 'array' ? Math.max(1, Math.min(256, Math.trunc(Number(row.arraySize) || 1))) : 1;
    const totalBytes = tagCount * elementBytes;
    const endOffset = startOffset + totalBytes;

    if (row.area === 'receive') {
      receiveCursor = Math.max(cursor, endOffset);
      receiveTags += tagCount;
    } else {
      sendCursor = Math.max(cursor, endOffset);
      sendTags += tagCount;
    }

    rows.push({ row, autoName, startOffset, endOffset, elementBytes, totalBytes, tagCount });
  }

  return { rows, receiveBytes: receiveCursor, sendBytes: sendCursor, receiveTags, sendTags };
}

function sanitizeId(value, fallback) {
  return String(value ?? '').trim().replace(/[^\w.\-\[\] ]+/g, '_').replace(/\s+/g, '_') || fallback;
}

export function buildRawTcpMappingsForDevice(device, spec, existingMappings = []) {
  const computed = computeRawTcpLayout(spec);

  function frameSize(configured, minimum, label) {
    if (configured === undefined || configured === null || configured === '') return minimum;
    const n = Number(configured);
    if (!Number.isInteger(n) || n < Math.max(1, minimum) || n > 65536) {
      throw new Error(`${label} frame must cover all ${minimum} mapped bytes and fit within 65536 bytes.`);
    }
    return n;
  }

  const receiveFrameBytes = frameSize(spec.receiveFrameBytes, computed.receiveBytes, 'Receive');
  const sendFrameBytes = frameSize(spec.sendFrameBytes, computed.sendBytes, 'Send');
  const existingGroup = existingMappings.find(m => m.deviceId === device.id && m.streamWrite?.groupId)?.streamWrite?.groupId;
  const sendGroupId =
    (!spec.sendGroupId && existingGroup) ||
    sanitizeId(spec.sendGroupId || `${device.name}_send_area`, 'send_area').slice(0, 80);

  const usedTags = new Set(
    existingMappings
      .filter(m => m.deviceId !== device.id || !spec.replace)
      .map(m => m.tag)
  );
  const uniqueTag = base => {
    let candidate = base;
    let n = 2;
    while (usedTags.has(candidate)) candidate = `${base}_${n++}`;
    usedTags.add(candidate);
    return candidate;
  };

  const mappings = [];
  const savedRows = new Map(existingMappings.filter(m => m.deviceId === device.id).map(m => [m.id, m]));

  for (const item of computed.rows) {
    const { row, autoName, startOffset, elementBytes, tagCount } = item;
    const order = row.byteOrder || spec.byteOrder || 'BE';
    const displayBase = row.name?.trim() || autoName;
    const tagBase = sanitizeId(displayBase, autoName);
    const access = row.area === 'receive' ? 'read' : 'write';

    if (row.kind === 'array') {
      for (let i = 1; i <= tagCount; i++) {
        const byteOffset = startOffset + (i - 1) * elementBytes;
        const tag = uniqueTag(`${device.name}.${tagBase}_${i}`);
        mappings.push({
          id: makeUuid(),
          deviceId: device.id,
          tag,
          displayName: `${displayBase}[${i}]`,
          type: row.dataType,
          scale: 1,
          offset: 0,
          enabled: true,
          access,
          driverFields: {
            byteOffset,
            byteOrder: order,
            ...(row.dataType === 'string' ? { byteLength: elementBytes } : {}),
          },
          ...(row.area === 'send' && sendFrameBytes > 0
            ? { streamWrite: { groupId: sendGroupId, frameBytes: sendFrameBytes }, writeEnabled: true }
            : {}),
        });
      }
    } else {
      const saved = savedRows.get(row.id);
      if (
        saved &&
        (saved.access === 'write' ? 'send' : 'receive') === row.area &&
        (saved.type === 'float64' ? 'number' : saved.type) === row.dataType &&
        displayBase === (saved.displayName || saved.tag.replace(`${device.name}.`, ''))
      ) {
        mappings.push({
          ...saved,
          driverFields: {
            ...saved.driverFields,
            byteOffset: startOffset,
            byteOrder: order,
            ...(row.dataType === 'string' ? { byteLength: elementBytes } : {}),
          },
          ...(sendFrameBytes && saved.streamWrite && saved.streamWrite.groupId === existingGroup
            ? { streamWrite: { ...saved.streamWrite, frameBytes: sendFrameBytes } }
            : row.area === 'send' && sendFrameBytes > 0
              ? { streamWrite: { groupId: sendGroupId, frameBytes: sendFrameBytes }, writeEnabled: true }
              : {}),
        });
        usedTags.add(saved.tag);
        continue;
      }

      const tag = uniqueTag(`${device.name}.${tagBase}`);
      mappings.push({
        id: makeUuid(),
        deviceId: device.id,
        tag,
        displayName: displayBase,
        type: row.dataType,
        scale: 1,
        offset: 0,
        enabled: true,
        access,
        driverFields: {
          byteOffset: startOffset,
          byteOrder: order,
          ...(row.dataType === 'string' ? { byteLength: elementBytes } : {}),
        },
        ...(row.area === 'send' && sendFrameBytes > 0
          ? { streamWrite: { groupId: sendGroupId, frameBytes: sendFrameBytes }, writeEnabled: true }
          : {}),
      });
    }
  }

  const driverConfig = { ...(device.driverConfig || {}) };
  if ((driverConfig.framing ?? 'fixed') === 'fixed') {
    const needed = receiveFrameBytes || Number(driverConfig.frameBytes) || sendFrameBytes;
    if (needed > 0) driverConfig.frameBytes = needed;
  }

  return { device: { ...device, driverConfig }, mappings, receiveFrameBytes, sendFrameBytes };
}

export function nextRawTcpOffset(deviceMappings, area) {
  let maxEnd = 0;
  for (const m of deviceMappings || []) {
    if (area === 'send' ? m.access !== 'write' && m.access !== 'read-write' : m.access === 'write') continue;
    const offset = Number(m.driverFields?.byteOffset);
    if (!Number.isInteger(offset) || offset < 0) continue;
    const width =
      typeof m.driverFields?.byteLength === 'number'
        ? m.driverFields.byteLength
        : rawTcpScalarWidth(m.type === 'float64' ? 'number' : m.type);
    maxEnd = Math.max(maxEnd, offset + width);
  }
  return maxEnd;
}

export function layoutFromExistingMappings(device, deviceMappings) {
  const rowsList = Array.isArray(deviceMappings) ? deviceMappings : [];
  const order = rowsList[0]?.driverFields?.byteOrder || 'BE';
  const rows = rowsList.map(m => ({
    id: m.id,
    area: m.access === 'write' ? 'send' : 'receive',
    name: m.displayName || m.tag.replace(`${device.name}.`, ''),
    kind: 'scalar',
    dataType: m.type === 'float64' ? 'number' : m.type,
    ...(typeof m.driverFields?.byteLength === 'number' ? { byteLength: m.driverFields.byteLength } : {}),
    byteOrder: m.driverFields?.byteOrder || order,
    ...(typeof m.driverFields?.byteOffset === 'number' ? { byteOffset: m.driverFields.byteOffset } : {}),
  }));
  const savedRecv = Number(device?.driverConfig?.frameBytes);
  const savedSend = rowsList.find(m => m.streamWrite?.frameBytes)?.streamWrite?.frameBytes;

  return {
    byteOrder: order,
    tiaAlign: false,
    ...(Number.isInteger(savedRecv) && savedRecv > 0 ? { receiveFrameBytes: savedRecv } : {}),
    ...(savedSend !== undefined && Number.isInteger(savedSend) && savedSend > 0 ? { sendFrameBytes: savedSend } : {}),
    rows,
  };
}

export function formatRawTcpMappingAddress(m) {
  const offset = m.driverFields?.byteOffset ?? 0;
  const order = m.driverFields?.byteOrder || 'BE';
  const len = m.type === 'string' && m.driverFields?.byteLength ? ` (${m.driverFields.byteLength}B)` : '';
  const sendNote =
    (m.access === 'write' || m.access === 'read-write') && m.streamWrite?.frameBytes
      ? ` · ${m.streamWrite.frameBytes}B send frame`
      : '';
  return `Byte ${offset} · ${m.type}${len} ${order}${sendNote}`;
}

export function renderRawTcpLayoutBuilderHtml({ device, layout, disabled = false, escHtml }) {
  const spec = layout || emptyRawTcpLayout();
  const computed = computeRawTcpLayout(spec);
  const effectiveRecv =
    spec.receiveFrameBytes && spec.receiveFrameBytes >= computed.receiveBytes
      ? spec.receiveFrameBytes
      : computed.receiveBytes;
  const effectiveSend =
    spec.sendFrameBytes && spec.sendFrameBytes >= computed.sendBytes
      ? spec.sendFrameBytes
      : computed.sendBytes;
  const receiveCount = (spec.rows || []).filter(r => r.area === 'receive').length;
  const sendCount = (spec.rows || []).filter(r => r.area === 'send').length;
  const dis = disabled ? 'disabled' : '';
  const devName = device?.name || 'Raw TCP Device';

  return `
    <div class="panel" id="rawTcpLayoutPanel" style="border-color:var(--flow-cyan-border);">
      <details open id="rawTcpLayoutDetails">
        <summary class="panel-head" style="cursor:pointer;list-style:none;user-select:none;">
          <span class="pane-title">▼ Dynamic Raw TCP layout · ${escHtml(devName)} (${computed.receiveTags} read · ${effectiveRecv}B | ${computed.sendTags} write · ${effectiveSend}B)</span>
          <span class="chip cyan">TIA-Style Dynamic Rows</span>
        </summary>
        <div class="panel-body">
          <div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;align-items:end;margin-bottom:10px;">
            <div>
              <label class="comm-lbl">Receive rows (Read)</label>
              <input class="input num" id="rtcpRecvCount" type="number" min="0" max="128" value="${receiveCount}" ${dis} />
            </div>
            <div>
              <label class="comm-lbl">Receive frame bytes (PLC TSEND)</label>
              <input class="input num" id="rtcpRecvFrameBytes" type="number" min="${Math.max(1, computed.receiveBytes)}" max="65536" placeholder="${escHtml(String(computed.receiveBytes || 'auto'))}" value="${spec.receiveFrameBytes ?? ''}" ${dis} />
            </div>
            <div>
              <label class="comm-lbl">Send rows (Write)</label>
              <input class="input num" id="rtcpSendCount" type="number" min="0" max="128" value="${sendCount}" ${dis} />
            </div>
            <div>
              <label class="comm-lbl">Send frame bytes (PLC TRCV)</label>
              <input class="input num" id="rtcpSendFrameBytes" type="number" min="${Math.max(1, computed.sendBytes)}" max="65536" placeholder="${escHtml(String(computed.sendBytes || 'auto'))}" value="${spec.sendFrameBytes ?? ''}" ${dis} />
            </div>
            <div>
              <label class="comm-lbl">Byte order</label>
              <select class="tb-select" id="rtcpByteOrder" style="width:100%;max-width:none;" ${dis}>
                ${RAW_TCP_BYTE_ORDERS.map(o => `<option value="${o}" ${(spec.byteOrder || 'BE') === o ? 'selected' : ''}>${o}</option>`).join('')}
              </select>
            </div>
            <div style="display:flex;align-items:center;padding-bottom:6px;">
              <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;color:var(--text-primary);">
                <input type="checkbox" id="rtcpTiaAlign" ${spec.tiaAlign === true ? 'checked' : ''} ${dis} />
                TIA Portal 2-byte align
              </label>
            </div>
          </div>

          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;">
            <button type="button" class="btn sm" id="rtcpAddRecvBtn" ${dis}>+ Receive row (Read)</button>
            <button type="button" class="btn sm" id="rtcpAddSendBtn" ${dis}>+ Send row (Write)</button>
            ${(spec.rows || []).length > 0 ? `<button type="button" class="btn sm" id="rtcpClearRowsBtn" ${dis}>Clear rows</button>` : ''}
          </div>

          ${computed.rows.length > 0 ? `
            <div class="table-wrap" style="max-height:360px;overflow:auto;margin-bottom:10px;">
              <table class="data-table compact">
                <thead>
                  <tr>
                    <th>Area</th>
                    <th>Row name (auto)</th>
                    <th>Data type</th>
                    <th>Array / Width</th>
                    <th>Byte offset</th>
                    <th>Size</th>
                    <th style="width:36px;"></th>
                  </tr>
                </thead>
                <tbody>
                  ${computed.rows.map(({ row, autoName, startOffset, endOffset, totalBytes, tagCount }) => {
                    const typeSelectValue = row.kind === 'array' ? 'array' : row.dataType;
                    return `<tr data-rtcp-row="${escHtml(row.id)}">
                      <td>
                        <select class="tb-select" data-rtcp-area="${escHtml(row.id)}" style="width:130px;height:26px;font-size:11px;" ${dis}>
                          <option value="receive" ${row.area === 'receive' ? 'selected' : ''}>Receive (Read)</option>
                          <option value="send" ${row.area === 'send' ? 'selected' : ''}>Send (Write)</option>
                        </select>
                      </td>
                      <td>
                        <input class="input" data-rtcp-name="${escHtml(row.id)}" type="text" placeholder="${escHtml(autoName)}" value="${escHtml(row.name ?? '')}" style="height:26px;font-size:11px;min-width:140px;" ${dis} />
                      </td>
                      <td>
                        <select class="tb-select" data-rtcp-type="${escHtml(row.id)}" style="width:125px;height:26px;font-size:11px;" ${dis}>
                          ${RAW_TCP_SCALAR_TYPES.map(t => `<option value="${t.value}" ${typeSelectValue === t.value ? 'selected' : ''}>${escHtml(t.tiaLabel)}</option>`).join('')}
                          <option value="array" ${typeSelectValue === 'array' ? 'selected' : ''}>ARRAY [size]</option>
                        </select>
                      </td>
                      <td>
                        ${row.kind === 'array' ? `
                          <div style="display:flex;gap:4px;align-items:center;">
                            <select class="tb-select" data-rtcp-arr-elem="${escHtml(row.id)}" style="width:110px;height:26px;font-size:11px;" ${dis}>
                              ${RAW_TCP_SCALAR_TYPES.map(t => `<option value="${t.value}" ${row.dataType === t.value ? 'selected' : ''}>${escHtml(t.tiaLabel)}</option>`).join('')}
                            </select>
                            <input class="input num" data-rtcp-arr-size="${escHtml(row.id)}" type="number" min="1" max="256" value="${row.arraySize ?? 4}" style="width:62px;height:26px;font-size:11px;" ${dis} />
                          </div>
                        ` : row.dataType === 'string' ? `
                          <input class="input num" data-rtcp-str-len="${escHtml(row.id)}" type="number" min="1" max="4096" value="${row.byteLength ?? 16}" style="width:72px;height:26px;font-size:11px;" ${dis} />
                        ` : '<span style="color:var(--text-muted);">—</span>'}
                      </td>
                      <td>
                        <div style="display:flex;flex-direction:column;gap:2px;">
                          <input class="input num" data-rtcp-offset="${escHtml(row.id)}" type="number" min="0" max="65535" placeholder="${startOffset}" value="${row.byteOffset ?? ''}" style="width:76px;height:26px;font-size:11px;" ${dis} />
                          <span class="num" style="font-size:10px;color:var(--text-muted);">${tagCount > 1 ? `${startOffset}..${endOffset - 1}` : `@${startOffset}`}</span>
                        </div>
                      </td>
                      <td class="num" style="white-space:nowrap;">
                        ${totalBytes} B${tagCount > 1 ? `<div style="font-size:10px;color:var(--text-muted);">${tagCount} tags</div>` : ''}
                      </td>
                      <td>
                        <button type="button" class="btn sm" data-rtcp-remove="${escHtml(row.id)}" aria-label="Remove ${escHtml(autoName)}" ${dis}>×</button>
                      </td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          ` : ''}

          <div style="font-size:11px;color:var(--text-muted);margin-bottom:${computed.rows.length > 0 ? '10px' : '0'};">
            ${computed.rows.length > 0
              ? 'NGX sends one complete frame per write. Set Send frame bytes to the PLC’s fixed receive length, including trailing bytes. Byte offset 0 is the first byte of TRCV DATA. Set Receive frame bytes separately to the length the PLC sends.'
              : 'Add Receive (Read) and/or Send (Write) rows to dynamically define TIA-style datatypes, arrays, byte offsets, and frame sizes.'}
          </div>

          ${computed.rows.length > 0 ? `
            <div style="display:flex;gap:8px;align-items:center;border-top:1px solid var(--border-hairline);padding-top:10px;">
              <button type="button" class="btn primary" id="rtcpApplyLayoutBtn" ${dis}>Apply Raw TCP layout to ${escHtml(devName)}</button>
            </div>
          ` : ''}
        </div>
      </details>
    </div>
  `;
}

export function wireRawTcpLayoutBuilderEvents({ root, layout, onChange, onApply }) {
  const panel = root.querySelector('#rawTcpLayoutPanel');
  if (!panel || !layout) return;

  const setAreaRowCount = (area, rawVal) => {
    const count = Math.max(0, Math.min(128, Math.trunc(Number(rawVal) || 0)));
    const current = (layout.rows || []).filter(r => r.area === area);
    const others = (layout.rows || []).filter(r => r.area !== area);
    const updated =
      count <= current.length
        ? current.slice(0, count)
        : [
            ...current,
            ...Array.from({ length: count - current.length }, () =>
              makeRawTcpRow(area, current[current.length - 1]?.dataType ?? 'int16')
            ),
          ];
    const rows = area === 'receive' ? [...updated, ...others] : [...others, ...updated];
    onChange({ ...layout, rows }, true);
  };

  const addRow = area => {
    const last = (layout.rows || []).filter(r => r.area === area).slice(-1)[0];
    onChange({ ...layout, rows: [...(layout.rows || []), makeRawTcpRow(area, last?.dataType ?? 'int16')] }, true);
  };

  const updateRow = (id, patch, rerender = true) => {
    const rows = (layout.rows || []).map(r => (r.id === id ? { ...r, ...patch } : r));
    onChange({ ...layout, rows }, rerender);
  };

  const removeRow = id => {
    const rows = (layout.rows || []).filter(r => r.id !== id);
    onChange({ ...layout, rows }, true);
  };

  panel.querySelector('#rtcpRecvCount')?.addEventListener('change', e => setAreaRowCount('receive', e.target.value));
  panel.querySelector('#rtcpSendCount')?.addEventListener('change', e => setAreaRowCount('send', e.target.value));

  const handleFrameBytes = (key, el, rerender) => {
    const v = el.value === '' ? undefined : Math.max(1, Math.trunc(Number(el.value) || 0));
    onChange({ ...layout, [key]: v }, rerender);
  };
  panel.querySelector('#rtcpRecvFrameBytes')?.addEventListener('input', e => handleFrameBytes('receiveFrameBytes', e.target, false));
  panel.querySelector('#rtcpRecvFrameBytes')?.addEventListener('change', e => handleFrameBytes('receiveFrameBytes', e.target, true));
  panel.querySelector('#rtcpSendFrameBytes')?.addEventListener('input', e => handleFrameBytes('sendFrameBytes', e.target, false));
  panel.querySelector('#rtcpSendFrameBytes')?.addEventListener('change', e => handleFrameBytes('sendFrameBytes', e.target, true));

  panel.querySelector('#rtcpByteOrder')?.addEventListener('change', e => {
    onChange({ ...layout, byteOrder: e.target.value }, true);
  });
  panel.querySelector('#rtcpTiaAlign')?.addEventListener('change', e => {
    onChange({ ...layout, tiaAlign: e.target.checked }, true);
  });

  panel.querySelector('#rtcpAddRecvBtn')?.addEventListener('click', () => addRow('receive'));
  panel.querySelector('#rtcpAddSendBtn')?.addEventListener('click', () => addRow('send'));
  panel.querySelector('#rtcpClearRowsBtn')?.addEventListener('click', () => onChange({ ...layout, rows: [] }, true));

  panel.querySelectorAll('[data-rtcp-area]').forEach(el => {
    el.addEventListener('change', () => updateRow(el.dataset.rtcpArea, { area: el.value, byteOffset: undefined }, true));
  });
  panel.querySelectorAll('[data-rtcp-name]').forEach(el => {
    el.addEventListener('input', () => updateRow(el.dataset.rtcpName, { name: el.value || undefined }, false));
    el.addEventListener('change', () => updateRow(el.dataset.rtcpName, { name: el.value || undefined }, false));
  });
  panel.querySelectorAll('[data-rtcp-type]').forEach(el => {
    el.addEventListener('change', () => {
      const id = el.dataset.rtcpType;
      const cur = (layout.rows || []).find(r => r.id === id);
      const v = el.value;
      if (v === 'array') {
        updateRow(id, { kind: 'array', arraySize: cur?.arraySize || 4, dataType: cur?.dataType === 'string' ? 'int16' : (cur?.dataType || 'int16') }, true);
      } else {
        updateRow(
          id,
          {
            kind: 'scalar',
            dataType: v,
            arraySize: undefined,
            ...(v === 'string' ? { byteLength: cur?.byteLength || 16 } : { byteLength: undefined }),
          },
          true
        );
      }
    });
  });
  panel.querySelectorAll('[data-rtcp-arr-elem]').forEach(el => {
    el.addEventListener('change', () => {
      const id = el.dataset.rtcpArrElem;
      const cur = (layout.rows || []).find(r => r.id === id);
      const v = el.value;
      updateRow(id, { dataType: v, ...(v === 'string' ? { byteLength: cur?.byteLength || 16 } : { byteLength: undefined }) }, true);
    });
  });
  panel.querySelectorAll('[data-rtcp-arr-size]').forEach(el => {
    const applySize = rerender => {
      const size = Math.max(1, Math.min(256, Math.trunc(Number(el.value) || 1)));
      updateRow(el.dataset.rtcpArrSize, { arraySize: size }, rerender);
    };
    el.addEventListener('input', () => applySize(false));
    el.addEventListener('change', () => applySize(true));
  });
  panel.querySelectorAll('[data-rtcp-str-len]').forEach(el => {
    const applyLen = rerender => {
      const len = Math.max(1, Math.min(4096, Math.trunc(Number(el.value) || 1)));
      updateRow(el.dataset.rtcpStrLen, { byteLength: len }, rerender);
    };
    el.addEventListener('input', () => applyLen(false));
    el.addEventListener('change', () => applyLen(true));
  });
  panel.querySelectorAll('[data-rtcp-offset]').forEach(el => {
    const applyOffset = rerender => {
      const val = el.value === '' ? undefined : Math.max(0, Math.trunc(Number(el.value) || 0));
      updateRow(el.dataset.rtcpOffset, { byteOffset: val }, rerender);
    };
    el.addEventListener('input', () => applyOffset(false));
    el.addEventListener('change', () => applyOffset(true));
  });
  panel.querySelectorAll('[data-rtcp-remove]').forEach(el => {
    el.addEventListener('click', () => removeRow(el.dataset.rtcpRemove));
  });

  panel.querySelector('#rtcpApplyLayoutBtn')?.addEventListener('click', () => {
    onApply?.();
  });
}
