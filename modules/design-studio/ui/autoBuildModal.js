// AI Auto-Build Full Plant Modal
// Calls /api/plant-orchestrator/plan (Preview) and /api/plant-orchestrator/build-and-apply (Apply)
// using the active project's real devices, tag mappings, and optional Process Flow / DEXPI XML references.

import { escHtml, normalizePortMediumToEdgeMedium } from './store.js';

const CANONICAL_BEHAVIORS = new Set([
  'color_state',
  'alarm_blink',
  'liquid_fill',
  'rotate_rpm',
  'flow_animate',
  'value_badge',
  'visibility_toggle',
  'write_command',
]);

function normalizeBehaviorType(raw, writeGuard) {
  const b = String(raw || '').trim().toLowerCase();
  if (CANONICAL_BEHAVIORS.has(b)) return b;
  if (b === 'command_toggle' || b === 'setpoint_control' || b === 'control_write' || b === 'write') {
    return 'write_command';
  }
  if (b === 'alarm_badge' || b === 'alarm' || b === 'fault_blink') return 'alarm_blink';
  if (b === 'fill_level' || b === 'level_fill' || b === 'tank_level') return 'liquid_fill';
  if (b === 'rotate_impeller' || b === 'rotate_speed' || b === 'rotate' || b === 'spin') return 'rotate_rpm';
  if (b === 'flow' || b === 'pipe_flow') return 'flow_animate';
  if (b === 'status_color' || b === 'valve_open' || b === 'state_color' || b === 'breaker_state') return 'color_state';
  if (b === 'visibility' || b === 'show_hide') return 'visibility_toggle';
  if (writeGuard?.enabled === true) return 'write_command';
  return 'value_badge';
}

function normalizeWriteGuard(rawGuard) {
  if (!rawGuard || typeof rawGuard !== 'object') return {};
  const out = {};
  if (rawGuard.enabled !== undefined) out.enabled = Boolean(rawGuard.enabled);
  const confirm = rawGuard.confirmRequired ?? rawGuard.requireConfirmation;
  if (confirm !== undefined) out.confirmRequired = Boolean(confirm);
  if (rawGuard.min !== undefined && rawGuard.min !== null && Number.isFinite(Number(rawGuard.min))) {
    out.min = Number(rawGuard.min);
  }
  if (rawGuard.max !== undefined && rawGuard.max !== null && Number.isFinite(Number(rawGuard.max))) {
    out.max = Number(rawGuard.max);
  }
  const vt = rawGuard.valueType ?? rawGuard.dataType;
  if (typeof vt === 'string' && vt.trim()) out.valueType = vt.trim().toLowerCase();
  if (Array.isArray(rawGuard.allowedRoles)) {
    const valid = rawGuard.allowedRoles
      .map((r) => String(r || '').trim().toLowerCase())
      .filter((r) => r === 'operator' || r === 'engineer' || r === 'admin');
    if (valid.length > 0) out.allowedRoles = valid;
  }
  return out;
}

/**
 * Scope an orchestrator blueprint strictly to `activeZone.layerId` so merging into
 * an individual zone never wipes scene_layers, design_zones, or other zones' equipment.
 */
