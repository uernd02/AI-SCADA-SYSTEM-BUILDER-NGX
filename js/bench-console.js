// NGX-3 Physical Hardware Bench Console (Team 1A Read-Only & Team 1B Supervised 2-Phase SBO Write)
// Default posture: SIM ONLY · HW LOCKED until explicitly launched with bench authorization.

function fallbackEscHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getBenchUi(state) {
  if (!state.benchUi) {
    let savedHost = '192.168.0.17';
    try { savedHost = localStorage.getItem('ngx_bench_host') || '192.168.0.17'; } catch {}
    state.benchUi = {
      testerName: '',
      deviceModel: 'Siemens SENTRON PAC3200',
      deviceFw: '',
      refVal: '',
      probe: {
        protocol: 'modbus_tcp',
        host: savedHost,
        port: '502',
        unitId: '1',
        fc: '3',
        addr: '1',
        modicon: false,
        count: '2',
        dataType: 'float32',
        wordOrder: 'ABCD',
        scale: '1',
        offset: '0',
        timeout: '4000',
        kitEndpointId: '',
        kitPointName: '',
        kitRegistryPath: '',
      },
      write: {
        assetId: 'PLC-BENCH-01',
        host: '192.168.1.50',
        port: '502',
        unitId: '1',
        fc: '6',
        addr: '0',
        dataType: 'uint16',
        wordOrder: 'ABCD',
        scale: '1',
        offset: '0',
        value: '18',
        confirmPhrase: '',
      },
      lastRead: null,
      lastWrite: null,
      sbo: null,
      wireLog: [],
      wireLogError: null,
      polling: false,
      pollBusy: false,
      meterLive: {
        polling: false,
        pollBusy: false,
        intervalMs: 1000,
        lastSnapshot: null,
        lastError: null,
      },
    };
  }
  if (!state.benchUi.meterLive) {
    state.benchUi.meterLive = {
      polling: false,
      pollBusy: false,
      intervalMs: 1000,
      lastSnapshot: null,
      lastError: null,
    };
  }
  return state.benchUi;
}

function normalizeBenchStatus(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let mode = String(raw.physicalBenchMode || raw.mode || 'LOCKED_SIM_ONLY').trim().toUpperCase();
  if (mode === 'OFF' || mode === 'LOCKED' || mode === 'SIM_ONLY') mode = 'LOCKED_SIM_ONLY';
  else if (mode === 'READ-ONLY' || mode === 'READ_ONLY') mode = 'BENCH_READ_ONLY';
  else if (mode === 'SUPERVISED-WRITE' || mode === 'SUPERVISED_WRITE' || mode === 'WRITE') mode = 'BENCH_SUPERVISED_WRITE';
  const writeEnabled = Boolean(raw.writeEnabled ?? (mode === 'BENCH_SUPERVISED_WRITE'));
  const auth = raw.auth || raw.authorization || {};
  return {
    ...raw,
    physicalBenchMode: mode,
    writeEnabled,
    authorizer: auth.authorizer || auth.authorizedBy || raw.authorizer || raw.authorizedBy || '—',
    date: auth.date || auth.authorizedDate || auth.authorizationDate || raw.authorizationDate || raw.date || raw.authorizedDate || '—',
    authRef: auth.authRef || auth.reference || auth.authorizationRef || raw.authorizationRef || raw.authRef || raw.reference || '—',
    allowedCidrs: auth.allowedCidrs || auth.cidrs || raw.allowedCidrs || raw.cidrs || [],
    physicalTestStatus: raw.physicalTestStatus || 'physical test pending',
    permanentLocks: raw.permanentLocks || [
      'MTR-* READ_ONLY',
      'FINS GPLv2 BANNED',
      'Stage C BLOCKED_UPSTREAM',
    ],
  };
}

function getModeChipMeta(benchStatus) {
  if (!benchStatus) {
    return { cls: 'warn', text: 'Checking bench auth...' };
  }
  const mode = String(benchStatus.physicalBenchMode || 'LOCKED_SIM_ONLY').toUpperCase();
  if (mode === 'OFF' || mode === 'LOCKED' || mode === 'SIM_ONLY' || mode === 'LOCKED_SIM_ONLY') {
    return { cls: 'warn', text: 'SIM ONLY · HW LOCKED' };
  }
  if (benchStatus.writeEnabled || mode === 'BENCH_SUPERVISED_WRITE' || mode === 'SUPERVISED_WRITE' || mode === 'WRITE') {
    return { cls: 'crit', text: `BENCH WRITE ARMED (${mode})` };
  }
  return { cls: 'cyan', text: `BENCH READ-ONLY (${mode})` };
}

function renderLockBannerHtml(benchStatus, esc) {
  const norm = normalizeBenchStatus(benchStatus);
  const mode = norm ? norm.physicalBenchMode : 'LOCKED_SIM_ONLY';
  if (!norm || mode === 'OFF' || mode === 'LOCKED' || mode === 'SIM_ONLY' || mode === 'LOCKED_SIM_ONLY') {
    return `
      <div style="border:1px solid var(--status-warn-border);background:var(--status-warn-bg);padding:8px 10px;font-size:11px;line-height:1.5;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
          <span class="chip warn">SIM ONLY · HW LOCKED</span>
          <strong style="color:var(--status-warn);">Physical Bench I/O Disabled by Default</strong>
          <span class="chip" style="font-size:9.5px;">physicalTestStatus: ${esc(norm?.physicalTestStatus || 'physical test pending')}</span>
        </div>
        <div style="color:var(--text-primary);">
          সার্ভার এখন নিরাপদ ডিফল্ট <strong>SIM ONLY · HW LOCKED</strong> মোডে চলছে — কোনো ফিজিক্যাল PLC বা মিটারের সাথে LAN সংযোগ বা রাইট সম্ভব নয়।
          অনুমোদিত LAN বেঞ্চ টেস্টের জন্য <code>START-TEAM1A-BENCH-READ-4711.cmd</code> (Team 1A Read-Only) অথবা <code>START-TEAM1B-BENCH-WRITE-4715.cmd</code> (Team 1B Supervised SBO Write) দিয়ে সার্ভার চালু করুন।
        </div>
        <div style="font-size:10px;color:var(--text-secondary);margin-top:3px;">
          Safe default active: outbound physical hardware sockets remain blocked until explicit bench launcher authorization is loaded.
        </div>
      </div>
    `;
  }

  const cidrs = Array.isArray(norm.allowedCidrs) ? norm.allowedCidrs.join(', ') : String(norm.allowedCidrs || '—');
  const locks = Array.isArray(norm.permanentLocks) ? norm.permanentLocks : ['MTR-* READ_ONLY', 'FINS GPLv2 BANNED', 'Stage C BLOCKED_UPSTREAM'];
  const borderColor = norm.writeEnabled ? 'var(--alarm-crit-border)' : 'var(--flow-cyan-border)';
  const bgColor = norm.writeEnabled ? 'var(--alarm-crit-bg)' : 'var(--flow-cyan-bg)';
  return `
    <div style="border:1px solid ${borderColor};background:${bgColor};padding:8px 10px;font-size:11px;line-height:1.45;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="chip ${norm.writeEnabled ? 'crit' : 'cyan'}">${norm.writeEnabled ? 'SUPERVISED SBO WRITE UNLOCKED' : 'LAN BENCH READ-ONLY UNLOCKED'}</span>
          <span class="chip ok">Mode: ${esc(norm.physicalBenchMode)}</span>
          <span class="chip">${esc(norm.physicalTestStatus)}</span>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${locks.map((l) => `<span class="chip crit" style="font-size:9.5px;">LOCK: ${esc(l)}</span>`).join('')}
        </div>
      </div>
      <div class="kv-table" style="margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
        <div class="kv-item"><span class="k">Authorizer</span><span class="v num">${esc(norm.authorizer)}</span></div>
        <div class="kv-item"><span class="k">Date</span><span class="v num">${esc(norm.date)}</span></div>
        <div class="kv-item"><span class="k">Auth Ref</span><span class="v num">${esc(norm.authRef)}</span></div>
        <div class="kv-item"><span class="k">Allowed CIDRs</span><span class="v num">${esc(cidrs || '—')}</span></div>
      </div>
    </div>
  `;
}

function renderWriteLockBannerHtml(benchStatus, isViewer, esc) {
  const norm = normalizeBenchStatus(benchStatus);
  const mode = norm ? norm.physicalBenchMode : 'off';
  const writeEnabled = Boolean(norm?.writeEnabled);
  if (writeEnabled && !isViewer) {
    return `
      <div style="border:1px solid var(--alarm-crit-border);background:var(--alarm-crit-bg);padding:7px 9px;font-size:10.5px;line-height:1.45;">
        <strong style="color:var(--alarm-crit);">ARMED: TEAM 1B SUPERVISED 2-PHASE SBO WRITE (DUMMY LOAD ONLY)</strong>
        <div style="color:var(--text-secondary);margin-top:2px;">
          Verify physical LOTO &amp; dummy load isolation before <strong>SELECT</strong>. <code>MTR-*</code>, <code>INC-*</code>, <code>TX-*</code>, <code>PV-*</code>, <code>INV-*</code>, <code>SNS-*</code>, <code>BESS-*</code> remain permanently <code>READ_ONLY</code>.
        </div>
      </div>
    `;
  }
  const reasonCode = isViewer
    ? 'RBAC_VIEWER_READ_ONLY'
    : (mode === 'OFF' || mode === 'LOCKED' || mode === 'SIM_ONLY' || mode === 'LOCKED_SIM_ONLY')
      ? 'LOCKED_SIM_ONLY'
      : 'BENCH_READ_ONLY';
  const reasonMsg = isViewer
    ? 'Current UI role is Viewer (read-only). Publisher or Engineer role is required for Team 1B SBO writes.'
    : reasonCode === 'LOCKED_SIM_ONLY'
      ? 'Server is in LOCKED_SIM_ONLY mode. Launch START-TEAM1B-BENCH-WRITE-4715.cmd and verify dummy load LOTO before SBO write.'
      : 'Server is in BENCH_READ_ONLY mode (Team 1A). Launch START-TEAM1B-BENCH-WRITE-4715.cmd and verify dummy load LOTO to enable supervised SBO write.';
  return `
    <div style="border:1px solid var(--status-warn-border);background:var(--status-warn-bg);padding:7px 9px;font-size:10.5px;line-height:1.45;">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span class="chip warn">${esc(reasonCode)}</span>
        <strong style="color:var(--status-warn);">SBO Write Controls Locked (writeEnabled = false)</strong>
      </div>
      <div style="color:var(--text-secondary);margin-top:3px;">${esc(reasonMsg)}</div>
    </div>
  `;
}

function renderReadOutHtml(res, esc) {
  if (!res) {
    return '<div style="font-size:10.5px;color:var(--text-muted);">Run <strong>TCP Ping (0 Bytes)</strong> or <strong>Read Now (0 Writes)</strong> to execute a Team 1A read-only hardware probe (or select <code>Omron FINS</code> to verify <code>400 LICENSE_BANNED_GPLV2</code>).</div>';
  }
  if (!res.ok) {
    const status = res.status || res.httpStatus || 'ERR';
    const code = res.code || 'PROBE_FAILED';
    const msg = res.error || res.message || 'Hardware probe rejected or failed.';
    return `
      <div class="ngx-error-banner" role="alert" style="font-size:10.5px;">
        <strong>PROBE BLOCKED / FAILED (${esc(String(status))} · ${esc(code)}):</strong> ${esc(msg)}
        ${res.txHex ? `<div class="num" style="margin-top:3px;font-size:10px;color:var(--text-secondary);">TX: <code>${esc(res.txHex)}</code></div>` : ''}
        <div class="num" style="margin-top:2px;font-size:10px;color:var(--text-secondary);">physicalDeviceIO: <code>${esc(String(res.physicalDeviceIO ?? false))}</code> · plcWritesSent: <code>${esc(String(res.plcWritesSent ?? 0))}</code></div>
      </div>
    `;
  }
  if (res.kind === 'ping') {
    return `
      <div style="border:1px solid var(--status-ok-border);background:var(--status-ok-bg);padding:7px 9px;font-size:10.5px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
          <span class="chip ok">TCP PING REACHABLE</span>
          <span class="chip cyan num">${esc(res.host || '')}:${esc(String(res.port ?? ''))}</span>
          <span class="chip num">RTT: ${esc(String(res.rttMs ?? '—'))} ms</span>
          <span class="chip ok num">0 Bytes · plcWritesSent: ${esc(String(res.plcWritesSent ?? 0))}</span>
        </div>
        <div class="num" style="color:var(--text-secondary);font-size:10px;">physicalDeviceIO: <strong>${esc(String(res.physicalDeviceIO ?? true))}</strong> · bytesSent: <strong>${esc(String(res.bytesSent ?? 0))}</strong></div>
      </div>
    `;
  }
  const quality = String(res.quality || 'GOOD').toUpperCase();
  const qCls = quality === 'GOOD' ? 'ok' : (quality === 'BAD' || quality === 'ERROR') ? 'crit' : 'warn';
  const engVal = res.engValue ?? res.decodedValue ?? res.value ?? '—';
  const rawArr = res.rawWords ?? res.rawRegisters ?? res.registers ?? res.rawCoils ?? res.coils ?? res.raw ?? null;
  const rawStr = Array.isArray(rawArr) ? JSON.stringify(rawArr) : (rawArr !== null && rawArr !== undefined ? String(rawArr) : '—');
  const txHex = res.txHex || res.tx_hex || '—';
  const rxHex = res.rxHex || res.rx_hex || '—';
  const rttMs = res.rttMs ?? res.rtt_ms ?? '—';
  const writes = res.plcWritesSent ?? res.writesSent ?? 0;
  return `
    <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-input);padding:7px 9px;font-size:10.5px;">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
        <span class="chip ${qCls}">QUALITY: ${esc(quality)}</span>
        <span class="chip cyan num">Value: ${esc(String(engVal))}${res.unit ? ' ' + esc(res.unit) : ''}</span>
        <span class="chip num">RTT: ${esc(String(rttMs))} ms</span>
        <span class="chip ok num">plcWritesSent: ${esc(String(writes))}</span>
      </div>
      <div class="kv-table" style="margin:0;">
        <div class="kv-item"><span class="k">Decoded Engineering Value</span><span class="v num" style="color:var(--flow-cyan);"><strong>${esc(String(engVal))}</strong></span></div>
        <div class="kv-item"><span class="k">Raw Registers / Coils</span><span class="v num"><code>${esc(rawStr)}</code></span></div>
        <div class="kv-item"><span class="k">TX Hex</span><span class="v num"><code>${esc(txHex)}</code></span></div>
        <div class="kv-item"><span class="k">RX Hex</span><span class="v num"><code>${esc(rxHex)}</code></span></div>
        <div class="kv-item"><span class="k">physicalDeviceIO / plcWritesSent</span><span class="v num">${esc(String(res.physicalDeviceIO ?? true))} / ${esc(String(writes))}</span></div>
      </div>
    </div>
  `;
}

function renderWriteOutHtml(ui, esc) {
  const sbo = ui.sbo;
  const last = ui.lastWrite;
  const parts = [];

  if (sbo && sbo.token) {
    const expStr = sbo.expiresAtMs ? new Date(sbo.expiresAtMs).toISOString().slice(11, 19) + 'Z' : (sbo.expiresAt || 'Pending');
    parts.push(`
      <div style="border:1px solid var(--status-warn-border);background:var(--status-warn-bg);padding:7px 9px;font-size:10.5px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
          <span class="chip warn">SBO SELECT ARMED</span>
          <span class="chip num">Token: ${esc(sbo.token)}</span>
          <span class="chip num">Expires: ${esc(String(expStr))}</span>
        </div>
        <div class="kv-table" style="margin:0;">
          <div class="kv-item"><span class="k">txHexPreview</span><span class="v num"><code>${esc(sbo.txHexPreview || '—')}</code></span></div>
          <div class="kv-item"><span class="k">Target</span><span class="v num">${esc(sbo.assetId || '')} · ${esc(sbo.host || '')}:${esc(String(sbo.port ?? ''))} · FC${esc(String(sbo.fc ?? ''))} @ ${esc(String(sbo.address ?? ''))}</span></div>
        </div>
      </div>
    `);
  }

  if (last) {
    if (!last.ok) {
      parts.push(`
        <div class="ngx-error-banner" role="alert" style="font-size:10.5px;">
          <strong>SBO ${esc(last.phase || 'WRITE')} REJECTED (${esc(String(last.status || 'ERR'))} · ${esc(last.code || 'REJECTED')}):</strong> ${esc(last.error || last.message || 'Write rejected by safety gate.')}
        </div>
      `);
    } else if (last.phase === 'ABORT') {
      parts.push(`
        <div style="border:1px solid var(--border-subtle);background:var(--bg-input);padding:6px 9px;font-size:10.5px;color:var(--text-secondary);">
          <span class="chip warn">SBO ABORTED</span> Active SBO token cleared safely (0 PDU written).
        </div>
      `);
    } else if (last.phase === 'OPERATE') {
      const rbMatch = last.readbackMatches === true;
      parts.push(`
        <div style="border:1px solid ${rbMatch ? 'var(--status-ok-border)' : 'var(--status-warn-border)'};background:${rbMatch ? 'var(--status-ok-bg)' : 'var(--status-warn-bg)'};padding:7px 9px;font-size:10.5px;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="chip ${rbMatch ? 'ok' : 'warn'}">OPERATE COMPLETE · readbackMatches=${esc(String(last.readbackMatches ?? '—'))}</span>
            <span class="chip num">RTT: ${esc(String(last.rttMs ?? '—'))} ms</span>
            <span class="chip crit num">plcWritesSent: ${esc(String(last.plcWritesSent ?? 1))}</span>
          </div>
          <div class="kv-table" style="margin:0;">
            <div class="kv-item"><span class="k">Operate TX Hex</span><span class="v num"><code>${esc(last.txHex || '—')}</code></span></div>
            <div class="kv-item"><span class="k">Operate RX Hex</span><span class="v num"><code>${esc(last.rxHex || '—')}</code></span></div>
            <div class="kv-item"><span class="k">Readback Value</span><span class="v num"><strong>${esc(String(last.readbackValue ?? last.readback ?? '—'))}</strong> (Matches: ${esc(String(last.readbackMatches ?? '—'))})</span></div>
          </div>
        </div>
      `);
    }
  }

  if (!parts.length) {
    return '<div style="font-size:10.5px;color:var(--text-muted);">Two-phase SBO required: click <strong>1. SELECT (Preview TX Hex)</strong> with <code>CONFIRM BENCH WRITE</code> before <strong>2. OPERATE</strong> becomes enabled.</div>';
  }
  return parts.join('');
}