function scopeOrchestratorBlueprintToZone(rawBp, { activeZone, store, replaceZoneOnly = false, isaProfile = '' }) {
  const uid = `z_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 7)}`;
  const rawNodes = Array.isArray(rawBp?.nodes) ? rawBp.nodes : [];
  const rawEdges = Array.isArray(rawBp?.edges) ? rawBp.edges : [];
  const rawBindings = Array.isArray(rawBp?.bindings) ? rawBp.bindings : [];

  const targetLayerId = activeZone.layerId;
  const targetLayer = store.getLayer?.(targetLayerId) || null;
  const layerElevation = Number.isFinite(Number(targetLayer?.elevationM)) ? Number(targetLayer.elevationM) : 0;

  // Compute non-overlapping 2D/3D offset relative to nodes that will remain in the scene
  const allExisting = Array.isArray(store.state.scene?.nodes) ? store.state.scene.nodes : [];
  const preservedNodes = replaceZoneOnly
    ? allExisting.filter((n) => n.layerId !== targetLayerId && n.zoneId !== activeZone.zoneId)
    : allExisting;

  const zones = store.getZones?.() || [];
  const zoneIdx = Math.max(0, zones.findIndex((z) => z.zoneId === activeZone.zoneId));

  let dx2d = 0;
  let dx3d = 0;
  if (rawNodes.length > 0) {
    const minTplX2d = Math.min(...rawNodes.map((n) => Number(n?.pos2d?.x) || 0));
    const minTplX3d = Math.min(...rawNodes.map((n) => {
      const t3 = n?.transform3d || {};
      return Array.isArray(t3.position) ? (Number(t3.position[0]) || 0) : (Number(t3.x) || 0);
    }));
    if (preservedNodes.length > 0) {
      const maxRight2d = Math.max(
        ...preservedNodes.map((n) => (Number(n?.pos2d?.x) || 0) + (Number(n?.pos2d?.width) || 120))
      );
      const maxX3d = Math.max(
        ...preservedNodes.map((n) => Number(n?.transform3d?.position?.[0]) || 0)
      );
      dx2d = Math.max(0, Math.round(maxRight2d + 220 - minTplX2d));
      dx3d = Math.max(0, Math.round((maxX3d + 16 - minTplX3d) * 100) / 100);
    } else if (zoneIdx > 0) {
      dx2d = zoneIdx * 1100;
      dx3d = zoneIdx * 24;
    }
  }

  const nodeIdMap = new Map();
  const nodes = rawNodes.map((n, idx) => {
    const origId = String(n.nodeId || n.id || `node_${idx + 1}`).trim();
    const mappedId = `${origId}_${uid}`;
    nodeIdMap.set(origId, mappedId);

    const p2 = n.pos2d && typeof n.pos2d === 'object' ? n.pos2d : {};
    const t3 = n.transform3d && typeof n.transform3d === 'object' ? n.transform3d : {};
    const rawPos3 = Array.isArray(t3.position)
      ? [Number(t3.position[0]) || 0, Number(t3.position[1]) || 0, Number(t3.position[2]) || 0]
      : [Number(t3.x) || 0, Number(t3.y) || 0, Number(t3.z) || 0];
    const rawRot3 = Array.isArray(t3.rotation)
      ? [Number(t3.rotation[0]) || 0, Number(t3.rotation[1]) || 0, Number(t3.rotation[2]) || 0]
      : [Number(t3.rx) || 0, Number(t3.ry) || 0, Number(t3.rz) || 0];
    const rawScale3 = Array.isArray(t3.scale) && t3.scale.length === 3
      ? t3.scale.map((v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 1))
      : [
          Number.isFinite(Number(t3.sx)) && Number(t3.sx) > 0 ? Number(t3.sx) : 1,
          Number.isFinite(Number(t3.sy)) && Number(t3.sy) > 0 ? Number(t3.sy) : 1,
          Number.isFinite(Number(t3.sz)) && Number(t3.sz) > 0 ? Number(t3.sz) : 1,
        ];

    return {
      nodeId: mappedId,
      componentId: String(n.componentId || '').trim(),
      deviceId: n.deviceId ?? null,
      layerId: targetLayerId,
      label: String(n.label ?? n.deviceName ?? origId),
      pos2d: {
        x: Math.round((Number(p2.x) || 0) + dx2d),
        y: Math.round(Number(p2.y) || 0),
        width: Number(p2.width ?? p2.w) || 120,
        height: Number(p2.height ?? p2.h) || 90,
        rotation: Number(p2.rotation ?? p2.rot) || 0,
      },
      transform3d: {
        position: [
          Math.round((rawPos3[0] + dx3d) * 100) / 100,
          rawPos3[1] || layerElevation,
          rawPos3[2],
        ],
        rotation: rawRot3,
        scale: rawScale3,
      },
      styleOverrides: n.styleOverrides && typeof n.styleOverrides === 'object' ? n.styleOverrides : {},
      locked: Boolean(n.locked),
    };
  });

  const nodeIdSet = new Set(nodes.map((n) => n.nodeId));
  const edges = [];
  rawEdges.forEach((e, idx) => {
    const fromNodeId = nodeIdMap.get(String(e.fromNodeId || '').trim()) || '';
    const toNodeId = nodeIdMap.get(String(e.toNodeId || '').trim()) || '';
    if (!fromNodeId || !toNodeId || !nodeIdSet.has(fromNodeId) || !nodeIdSet.has(toNodeId)) return;
    const origEdgeId = String(e.edgeId || e.id || `edge_${idx + 1}`).trim();
    const waypoints2d = Array.isArray(e.waypoints2d)
      ? e.waypoints2d.map((pt) => (
          Array.isArray(pt)
            ? [Math.round((Number(pt[0]) || 0) + dx2d), Math.round(Number(pt[1]) || 0)]
            : [Math.round((Number(pt?.x) || 0) + dx2d), Math.round(Number(pt?.y) || 0)]
        ))
      : [];
    edges.push({
      edgeId: `${origEdgeId}_${uid}`,
      fromNodeId,
      fromPortKey: String(e.fromPortKey || e.fromPort || 'out').trim() || 'out',
      toNodeId,
      toPortKey: String(e.toPortKey || e.toPort || 'in').trim() || 'in',
      medium: normalizePortMediumToEdgeMedium(e.medium),
      waypoints2d,
      ...(e.flowTagKey ? { flowTagKey: String(e.flowTagKey) } : {}),
    });
  });

  const bindings = [];
  rawBindings.forEach((b, idx) => {
    const mappedNodeId = nodeIdMap.get(String(b.nodeId || '').trim()) || '';
    if (!mappedNodeId || !nodeIdSet.has(mappedNodeId) || !b.tagKey) return;
    const writeGuard = normalizeWriteGuard(b.writeGuard);
    const origBid = String(b.bindingId || b.id || `bind_${idx + 1}`).trim();
    bindings.push({
      bindingId: `${origBid}_${uid}`,
      nodeId: mappedNodeId,
      roleKey: String(b.roleKey || 'telemetry').trim() || 'telemetry',
      tagKey: String(b.tagKey).trim(),
      partKey: String(b.partKey || '').trim(),
      behaviorType: normalizeBehaviorType(b.behaviorType, writeGuard),
      config: b.config && typeof b.config === 'object' ? b.config : {},
      writeGuard,
    });
  });

  return {
    mode: 'merge',
    layers: [], // NEVER replace scene_layers or design_zones when authoring inside a zone
    nodes,
    edges,
    bindings,
    logicRules: [],
    ...(isaProfile ? { isaProfile } : {}),
    comment: `AI Auto-Build applied into zone "${activeZone.name}" (other zones preserved)`,
  };
}