function renderWireLogRowsHtml(entries, esc) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:10px;">No hardware bench wire capture frames recorded yet.</td></tr>';
  }
  return entries.map((e) => {
    const rawTs = e.ts || e.timestamp || e.time || '';
    const timeStr = typeof rawTs === 'number'
      ? new Date(rawTs).toISOString().slice(11, 23)
      : (String(rawTs).includes('T') ? String(rawTs).slice(11, 23) : String(rawTs || '—'));
    const type = e.type || e.action || e.op || 'PROBE';
    const target = e.host ? `${e.host}:${e.port ?? ''}` : (e.endpointId || '—');
    const fcAddr = e.fc !== undefined ? `FC${e.fc} @ ${e.address ?? e.addr ?? 0}` : (e.pointName || '—');
    const q = String(e.quality || (e.ok === false ? 'BAD' : 'GOOD')).toUpperCase();
    const qCls = q === 'GOOD' ? 'ok' : (q === 'BAD' || q === 'BLOCKED' || q === 'ERROR') ? 'crit' : 'warn';
    const valErr = e.error ? `${e.code ? e.code + ': ' : ''}${e.error}` : (e.engValue ?? e.decodedValue ?? e.value ?? '—');
    const tx = e.txHex || e.tx_hex || '';
    const rx = e.rxHex || e.rx_hex || '';
    const snippet = [tx ? `TX:${tx.slice(0, 22)}${tx.length > 22 ? '…' : ''}` : '', rx ? `RX:${rx.slice(0, 22)}${rx.length > 22 ? '…' : ''}` : ''].filter(Boolean).join(' ') || '—';
    const fullHex = [tx ? `TX: ${tx}` : '', rx ? `RX: ${rx}` : ''].filter(Boolean).join(' | ');
    const writes = e.plcWritesSent ?? e.writes ?? 0;
    return `
      <tr>
        <td class="num" style="white-space:nowrap;">${esc(timeStr)}</td>
        <td><span class="chip ${type.includes('WRITE') || type === 'OPERATE' ? 'crit' : 'cyan'}">${esc(type)}</span></td>
        <td class="num">${esc(target)}</td>
        <td class="num">${esc(fcAddr)}</td>
        <td><span class="chip ${qCls}">${esc(q)}</span></td>
        <td class="num" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(String(valErr))}">${esc(String(valErr))}</td>
        <td class="num" style="font-size:9.5px;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(fullHex)}"><code>${esc(snippet)}</code></td>
        <td class="num"><span class="chip ${Number(writes) > 0 ? 'warn' : 'ok'}">${esc(String(writes))}</span></td>
      </tr>
    `;
  }).join('');
}

function decodePacFloat32BE(words, wordIdx) {
  if (!Array.isArray(words) || wordIdx < 0 || wordIdx + 1 >= words.length) return null;
  const hi = Number(words[wordIdx]) & 0xffff;
  const lo = Number(words[wordIdx + 1]) & 0xffff;
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint16(0, hi, false);
  view.setUint16(2, lo, false);
  const val = view.getFloat32(0, false);
  return Number.isFinite(val) ? val : null;
}

function fmtMeterNum(val, digits = 2, unit = '', fallback = '—') {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback;
  const formatted = val.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return unit ? `${formatted} ${unit}` : formatted;
}

function renderPac3200LiveBodyHtml(meterLive, esc) {
  if (meterLive?.lastError) {
    return `
      <div class="ngx-error-banner" role="alert" style="font-size:10.5px;">
        <strong>LIVE METER READ FAILED:</strong> ${esc(meterLive.lastError)}
      </div>
    `;
  }
  const snap = meterLive?.lastSnapshot;
  if (!snap) {
    return `
      <div style="font-size:10.5px;color:var(--text-secondary);padding:6px 2px;">
        Click <strong>Read All Parameters Now</strong> or <strong>Start Real-Time Monitor</strong> to read all Siemens SENTRON PAC3200 values simultaneously (Voltages L-N / L-L, Currents, Power, Frequency, Power Factor, Energy kWh) using Panel A&apos;s Host IP &amp; Port (<code>0 writes</code>).
      </div>
    `;
  }
  const m = snap.metrics || {};
  const cardStyle = 'border:1px solid var(--border-hairline);background:var(--bg-input);padding:7px 9px;';
  const headStyle = 'font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--flow-cyan);margin-bottom:4px;';
  const row = (label, valStr, highlight = false) => `
    <div class="kv-item" style="padding:2px 0;">
      <span class="k" style="font-size:10.5px;">${esc(label)}</span>
      <span class="v num" style="font-size:11px;${highlight ? 'color:var(--flow-cyan);font-weight:700;' : ''}">${esc(valStr)}</span>
    </div>
  `;
  const pfStr = (v) => (v === null ? '— (No Load)' : fmtMeterNum(v, 3));
  const powerKw = m.pTot !== null && m.pTot !== undefined ? m.pTot / 1000 : null;
  const apparentKva = m.sTot !== null && m.sTot !== undefined ? m.sTot / 1000 : null;
  const reactiveKvar = m.qTot !== null && m.qTot !== undefined ? m.qTot / 1000 : null;

  return `
    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
      <span class="chip ok">QUALITY: GOOD</span>
      <span class="chip cyan num">${esc(snap.host)}:${esc(String(snap.port))} · Unit ${esc(String(snap.unitId))}</span>
      <span class="chip num">Updated: ${esc(snap.updatedLocal)}</span>
      <span class="chip num">RTT: ${esc(String(snap.rttMs))} ms</span>
      <span class="chip ok num">plcWritesSent: 0 · 2 FC03 Frames</span>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;">
      <div style="${cardStyle}">
        <div style="${headStyle}">Phase Voltage (L-N)</div>
        <div class="kv-table" style="margin:0;">
          ${row('Voltage L1-N', fmtMeterNum(m.vL1N, 2, 'V'), true)}
          ${row('Voltage L2-N', fmtMeterNum(m.vL2N, 2, 'V'), true)}
          ${row('Voltage L3-N', fmtMeterNum(m.vL3N, 2, 'V'), true)}
          ${row('Avg Voltage L-N', fmtMeterNum(m.vAvgLN, 2, 'V'))}
        </div>
      </div>
      <div style="${cardStyle}">
        <div style="${headStyle}">Line Voltage (L-L)</div>
        <div class="kv-table" style="margin:0;">
          ${row('Voltage L1-L2', fmtMeterNum(m.vL1L2, 2, 'V'), true)}
          ${row('Voltage L2-L3', fmtMeterNum(m.vL2L3, 2, 'V'), true)}
          ${row('Voltage L3-L1', fmtMeterNum(m.vL3L1, 2, 'V'), true)}
          ${row('Avg Voltage L-L', fmtMeterNum(m.vAvgLL, 2, 'V'))}
        </div>
      </div>
      <div style="${cardStyle}">
        <div style="${headStyle}">Current (A)</div>
        <div class="kv-table" style="margin:0;">
          ${row('Current L1', fmtMeterNum(m.iL1, 3, 'A'), true)}
          ${row('Current L2', fmtMeterNum(m.iL2, 3, 'A'), true)}
          ${row('Current L3', fmtMeterNum(m.iL3, 3, 'A'), true)}
          ${row('Avg Current', fmtMeterNum(m.iAvg, 3, 'A'))}
        </div>
      </div>
      <div style="${cardStyle}">
        <div style="${headStyle}">Power &amp; Frequency</div>
        <div class="kv-table" style="margin:0;">
          ${row('Frequency', fmtMeterNum(m.freq, 2, 'Hz'), true)}
          ${row('Total Active Power', powerKw !== null ? `${fmtMeterNum(powerKw, 3, 'kW')} (${fmtMeterNum(m.pTot, 1, 'W')})` : '—', true)}
          ${row('Total Apparent Power', apparentKva !== null ? fmtMeterNum(apparentKva, 3, 'kVA') : '—')}
          ${row('Total Reactive Power', reactiveKvar !== null ? fmtMeterNum(reactiveKvar, 3, 'kvar') : '—')}
          ${row('Total Power Factor', pfStr(m.pfTot))}
        </div>
      </div>
      <div style="${cardStyle}">
        <div style="${headStyle}">Per-Phase Active Power</div>
        <div class="kv-table" style="margin:0;">
          ${row('Active Power L1', fmtMeterNum(m.pL1, 1, 'W'))}
          ${row('Active Power L2', fmtMeterNum(m.pL2, 1, 'W'))}
          ${row('Active Power L3', fmtMeterNum(m.pL3, 1, 'W'))}
          ${row('PF L1 / L2 / L3', `${pfStr(m.pfL1)} / ${pfStr(m.pfL2)} / ${pfStr(m.pfL3)}`)}
        </div>
      </div>
      <div style="${cardStyle}">
        <div style="${headStyle}">Energy Counters (PAC3200)</div>
        <div class="kv-table" style="margin:0;">
          ${row('Active Import T1', fmtMeterNum(m.eImpT1Kwh, 2, 'kWh'), true)}
          ${row('Active Import T2', fmtMeterNum(m.eImpT2Kwh, 2, 'kWh'))}
          ${row('Active Export T1', fmtMeterNum(m.eExpT1Kwh, 3, 'kWh'))}
          ${row('Reactive Import T1', fmtMeterNum(m.qImpT1Kvarh, 2, 'kvarh'))}
        </div>
      </div>
    </div>
  `;
}

export function renderBenchConsoleHtml(state, isViewer, escHtml) {
  const esc = typeof escHtml === 'function' ? escHtml : fallbackEscHtml;
  const ui = getBenchUi(state);
  const benchStatus = normalizeBenchStatus(state.benchStatus);
  const chip = getModeChipMeta(benchStatus);
  const writeEnabled = Boolean(benchStatus?.writeEnabled) && !isViewer;
  const hasSboToken = Boolean(ui.sbo?.token);
  const isKit = ui.probe.protocol === 'kit_registry';

  return `
    <div class="panel card" id="benchConsoleCard" style="border-color:var(--flow-cyan-border);background:var(--bg-panel);">
      <div class="panel-head" style="gap:8px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="pane-title">2B. Physical Hardware Bench Console (Team 1A Read-Only &amp; Team 1B Supervised SBO Write)</span>
          <span class="chip ${chip.cls}" id="benchModeChip">${esc(chip.text)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn sm" id="benchReloadAuthBtn">Reload Auth</button>
          <span style="font-size:10px;color:var(--text-secondary);" title="See handoff/TASK-SHEET-TEAM1A-PHYSICAL-READ-BENCH.md &amp; TASK-SHEET-TEAM1B-SUPERVISED-PHYSICAL-WRITE-BENCH.md">
            Docs: <code>handoff/TASK-SHEET-TEAM1A/1B*.md</code>
          </span>
        </div>
      </div>

      <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
        <div id="benchLockBanner">
          ${renderLockBannerHtml(benchStatus, esc)}
        </div>

        <!-- Inline Non-Blocking Receipt Metadata Inputs (avoids window.prompt) -->
        <div style="border:1px solid var(--border-hairline);background:var(--bg-elevated);padding:7px 9px;display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px;">
          <div>
            <label for="benchTesterName" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Tester Name (Receipt)</label>
            <input class="input" id="benchTesterName" type="text" value="${esc(ui.testerName)}" placeholder="Engineer / Team 1A-1B" />
          </div>
          <div>
            <label for="benchDeviceModel" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Device Model</label>
            <input class="input" id="benchDeviceModel" type="text" value="${esc(ui.deviceModel)}" placeholder="e.g. Schneider PM5320 / Siemens S7" />
          </div>
          <div>
            <label for="benchDeviceFw" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Device Firmware</label>
            <input class="input num" id="benchDeviceFw" type="text" value="${esc(ui.deviceFw)}" placeholder="e.g. v2.4.1" />
          </div>
          <div>
            <label for="benchRefVal" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Physical Reference Reading</label>
            <input class="input num" id="benchRefVal" type="text" value="${esc(ui.refVal)}" placeholder="Clamp meter / HMI ref value" />
          </div>
        </div>

        <div class="grid-2" style="margin-bottom:0;align-items:start;">
          <!-- PANEL A: Team 1A Real PLC / Meter Read-Only Probe (0 Writes) -->
          <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:9px;display:flex;flex-direction:column;gap:7px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;color:var(--flow-cyan);">Panel A — Team 1A Real PLC / Meter Read-Only Probe (0 Writes)</strong>
              <span class="chip cyan">FC01–FC04 · 0 Writes</span>
            </div>

            <div class="comm-grid">
              <div style="grid-column:span 2;">
                <label for="benchProto" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Protocol</label>
                <select class="tb-select" id="benchProto" style="width:100%;max-width:none;">
                  <option value="modbus_tcp" ${ui.probe.protocol === 'modbus_tcp' ? 'selected' : ''}>Modbus TCP FC01-FC04</option>
                  <option value="kit_registry" ${ui.probe.protocol === 'kit_registry' ? 'selected' : ''}>Part 2 Kit v1.79.0 Registry Endpoint</option>
                  <option value="fins" ${ui.probe.protocol === 'fins' ? 'selected' : ''}>Omron FINS [GPLv2 BANNED - Test 400 Block]</option>
                </select>
              </div>
              <div>
                <label for="benchHost" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Host IP</label>
                <input class="input num" id="benchHost" type="text" value="${esc(ui.probe.host)}" placeholder="192.168.1.10" />
              </div>
              <div>
                <label for="benchPort" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">TCP Port</label>
                <input class="input num" id="benchPort" type="number" value="${esc(ui.probe.port)}" placeholder="502" />
              </div>
              <div>
                <label for="benchUnitId" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Unit / Slave ID</label>
                <input class="input num" id="benchUnitId" type="number" value="${esc(ui.probe.unitId)}" placeholder="1" />
              </div>
              <div>
                <label for="benchFc" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Function Code</label>
                <select class="tb-select" id="benchFc" style="width:100%;max-width:none;">
                  <option value="3" ${ui.probe.fc === '3' ? 'selected' : ''}>3 — FC03 Holding Reg</option>
                  <option value="4" ${ui.probe.fc === '4' ? 'selected' : ''}>4 — FC04 Input Reg</option>
                  <option value="1" ${ui.probe.fc === '1' ? 'selected' : ''}>1 — FC01 Coils</option>
                  <option value="2" ${ui.probe.fc === '2' ? 'selected' : ''}>2 — FC02 Discrete Inputs</option>
                </select>
              </div>
              <div>
                <label for="benchAddr" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Address</label>
                <input class="input num" id="benchAddr" type="number" value="${esc(ui.probe.addr)}" placeholder="0" />
              </div>
              <div style="display:flex;align-items:flex-end;padding-bottom:4px;">
                <label style="display:flex;align-items:center;gap:5px;font-size:10.5px;cursor:pointer;color:var(--text-secondary);">
                  <input type="checkbox" id="benchModicon" ${ui.probe.modicon ? 'checked' : ''} />
                  Modicon 1-based
                </label>
              </div>
              <div>
                <label for="benchCount" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Count</label>
                <input class="input num" id="benchCount" type="number" value="${esc(ui.probe.count)}" placeholder="2" />
              </div>
              <div>
                <label for="benchDataType" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Data Type</label>
                <select class="tb-select" id="benchDataType" style="width:100%;max-width:none;">
                  ${['uint16', 'int16', 'uint32', 'int32', 'float32', 'bool'].map((dt) => `<option value="${dt}" ${ui.probe.dataType === dt ? 'selected' : ''}>${dt}</option>`).join('')}
                </select>
              </div>
              <div>
                <label for="benchWordOrder" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Word Order</label>
                <select class="tb-select" id="benchWordOrder" style="width:100%;max-width:none;">
                  ${['ABCD', 'CDAB', 'BADC', 'DCBA'].map((wo) => `<option value="${wo}" ${ui.probe.wordOrder === wo ? 'selected' : ''}>${wo}</option>`).join('')}
                </select>
              </div>
              <div>
                <label for="benchScale" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Scale</label>
                <input class="input num" id="benchScale" type="number" step="any" value="${esc(ui.probe.scale)}" placeholder="1" />
              </div>
              <div>
                <label for="benchOffset" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Offset</label>
                <input class="input num" id="benchOffset" type="number" step="any" value="${esc(ui.probe.offset)}" placeholder="0" />
              </div>
              <div>
                <label for="benchTimeout" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Timeout (ms)</label>
                <input class="input num" id="benchTimeout" type="number" value="${esc(ui.probe.timeout)}" placeholder="4000" />
              </div>
            </div>

            <div id="benchKitFields" style="display:${isKit ? 'grid' : 'none'};grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:6px;border-top:1px solid var(--border-hairline);padding-top:6px;">
              <div>
                <label for="benchKitEndpointId" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Kit Endpoint ID</label>
                <input class="input num" id="benchKitEndpointId" type="text" value="${esc(ui.probe.kitEndpointId)}" placeholder="ep-pm5320-01" />
              </div>
              <div>
                <label for="benchKitPointName" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Kit Point Name</label>
                <input class="input num" id="benchKitPointName" type="text" value="${esc(ui.probe.kitPointName)}" placeholder="total_active_power_kw" />
              </div>
              <div>
                <label for="benchKitRegistryPath" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Registry Path (blank = server default)</label>
                <input class="input num" id="benchKitRegistryPath" type="text" value="${esc(ui.probe.kitRegistryPath)}" placeholder="bench-config/kit-endpoints-example.json" />
              </div>
            </div>

            <div style="display:flex;gap:5px;flex-wrap:wrap;border-top:1px solid var(--border-hairline);padding-top:6px;">
              <button type="button" class="btn sm" id="benchPingBtn">TCP Ping (0 Bytes)</button>
              <button type="button" class="btn sm primary" id="benchReadBtn">Read Now (0 Writes)</button>
              <button type="button" class="btn sm ${ui.polling ? 'ok' : ''}" id="benchPollBtn">${ui.polling ? 'Auto-Poll 2s: ON' : 'Auto-Poll 2s: OFF'}</button>
              <button type="button" class="btn sm" id="benchExport1aBtn">Export Team 1A Receipt (.json)</button>
            </div>

            <div id="benchReadOut">
              ${renderReadOutHtml(ui.lastRead, esc)}
            </div>
          </div>

          <!-- PANEL B: Team 1B Supervised 2-Phase SBO Write (Dummy Load Only) -->
          <div style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:9px;display:flex;flex-direction:column;gap:7px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;color:${writeEnabled ? 'var(--alarm-crit)' : 'var(--text-primary)'};">Panel B — Team 1B Supervised 2-Phase SBO Write (Dummy Load Only)</strong>
              <span class="chip ${writeEnabled ? 'crit' : 'warn'}">${writeEnabled ? 'SBO ARMED' : 'SBO LOCKED'}</span>
            </div>

            <div id="benchWriteLockBanner">
              ${renderWriteLockBannerHtml(benchStatus, isViewer, esc)}
            </div>

            <div class="comm-grid">
              <div>
                <label for="benchWrAsset" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Target Asset ID</label>
                <input class="input num" id="benchWrAsset" type="text" value="${esc(ui.write.assetId)}" placeholder="PLC-BENCH-01" />
              </div>
              <div>
                <label for="benchWrHost" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Host IP</label>
                <input class="input num" id="benchWrHost" type="text" value="${esc(ui.write.host)}" placeholder="192.168.1.50" />
              </div>
              <div>
                <label for="benchWrPort" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">TCP Port</label>
                <input class="input num" id="benchWrPort" type="number" value="${esc(ui.write.port)}" placeholder="502" />
              </div>
              <div>
                <label for="benchWrUnitId" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Unit / Slave ID</label>
                <input class="input num" id="benchWrUnitId" type="number" value="${esc(ui.write.unitId)}" placeholder="1" />
              </div>
              <div>
                <label for="benchWrFc" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Write Function</label>
                <select class="tb-select" id="benchWrFc" style="width:100%;max-width:none;">
                  <option value="6" ${ui.write.fc === '6' ? 'selected' : ''}>6 — FC06 Single Reg</option>
                  <option value="5" ${ui.write.fc === '5' ? 'selected' : ''}>5 — FC05 Single Coil</option>
                  <option value="16" ${ui.write.fc === '16' ? 'selected' : ''}>16 — FC16 Multiple Regs</option>
                </select>
              </div>
              <div>
                <label for="benchWrAddr" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Address</label>
                <input class="input num" id="benchWrAddr" type="number" value="${esc(ui.write.addr)}" placeholder="0" />
              </div>
              <div>
                <label for="benchWrType" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Data Type</label>
                <select class="tb-select" id="benchWrType" style="width:100%;max-width:none;">
                  ${['uint16', 'int16', 'uint32', 'int32', 'float32', 'bool'].map((dt) => `<option value="${dt}" ${ui.write.dataType === dt ? 'selected' : ''}>${dt}</option>`).join('')}
                </select>
              </div>
              <div>
                <label for="benchWrOrder" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Word Order</label>
                <select class="tb-select" id="benchWrOrder" style="width:100%;max-width:none;">
                  ${['ABCD', 'CDAB', 'BADC', 'DCBA'].map((wo) => `<option value="${wo}" ${ui.write.wordOrder === wo ? 'selected' : ''}>${wo}</option>`).join('')}
                </select>
              </div>
              <div>
                <label for="benchWrScale" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Scale</label>
                <input class="input num" id="benchWrScale" type="number" step="any" value="${esc(ui.write.scale)}" placeholder="1" />
              </div>
              <div>
                <label for="benchWrOffset" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Offset</label>
                <input class="input num" id="benchWrOffset" type="number" step="any" value="${esc(ui.write.offset)}" placeholder="0" />
              </div>
              <div>
                <label for="benchWrVal" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Write Value</label>
                <input class="input num" id="benchWrVal" type="text" value="${esc(ui.write.value)}" placeholder="18" />
              </div>
              <div>
                <label for="benchWrConfirm" style="display:block;font-size:9.5px;color:var(--text-secondary);margin-bottom:2px;">Confirmation Phrase</label>
                <input class="input num" id="benchWrConfirm" type="text" value="${esc(ui.write.confirmPhrase)}" placeholder="CONFIRM BENCH WRITE" />
              </div>
            </div>

            <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;border-top:1px solid var(--border-hairline);padding-top:6px;">
              <button type="button" class="btn sm warn" id="benchWrSelectBtn" ${!writeEnabled ? 'disabled' : ''}>1. SELECT (Preview TX Hex)</button>
              <button type="button" class="btn sm crit" id="benchWrOperateBtn" ${(!writeEnabled || !hasSboToken) ? 'disabled' : ''}>2. OPERATE (1 PDU + Readback)</button>
              <button type="button" class="btn sm" id="benchWrAbortBtn" ${(!writeEnabled || !hasSboToken) ? 'disabled' : ''}>ABORT</button>
              <button type="button" class="btn sm" id="benchExport1bBtn">Export Team 1B Receipt (.json)</button>
            </div>
            <div style="font-size:10px;color:var(--text-secondary);">
              RBAC Note: <code>publisher</code> or <code>engineer</code> role is required (Viewer role is blocked). Only dummy-load test assets are permitted.
            </div>

            <div id="benchWrOut">
              ${renderWriteOutHtml(ui, esc)}
            </div>
          </div>
        </div>

        <!-- PANEL D: Live Multi-Parameter Energy Meter Monitor (Siemens SENTRON PAC3200) -->
        <div style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:9px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:11.5px;color:var(--flow-cyan);">Live Energy Meter Monitor — Siemens SENTRON PAC3200 (All Parameters Real-Time)</strong>
              <span class="chip cyan">FC03 Bulk · 0 Writes</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <label for="benchPacInterval" style="font-size:10px;color:var(--text-secondary);">Interval:</label>
              <select class="tb-select" id="benchPacInterval" style="width:auto;min-width:68px;">
                <option value="1000" ${Number(ui.meterLive.intervalMs) === 1000 ? 'selected' : ''}>1s</option>
                <option value="2000" ${Number(ui.meterLive.intervalMs) === 2000 ? 'selected' : ''}>2s</option>
                <option value="5000" ${Number(ui.meterLive.intervalMs) === 5000 ? 'selected' : ''}>5s</option>
              </select>
              <button type="button" class="btn sm primary" id="benchPacReadAllBtn">Read All Parameters Now</button>
              <button type="button" class="btn sm ${ui.meterLive.polling ? 'ok' : ''}" id="benchPacLiveBtn">${ui.meterLive.polling ? `Live Monitor: ON (${Math.round((Number(ui.meterLive.intervalMs) || 1000) / 1000)}s)` : 'Start Real-Time Monitor'}</button>
            </div>
          </div>
          <div id="benchPacLiveBody">
            ${renderPac3200LiveBodyHtml(ui.meterLive, esc)}
          </div>
        </div>

        <!-- PANEL C: Wire Capture Log (JSONL) -->
        <div style="border:1px solid var(--border-hairline);background:var(--bg-elevated);padding:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
            <strong style="font-size:11px;">Panel C — Wire Capture Log (JSONL)</strong>
            <div style="display:flex;gap:6px;align-items:center;">
              <span class="chip cyan num" id="benchWireLogCount">${Array.isArray(ui.wireLog) ? ui.wireLog.length : 0} Frames</span>
              <button type="button" class="btn sm" id="benchRefreshLogBtn">Refresh Wire Log</button>
            </div>
          </div>
          <div class="table-wrap" style="max-height:190px;overflow:auto;border:1px solid var(--border-hairline);">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Type</th>
                  <th>Host:Port</th>
                  <th>FC / Addr</th>
                  <th>Quality</th>
                  <th>Value / Error</th>
                  <th>TX / RX Hex</th>
                  <th>Writes</th>
                </tr>
              </thead>
              <tbody id="benchWireLogBody">
                ${renderWireLogRowsHtml(ui.wireLog, esc)}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

let activeBenchPollTimer = null;
let activePacPollTimer = null;

export function wireBenchConsoleEvents(pane, { state, isViewer, escHtml, showToast, logAudit, onStatusLoaded } = {}) {
  if (!pane) return;
  const esc = typeof escHtml === 'function' ? escHtml : fallbackEscHtml;
  const toast = typeof showToast === 'function' ? showToast : () => {};
  const audit = typeof logAudit === 'function' ? logAudit : () => {};
  const ui = getBenchUi(state);

  if (activeBenchPollTimer) {
    clearInterval(activeBenchPollTimer);
    activeBenchPollTimer = null;
  }
  if (activePacPollTimer) {
    clearInterval(activePacPollTimer);
    activePacPollTimer = null;
  }
  ui.meterLive.polling = false;
  ui.meterLive.pollBusy = false;

  const benchFetch = async (url, options = {}) => {
    const headers = {
      ...(options.headers || {}),
      'x-ngx-role': state.role || 'publisher',
    };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(url, {
      ...options,
      credentials: 'same-origin',
      headers,
    });
    const text = await resp.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: text || `HTTP ${resp.status}` };
    }
    if (!resp.ok && data.ok === undefined) {
      data.ok = false;
    }
    if (data.status === undefined) {
      data.status = resp.status;
    }
    data.httpStatus = resp.status;
    return data;
  };

  const syncMetadataInputsToState = () => {
    const v = (id) => pane.querySelector(id)?.value ?? '';
    ui.testerName = v('#benchTesterName');
    ui.deviceModel = v('#benchDeviceModel');
    ui.deviceFw = v('#benchDeviceFw');
    ui.refVal = v('#benchRefVal');
  };

  const syncProbeInputsToState = () => {
    const v = (id) => pane.querySelector(id)?.value ?? '';
    ui.probe.protocol = v('#benchProto') || ui.probe.protocol;
    ui.probe.host = v('#benchHost');
    ui.probe.port = v('#benchPort');
    ui.probe.unitId = v('#benchUnitId');
    ui.probe.fc = v('#benchFc') || ui.probe.fc;
    ui.probe.addr = v('#benchAddr');
    ui.probe.modicon = Boolean(pane.querySelector('#benchModicon')?.checked);
    ui.probe.count = v('#benchCount');
    ui.probe.dataType = v('#benchDataType') || ui.probe.dataType;
    ui.probe.wordOrder = v('#benchWordOrder') || ui.probe.wordOrder;
    ui.probe.scale = v('#benchScale');
    ui.probe.offset = v('#benchOffset');
    ui.probe.timeout = v('#benchTimeout');
    ui.probe.kitEndpointId = v('#benchKitEndpointId');
    ui.probe.kitPointName = v('#benchKitPointName');
    ui.probe.kitRegistryPath = v('#benchKitRegistryPath');
  };

  const syncWriteInputsToState = () => {
    const v = (id) => pane.querySelector(id)?.value ?? '';
    ui.write.assetId = v('#benchWrAsset');
    ui.write.host = v('#benchWrHost');
    ui.write.port = v('#benchWrPort');
    ui.write.unitId = v('#benchWrUnitId');
    ui.write.fc = v('#benchWrFc') || ui.write.fc;
    ui.write.addr = v('#benchWrAddr');
    ui.write.dataType = v('#benchWrType') || ui.write.dataType;
    ui.write.wordOrder = v('#benchWrOrder') || ui.write.wordOrder;
    ui.write.scale = v('#benchWrScale');
    ui.write.offset = v('#benchWrOffset');
    ui.write.value = v('#benchWrVal');
    ui.write.confirmPhrase = v('#benchWrConfirm');
  };

  const updateWriteButtons = () => {
    const norm = normalizeBenchStatus(state.benchStatus);
    const writeAllowed = Boolean(norm?.writeEnabled) && !isViewer;
    const hasToken = Boolean(ui.sbo?.token);
    const selectBtn = pane.querySelector('#benchWrSelectBtn');
    const operateBtn = pane.querySelector('#benchWrOperateBtn');
    const abortBtn = pane.querySelector('#benchWrAbortBtn');
    if (selectBtn) selectBtn.disabled = !writeAllowed;
    if (operateBtn) operateBtn.disabled = !writeAllowed || !hasToken;
    if (abortBtn) abortBtn.disabled = !writeAllowed || !hasToken;
  };

  const applyStatusToDom = (rawStatus) => {
    const norm = normalizeBenchStatus(rawStatus);
    state.benchStatus = norm;
    const chipMeta = getModeChipMeta(norm);
    const chipEl = pane.querySelector('#benchModeChip');
    if (chipEl) {
      chipEl.className = `chip ${chipMeta.cls}`;
      chipEl.textContent = chipMeta.text;
    }
    const lockEl = pane.querySelector('#benchLockBanner');
    if (lockEl) lockEl.innerHTML = renderLockBannerHtml(norm, esc);
    const wrLockEl = pane.querySelector('#benchWriteLockBanner');
    if (wrLockEl) wrLockEl.innerHTML = renderWriteLockBannerHtml(norm, isViewer, esc);
    updateWriteButtons();
    if (typeof onStatusLoaded === 'function') {
      try {
        onStatusLoaded(norm);
      } catch {
        // Ignore caller callback errors
      }
    }
  };

  const loadBenchStatus = async (announce = false) => {
    try {
      const res = await benchFetch('/api/v1/comm/bench/status', { method: 'GET' });
      if (!document.body.contains(pane)) return;
      if (res && (res.physicalBenchMode || res.mode || res.ok !== false)) {
        applyStatusToDom(res);
        if (announce) toast(`Bench auth reloaded: ${state.benchStatus.physicalBenchMode}`);
      } else {
        const fallback = { physicalBenchMode: 'off', writeEnabled: false, physicalTestStatus: 'physical test pending' };
        applyStatusToDom(fallback);
        if (announce) toast(res?.error || 'Bench auth status unavailable (defaulting to HW LOCKED).');
      }
    } catch (err) {
      if (!document.body.contains(pane)) return;
      applyStatusToDom({ physicalBenchMode: 'off', writeEnabled: false, physicalTestStatus: 'physical test pending' });
      if (announce) toast(`Bench status check failed: ${err?.message || 'network error'}`);
    }
  };

  const loadWireLog = async () => {
    try {
      let res = await benchFetch('/api/v1/comm/bench/wire-log?limit=50', { method: 'GET' });
      if (res?.httpStatus === 404) {
        res = await benchFetch('/api/v1/comm/bench/log?limit=50', { method: 'GET' });
      }
      if (!document.body.contains(pane)) return;
      const entries = Array.isArray(res?.entries)
        ? res.entries
        : Array.isArray(res?.rows)
          ? res.rows
          : Array.isArray(res?.log)
            ? res.log
            : [];
      ui.wireLog = entries;
      const tbody = pane.querySelector('#benchWireLogBody');
      if (tbody) tbody.innerHTML = renderWireLogRowsHtml(entries, esc);
      const cntEl = pane.querySelector('#benchWireLogCount');
      if (cntEl) cntEl.textContent = `${entries.length} Frames`;
    } catch {
      // Non-fatal if wire log route is unavailable in offline/static mode
    }
  };

  const stopAutoPoll = () => {
    ui.polling = false;
    ui.pollBusy = false;
    if (activeBenchPollTimer) {
      clearInterval(activeBenchPollTimer);
      activeBenchPollTimer = null;
    }
    const btn = pane.querySelector('#benchPollBtn');
    if (btn) {
      btn.textContent = 'Auto-Poll 2s: OFF';
      btn.classList.remove('ok');
    }
  };

  const runReadProbe = async (silent = false) => {
    syncProbeInputsToState();
    const p = ui.probe;
    const payload = p.protocol === 'kit_registry'
      ? {
          protocol: 'kit_registry',
          endpointId: p.kitEndpointId.trim(),
          pointName: p.kitPointName.trim(),
          registryPath: p.kitRegistryPath.trim() || undefined,
          timeoutMs: Number(p.timeout) || 4000,
        }
      : {
          protocol: p.protocol,
          host: p.host.trim(),
          port: Number(p.port) || 502,
          unitId: Number(p.unitId) || 1,
          fc: Number(p.fc) || 3,
          address: Number(p.addr) || 0,
          modiconOneBased: Boolean(p.modicon),
          count: Number(p.count) || 2,
          dataType: p.dataType,
          wordOrder: p.wordOrder,
          scale: Number(p.scale) || 1,
          offset: Number(p.offset) || 0,
          timeoutMs: Number(p.timeout) || 4000,
        };

    const res = await benchFetch('/api/v1/comm/bench/read', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!document.body.contains(pane)) return;

    ui.lastRead = { ...res, kind: 'read' };
    const outEl = pane.querySelector('#benchReadOut');
    if (outEl) outEl.innerHTML = renderReadOutHtml(ui.lastRead, esc);

    if (res.ok) {
      if (!silent) toast(`Team 1A Read OK: ${res.engValue ?? res.decodedValue ?? res.value ?? 'GOOD'} (0 writes)`);
      audit('BENCH_READ_OK', `${p.protocol} ${p.host || p.kitEndpointId}`);
    } else {
      if (ui.polling) stopAutoPoll();
      if (!silent) toast(`Read blocked/failed (${res.status || 'ERR'} ${res.code || ''}): ${res.error || 'Rejected'}`);
    }
    loadWireLog();
  };

  // Toggle Kit Registry wrapper
  const protoSel = pane.querySelector('#benchProto');
  const kitFields = pane.querySelector('#benchKitFields');
  protoSel?.addEventListener('change', () => {
    syncProbeInputsToState();
    if (kitFields) {
      kitFields.style.display = protoSel.value === 'kit_registry' ? 'grid' : 'none';
    }
  });

  // Sync input edits into state
  [
    '#benchTesterName', '#benchDeviceModel', '#benchDeviceFw', '#benchRefVal',
  ].forEach((sel) => pane.querySelector(sel)?.addEventListener('input', syncMetadataInputsToState));

  [
    '#benchHost', '#benchPort', '#benchUnitId', '#benchFc', '#benchAddr', '#benchModicon',
    '#benchCount', '#benchDataType', '#benchWordOrder', '#benchScale', '#benchOffset', '#benchTimeout',
    '#benchKitEndpointId', '#benchKitPointName', '#benchKitRegistryPath',
  ].forEach((sel) => {
    const el = pane.querySelector(sel);
    el?.addEventListener('input', syncProbeInputsToState);
    el?.addEventListener('change', syncProbeInputsToState);
  });

  [
    '#benchWrAsset', '#benchWrHost', '#benchWrPort', '#benchWrUnitId', '#benchWrFc', '#benchWrAddr',
    '#benchWrType', '#benchWrOrder', '#benchWrScale', '#benchWrOffset', '#benchWrVal', '#benchWrConfirm',
  ].forEach((sel) => {
    const el = pane.querySelector(sel);
    el?.addEventListener('input', syncWriteInputsToState);
    el?.addEventListener('change', syncWriteInputsToState);
  });

  pane.querySelector('#benchReloadAuthBtn')?.addEventListener('click', () => {
    loadBenchStatus(true);
    loadWireLog();
  });

  pane.querySelector('#benchPingBtn')?.addEventListener('click', async () => {
    syncProbeInputsToState();
    const res = await benchFetch('/api/v1/comm/bench/ping', {
      method: 'POST',
      body: JSON.stringify({
        host: ui.probe.host.trim(),
        port: Number(ui.probe.port) || 502,
        timeoutMs: Number(ui.probe.timeout) || 4000,
      }),
    });
    if (!document.body.contains(pane)) return;
    ui.lastRead = { ...res, kind: 'ping', host: ui.probe.host.trim(), port: Number(ui.probe.port) || 502 };
    const outEl = pane.querySelector('#benchReadOut');
    if (outEl) outEl.innerHTML = renderReadOutHtml(ui.lastRead, esc);
    if (res.ok) {
      toast(`TCP Ping OK (${res.rttMs ?? '—'} ms, 0 bytes written)`);
    } else {
      toast(`TCP Ping blocked/failed (${res.status || 'ERR'}): ${res.error || 'Failed'}`);
    }
    loadWireLog();
  });

  pane.querySelector('#benchReadBtn')?.addEventListener('click', () => {
    runReadProbe(false);
  });

  pane.querySelector('#benchPollBtn')?.addEventListener('click', () => {
    if (ui.polling) {
      stopAutoPoll();
      toast('Auto-Poll 2s stopped.');
      return;
    }
    ui.polling = true;
    const btn = pane.querySelector('#benchPollBtn');
    if (btn) {
      btn.textContent = 'Auto-Poll 2s: ON';
      btn.classList.add('ok');
    }
    runReadProbe(true);
    activeBenchPollTimer = setInterval(async () => {
      if (!document.body.contains(pane)) {
        stopAutoPoll();
        return;
      }
      if (ui.pollBusy) return;
      ui.pollBusy = true;
      try {
        await runReadProbe(true);
      } finally {
        ui.pollBusy = false;
      }
    }, 2000);
    toast('Auto-Poll 2s started (read-only).');
  });

  // Panel B: Team 1B SBO SELECT -> OPERATE / ABORT
  pane.querySelector('#benchWrSelectBtn')?.addEventListener('click', async () => {
    syncWriteInputsToState();
    const w = ui.write;
    const payload = {
      assetId: w.assetId.trim(),
      host: w.host.trim(),
      port: Number(w.port) || 502,
      unitId: Number(w.unitId) || 1,
      fc: Number(w.fc) || 6,
      address: Number(w.addr) || 0,
      dataType: w.dataType,
      wordOrder: w.wordOrder,
      scale: Number(w.scale) || 1,
      offset: Number(w.offset) || 0,
      value: w.value,
      confirmPhrase: w.confirmPhrase.trim(),
    };
    const res = await benchFetch('/api/v1/comm/bench/write/select', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!document.body.contains(pane)) return;

    if (res.ok && (res.sboToken || res.token)) {
      ui.sbo = {
        token: res.sboToken || res.token,
        expiresAt: res.expiresAt || null,
        expiresAtMs: res.expiresAtMs || (res.ttlMs ? Date.now() + Number(res.ttlMs) : null),
        txHexPreview: res.txHexPreview || res.txHex || '',
        assetId: payload.assetId,
        host: payload.host,
        port: payload.port,
        fc: payload.fc,
        address: payload.address,
      };
      ui.lastWrite = null;
      toast(`SBO SELECT armed (${ui.sbo.token}) — verify TX hex before OPERATE.`);
      audit('BENCH_SBO_SELECT', `${payload.assetId} ${payload.host}:${payload.port} FC${payload.fc}@${payload.address}`);
    } else {
      ui.sbo = null;
      ui.lastWrite = { ...res, ok: false, phase: 'SELECT' };
      toast(`SBO SELECT rejected (${res.status || 'ERR'} ${res.code || ''}): ${res.error || 'Rejected'}`);
    }
    updateWriteButtons();
    const wrOut = pane.querySelector('#benchWrOut');
    if (wrOut) wrOut.innerHTML = renderWriteOutHtml(ui, esc);
    loadWireLog();
  });

  pane.querySelector('#benchWrOperateBtn')?.addEventListener('click', async () => {
    syncWriteInputsToState();
    if (!ui.sbo?.token) {
      toast('No active SBO token. Run 1. SELECT first.');
      return;
    }
    const res = await benchFetch('/api/v1/comm/bench/write/operate', {
      method: 'POST',
      body: JSON.stringify({
        sboToken: ui.sbo.token,
        token: ui.sbo.token,
        assetId: ui.write.assetId.trim(),
        operatorApproved: true,
        confirmPhrase: ui.write.confirmPhrase.trim(),
      }),
    });
    if (!document.body.contains(pane)) return;

    ui.sbo = null;
    ui.lastWrite = { ...res, phase: 'OPERATE' };
    updateWriteButtons();
    const wrOut = pane.querySelector('#benchWrOut');
    if (wrOut) wrOut.innerHTML = renderWriteOutHtml(ui, esc);
    if (res.ok) {
      toast(`SBO OPERATE complete · readbackMatches=${res.readbackMatches}`);
      audit('BENCH_SBO_OPERATE', `${ui.write.assetId} readbackMatches=${res.readbackMatches}`);
    } else {
      toast(`SBO OPERATE failed (${res.status || 'ERR'}): ${res.error || 'Failed'}`);
    }
    loadWireLog();
  });

  pane.querySelector('#benchWrAbortBtn')?.addEventListener('click', async () => {
    const token = ui.sbo?.token || '';
    if (token) {
      await benchFetch('/api/v1/comm/bench/write/abort', {
        method: 'POST',
        body: JSON.stringify({ sboToken: token, token, assetId: ui.write.assetId.trim() }),
      }).catch(() => {});
    }
    if (!document.body.contains(pane)) return;
    ui.sbo = null;
    ui.lastWrite = { ok: true, phase: 'ABORT' };
    updateWriteButtons();
    const wrOut = pane.querySelector('#benchWrOut');
    if (wrOut) wrOut.innerHTML = renderWriteOutHtml(ui, esc);
    toast('SBO write aborted cleanly.');
    loadWireLog();
  });

  const exportReceipt = async (teamSheet) => {
    syncMetadataInputsToState();
    syncProbeInputsToState();
    syncWriteInputsToState();
    const payload = {
      teamSheet,
      testerName: ui.testerName.trim() || 'NGX Bench Tester',
      deviceModel: ui.deviceModel.trim() || 'Unspecified Bench Device',
      deviceFirmware: ui.deviceFw.trim() || 'Unknown',
      referenceValue: ui.refVal.trim() || null,
      benchStatus: state.benchStatus || null,
      lastProbe: ui.lastRead || null,
      lastWrite: ui.lastWrite || null,
    };
    const res = await benchFetch('/api/v1/comm/bench/export-receipt', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!document.body.contains(pane)) return;
    if (res && res.ok === false) {
      toast(`Export failed (${res.status || 'ERR'}): ${res.error || 'Could not export receipt'}`);
      return;
    }
    const receiptObj = res?.receipt || res;
    const filename = res?.filename || `${teamSheet}-bench-receipt.json`;
    const blob = new Blob([JSON.stringify(receiptObj, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Exported ${filename}`);
    audit('BENCH_EXPORT_RECEIPT', filename);
  };

  pane.querySelector('#benchExport1aBtn')?.addEventListener('click', () => exportReceipt('team1a'));
  pane.querySelector('#benchExport1bBtn')?.addEventListener('click', () => exportReceipt('team1b'));
  pane.querySelector('#benchRefreshLogBtn')?.addEventListener('click', () => {
    loadWireLog();
    toast('Wire capture log refreshed.');
  });

  // Panel D: Siemens SENTRON PAC3200 Multi-Parameter Real-Time Live Monitor (0 Writes)
  const stopPacLivePoll = () => {
    ui.meterLive.polling = false;
    ui.meterLive.pollBusy = false;
    if (activePacPollTimer) {
      clearInterval(activePacPollTimer);
      activePacPollTimer = null;
    }
    const btn = pane.querySelector('#benchPacLiveBtn');
    if (btn) {
      btn.textContent = 'Start Real-Time Monitor';
      btn.classList.remove('ok');
    }
  };

  const runPac3200Snapshot = async (silent = false) => {
    syncProbeInputsToState();
    const host = (ui.probe.host || '').trim() || '192.168.0.17';
    const port = Number(ui.probe.port) || 502;
    const unitId = Number(ui.probe.unitId) || 1;
    const timeoutMs = Number(ui.probe.timeout) || 4000;
    try { localStorage.setItem('ngx_bench_host', host); } catch {}

    const [rMeas, rEnergy] = await Promise.all([
      benchFetch('/api/v1/comm/bench/read', {
        method: 'POST',
        body: JSON.stringify({
          protocol: 'modbus_tcp',
          host,
          port,
          unitId,
          fc: 3,
          address: 1,
          modiconOneBased: false,
          count: 70,
          dataType: 'float32',
          wordOrder: 'ABCD',
          scale: 1,
          offset: 0,
          timeoutMs,
        }),
      }),
      benchFetch('/api/v1/comm/bench/read', {
        method: 'POST',
        body: JSON.stringify({
          protocol: 'modbus_tcp',
          host,
          port,
          unitId,
          fc: 3,
          address: 2801,
          modiconOneBased: false,
          count: 16,
          dataType: 'float32',
          wordOrder: 'ABCD',
          scale: 1,
          offset: 0,
          timeoutMs,
        }),
      }),
    ]);

    if (!document.body.contains(pane)) return;

    const bodyEl = pane.querySelector('#benchPacLiveBody');
    if (!rMeas || !rMeas.ok || !Array.isArray(rMeas.rawWords) || rMeas.rawWords.length < 70) {
      const errMsg = rMeas?.error || `Bulk FC03 read failed (${rMeas?.status || 'ERR'} ${rMeas?.code || ''})`;
      ui.meterLive.lastError = errMsg;
      if (bodyEl) bodyEl.innerHTML = renderPac3200LiveBodyHtml(ui.meterLive, esc);
      if (ui.meterLive.polling) stopPacLivePoll();
      if (!silent) toast(`PAC3200 Live Read Failed: ${errMsg}`);
      loadWireLog();
      return;
    }

    const w = rMeas.rawWords;
    const f1 = (addr) => decodePacFloat32BE(w, addr - 1);
    const ew = (rEnergy && rEnergy.ok && Array.isArray(rEnergy.rawWords)) ? rEnergy.rawWords : null;
    const fe = (idx) => (ew ? decodePacFloat32BE(ew, idx) : null);

    const eImpT1Wh = fe(0);
    const eImpT2Wh = fe(2);
    const eExpT1Wh = fe(4);
    const qImpT1Varh = fe(8);

    ui.meterLive.lastError = null;
    ui.meterLive.lastSnapshot = {
      host,
      port,
      unitId,
      updatedLocal: new Date().toLocaleTimeString(),
      rttMs: (Number(rMeas.rttMs) || 0) + (Number(rEnergy?.rttMs) || 0),
      metrics: {
        vL1N: f1(1),
        vL2N: f1(3),
        vL3N: f1(5),
        vL1L2: f1(7),
        vL2L3: f1(9),
        vL3L1: f1(11),
        iL1: f1(13),
        iL2: f1(15),
        iL3: f1(17),
        pL1: f1(25),
        pL2: f1(27),
        pL3: f1(29),
        pfL1: f1(37),
        pfL2: f1(39),
        pfL3: f1(41),
        freq: f1(55),
        vAvgLN: f1(57),
        vAvgLL: f1(59),
        iAvg: f1(61),
        sTot: f1(63),
        pTot: f1(65),
        qTot: f1(67),
        pfTot: f1(69),
        eImpT1Kwh: eImpT1Wh !== null ? eImpT1Wh / 1000 : null,
        eImpT2Kwh: eImpT2Wh !== null ? eImpT2Wh / 1000 : null,
        eExpT1Kwh: eExpT1Wh !== null ? eExpT1Wh / 1000 : null,
        qImpT1Kvarh: qImpT1Varh !== null ? qImpT1Varh / 1000 : null,
      },
    };
    if (bodyEl) bodyEl.innerHTML = renderPac3200LiveBodyHtml(ui.meterLive, esc);
    if (!silent) {
      toast(`PAC3200 All Parameters Read OK (${ui.meterLive.lastSnapshot.rttMs} ms · 0 writes)`);
      audit('BENCH_PAC3200_LIVE_READ', `${host}:${port}`);
    }
    loadWireLog();
  };

  const pacIntervalSel = pane.querySelector('#benchPacInterval');
  pacIntervalSel?.addEventListener('change', () => {
    ui.meterLive.intervalMs = Number(pacIntervalSel.value) || 1000;
    if (ui.meterLive.polling) {
      stopPacLivePoll();
      pane.querySelector('#benchPacLiveBtn')?.click();
    }
  });

  pane.querySelector('#benchPacReadAllBtn')?.addEventListener('click', () => {
    runPac3200Snapshot(false);
  });

  pane.querySelector('#benchPacLiveBtn')?.addEventListener('click', () => {
    if (ui.meterLive.polling) {
      stopPacLivePoll();
      toast('PAC3200 Real-Time Monitor stopped.');
      return;
    }
    const intervalMs = Number(pane.querySelector('#benchPacInterval')?.value) || ui.meterLive.intervalMs || 1000;
    ui.meterLive.intervalMs = intervalMs;
    ui.meterLive.polling = true;
    const btn = pane.querySelector('#benchPacLiveBtn');
    if (btn) {
      btn.textContent = `Live Monitor: ON (${Math.round(intervalMs / 1000)}s)`;
      btn.classList.add('ok');
    }
    runPac3200Snapshot(true);
    activePacPollTimer = setInterval(async () => {
      if (!document.body.contains(pane)) {
        stopPacLivePoll();
        return;
      }
      if (ui.meterLive.pollBusy) return;
      ui.meterLive.pollBusy = true;
      try {
        await runPac3200Snapshot(true);
      } finally {
        ui.meterLive.pollBusy = false;
      }
    }, intervalMs);
    toast(`PAC3200 Real-Time Monitor started (${Math.round(intervalMs / 1000)}s · 0 writes).`);
  });

  // Initial hydrate
  loadBenchStatus(false);
  loadWireLog();
}