export function openAutoBuildModal({ store, api, onApplied, toast }) {
  const projectId = store.state.projectId;
  const projectName = store.state.projectName || projectId || 'SCADA Plant';
  const devicesCount = store.state.projectDevices.length;
  const tagsCount = store.state.projectTags.length;
  const catalogCount = store.state.components.length;
  const activeZone = store.getActiveZone?.() || null;
  const isZoneScoped = Boolean(activeZone && activeZone.layerId);
  const existingNodesCount = isZoneScoped
    ? (store.getZoneNodes?.(activeZone.zoneId)?.length || 0)
    : (store.state.scene?.nodes?.length || 0);

  const backdrop = document.createElement('div');
  backdrop.className = 'ds-modal-backdrop';
  backdrop.innerHTML = `
    <div class="ds-modal" role="dialog" aria-modal="true" aria-label="AI Auto-Build Full Plant">
      <div class="ds-modal-head">
        <div class="ds-modal-title">
          <span class="ds-badge b2d">AI ORCHESTRATOR</span>
          <span>${isZoneScoped ? `AI Auto-Build Zone — ${escHtml(activeZone.name)}` : 'AI Auto-Build Full Plant'}</span>
        </div>
        <button type="button" class="ds-btn xs" id="dsAbCloseBtn">Close</button>
      </div>
      <div class="ds-modal-body">
        ${isZoneScoped ? `
          <div class="ds-inline-ok" id="dsAbZoneBanner" style="margin-bottom:8px;">
            <strong>Target Zone: ${escHtml(activeZone.name)}</strong> — existing zones will be preserved.
          </div>
        ` : ''}
        <div class="ds-stat-strip">
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Project Devices</div>
            <div class="ds-stat-num">${devicesCount}</div>
          </div>
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Real Mapped Tags</div>
            <div class="ds-stat-num">${tagsCount}</div>
          </div>
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Catalog Symbols</div>
            <div class="ds-stat-num">${catalogCount}</div>
          </div>
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">${isZoneScoped ? 'Zone Nodes' : 'Current Scene Nodes'}</div>
            <div class="ds-stat-num">${existingNodesCount}</div>
          </div>
        </div>

        <div class="ds-field">
          <label class="ds-label">
            <span>Process Flow Reference (Optional)</span>
            <span class="ds-muted-note">Syntax: A -&gt; B -&gt; C or [steam] Boiler -&gt; Header</span>
          </label>
          <textarea class="ds-textarea" id="dsAbFlowText" placeholder="Raw Tank -> Feed Pump -> Control Valve -> Reactor&#10;[power] Main Switchgear -> Feed Pump"></textarea>
        </div>

        <div class="ds-field">
          <label class="ds-label">
            <span>DEXPI Proteus XML Reference (Optional)</span>
            <input type="file" id="dsAbDexpiFile" accept=".xml,.dexpi" style="font-size:10.5px;" />
          </label>
          <textarea class="ds-textarea" id="dsAbDexpiXml" placeholder="Paste DEXPI / Proteus XML or upload an .xml file above…"></textarea>
        </div>

        <div class="ds-grid-3">
          <div class="ds-field">
            <label class="ds-label">ISA-101 Profile</label>
            <select class="ds-select" id="dsAbIsaProfile">
              <option value="isa101_high_perf"${store.state.scene?.isaProfile !== 'industrial_color' ? ' selected' : ''}>ISA-101 High Performance</option>
              <option value="industrial_color"${store.state.scene?.isaProfile === 'industrial_color' ? ' selected' : ''}>Industrial Color</option>
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Planning Strategy</label>
            <select class="ds-select" id="dsAbStrategy">
              <option value="deterministic">Deterministic (Fast Offline)</option>
              <option value="llm">AI LLM + Validator</option>
              <option value="auto">Auto (LLM w/ Fallback)</option>
            </select>
          </div>
          <div class="ds-field">
            <label class="ds-label">Apply Mode</label>
            <select class="ds-select" id="dsAbMode">
              ${isZoneScoped
                ? `
                  <option value="merge" selected>Merge into ${escHtml(activeZone.name)}</option>
                  <option value="replace">Replace Only ${escHtml(activeZone.name)}</option>
                `
                : `
                  <option value="replace">Replace Scene</option>
                  <option value="merge">Merge into Existing</option>
                `}
            </select>
          </div>
        </div>

        <div id="dsAbOutput"></div>
      </div>
      <div class="ds-modal-foot">
        <button type="button" class="ds-btn" id="dsAbCancelBtn">Cancel</button>
        <button type="button" class="ds-btn" id="dsAbPreviewBtn">Preview Plan</button>
        <button type="button" class="ds-btn primary" id="dsAbApplyBtn">${isZoneScoped ? `Build &amp; Apply to ${escHtml(activeZone.name)}` : 'Build &amp; Apply to Studio'}</button>
      </div>
    </div>
  `;

  const flowEl = backdrop.querySelector('#dsAbFlowText');
  const dexpiEl = backdrop.querySelector('#dsAbDexpiXml');
  const dexpiFileEl = backdrop.querySelector('#dsAbDexpiFile');
  const isaEl = backdrop.querySelector('#dsAbIsaProfile');
  const strategyEl = backdrop.querySelector('#dsAbStrategy');
  const modeEl = backdrop.querySelector('#dsAbMode');
  const outputEl = backdrop.querySelector('#dsAbOutput');
  const previewBtn = backdrop.querySelector('#dsAbPreviewBtn');
  const applyBtn = backdrop.querySelector('#dsAbApplyBtn');

  function close() {
    backdrop.remove();
  }

  function buildPayload() {
    const references = {
      isaProfile: isaEl.value,
    };
    const flowText = flowEl.value.trim();
    const dexpiXml = dexpiEl.value.trim();
    if (flowText) references.processFlowText = flowText;
    if (dexpiXml) references.dexpiXml = dexpiXml;

    return {
      projectId,
      projectName,
      sceneId: store.state.scene?.id || undefined,
      strategy: strategyEl.value,
      // When authoring inside a zone, always pass mode: 'merge' + target zone hints so other zones are never wiped
      mode: isZoneScoped ? 'merge' : modeEl.value,
      ...(isZoneScoped
        ? {
            targetZoneId: activeZone.zoneId,
            targetLayerId: activeZone.layerId,
            targetZoneName: activeZone.name,
          }
        : {}),
      isaProfile: isaEl.value,
      autoConnect: true,
      references,
    };
  }

  function renderPlanSummary(res) {
    const sum = res?.summary || {};
    const warnings = Array.isArray(sum.warnings) ? sum.warnings : [];
    const unmatched = Array.isArray(sum.unmatchedDevices) ? sum.unmatchedDevices : [];
    outputEl.innerHTML = `
      <div class="ds-section" style="margin-bottom:0;">
        <div class="ds-section-title">
          <span>Plan Preview (${escHtml(res.strategyUsed || strategyEl.value)})</span>
          <span class="ds-chip ok">Ready to Apply</span>
        </div>
        <div class="ds-stat-strip" style="margin-bottom:8px;">
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Matched Nodes</div>
            <div class="ds-stat-num">${Number(sum.matchedCount ?? res.blueprint?.nodes?.length ?? 0)}</div>
          </div>
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Bound Tags</div>
            <div class="ds-stat-num">${Number(sum.boundTagCount ?? 0)}</div>
          </div>
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Pipe/Cable Edges</div>
            <div class="ds-stat-num">${Number(sum.edgeCount ?? res.blueprint?.edges?.length ?? 0)}</div>
          </div>
          <div class="ds-stat-box">
            <div class="ds-stat-lbl">Unmatched</div>
            <div class="ds-stat-num" style="color:${unmatched.length ? 'var(--status-warn)' : 'var(--status-ok)'};">${unmatched.length}</div>
          </div>
        </div>
        ${unmatched.length ? `<div class="ds-muted-note" style="margin-bottom:4px;">Unmatched devices: <code>${escHtml(unmatched.map((u) => u.deviceName || u.name || u.deviceId || u.id || u).join(', '))}</code></div>` : ''}
        ${warnings.length ? warnings.map((w) => `<div class="ds-row-item warn">${escHtml(w)}</div>`).join('') : '<div class="ds-inline-ok">Zero validation warnings. Every generated node, pipe, and tag binding is grounded in real project data.</div>'}
      </div>
    `;
  }

  dexpiFileEl.addEventListener('change', async () => {
    const file = dexpiFileEl.files?.[0];
    if (!file) return;
    try {
      dexpiEl.value = await file.text();
    } catch {
      toast?.('Could not read DEXPI XML file.');
    }
  });

  previewBtn.addEventListener('click', async () => {
    previewBtn.disabled = true;
    applyBtn.disabled = true;
    outputEl.innerHTML = `<div class="ds-muted-note">Planning plant topology from real project devices &amp; catalog…</div>`;
    try {
      const res = await api.plantOrchestrator.plan(buildPayload());
      renderPlanSummary(res);
    } catch (err) {
      outputEl.innerHTML = `<div class="ds-inline-error">${escHtml(err.message)}</div>`;
    } finally {
      previewBtn.disabled = false;
      applyBtn.disabled = false;
    }
  });

  applyBtn.addEventListener('click', async () => {
    previewBtn.disabled = true;
    applyBtn.disabled = true;
    applyBtn.textContent = isZoneScoped ? `Building ${activeZone.name}…` : 'Building Plant…';
    outputEl.innerHTML = `<div class="ds-muted-note">${isZoneScoped ? `Generating &amp; merging zone blueprint into ${escHtml(activeZone.name)} (other zones preserved)…` : 'Generating &amp; applying full 2D + 3D plant blueprint…'}</div>`;
    try {
      const payload = buildPayload();
      let res;

      if (isZoneScoped && store.state.scene?.id) {
        // Plan via orchestrator without wiping the scene, then scope & merge strictly into activeZone.layerId
        const sceneId = store.state.scene.id;
        const replaceZoneOnly = modeEl.value === 'replace';
        const planRes = await api.plantOrchestrator.plan(payload);
        const scopedBlueprint = scopeOrchestratorBlueprintToZone(planRes.blueprint, {
          activeZone,
          store,
          replaceZoneOnly,
          isaProfile: payload.isaProfile,
        });

        if (replaceZoneOnly) {
          const existingZoneNodes = store.getZoneNodes?.(activeZone.zoneId) || [];
          if (existingZoneNodes.length > 0) {
            await api.designStudio.saveRevision(sceneId, {
              comment: `Pre-Auto-Build backup for zone "${activeZone.name}"`,
            }).catch(() => {});
            for (const n of existingZoneNodes) {
              await api.designStudio.deleteNode(sceneId, n.nodeId);
            }
          }
        }

        const applied = await api.designStudio.applyBlueprint(sceneId, scopedBlueprint);
        res = {
          ...planRes,
          scene: applied?.scene || null,
          mode: 'merge',
          activeZoneId: activeZone.zoneId,
        };
        toast?.(
          `AI Auto-Build applied into ${activeZone.name} (other zones preserved): ${scopedBlueprint.nodes.length} nodes, ${scopedBlueprint.edges.length} edges, ${scopedBlueprint.bindings.length} bindings.`
        );
      } else {
        res = await api.plantOrchestrator.buildAndApply(payload);
        // Apply requested ISA profile if changed
        if (res.scene?.id && payload.isaProfile && res.scene.isaProfile !== payload.isaProfile) {
          try {
            await api.designStudio.updateScene(res.scene.id, { isaProfile: payload.isaProfile });
          } catch { /* non-fatal */ }
        }
        toast?.(
          `AI Auto-Build complete: ${res.summary?.matchedCount ?? 0} nodes, ${res.summary?.edgeCount ?? 0} edges, ${res.summary?.boundTagCount ?? 0} tags bound.`
        );
      }

      close();
      await onApplied?.(res);
    } catch (err) {
      outputEl.innerHTML = `<div class="ds-inline-error">${escHtml(err.message)}</div>`;
      previewBtn.disabled = false;
      applyBtn.disabled = false;
      applyBtn.textContent = isZoneScoped ? `Build & Apply to ${activeZone.name}` : 'Build & Apply to Studio';
    }
  });

  backdrop.querySelector('#dsAbCloseBtn').addEventListener('click', close);
  backdrop.querySelector('#dsAbCancelBtn').addEventListener('click', close);
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) close();
  });

  document.body.appendChild(backdrop);
  return { close };
}
