// NGX SCADA v3 (NGX-3) — Enterprise Future-SCADA Modules (12 Modules Across 3 Views)
// View 1: renderFleetGis (#view-fleet-gis) — Offline Precision Bangladesh GIS Fleet Map + IEC 62443 Purdue L0-L4 OT Network
// View 2: renderEnterpriseOps (#view-enterprise-ops) — 4 Subtabs: KPI Dashboard Builder | ISA-88 Batch & OEE | Alarm Escalation & Roster | CMMS & Calibration Vault
// View 3: renderCyberVision (#view-cyber-vision) — VisionOS Dual Live AI Canvas Cameras (visionAddon:true) + IEC 62443 Cyber Security Ops Center
// Lightweight 1 Hz Tick Patcher: patchEnterpriseTick(activeView, pane) — Zero innerHTML nukes / zero focus loss!

import { SITE_BLUEPRINTS, BD_TARIFF, INITIAL_DASHBOARDS } from './data.js';
import {
  state, isAssetAllowed, getEffectiveSnapshot, getEffectiveSeries,
  switchSite, saveDashboardLayout, saveIsa88State, saveEscalationState, saveCmmsState,
  persistCollection, hydrateFromBackend, logAudit, showToast,
} from './store.js';
import { escHtml, tr } from './utils.js';

// ==================== MODULE-LOCAL UI STATE (PRESERVED ACROSS RE-RENDERS) ====================
const ui = {
  gisWeatherLayer: true,
  purdueSelectedNodeId: 'SCADA-01',
  rogueAlertActive: false,
  linkMetrics: {},

  opsSubtab: 'dashboards', // 'dashboards' | 'batch' | 'escalation' | 'cmms'
  dashRoleScope: 'publisher',
  dashDragWidgetId: null,
  selectedBatchId: null,
  selectedRecipeId: null,

  visionPaused: { cam1: false, cam2: false },
  visionSnapshots: [],
  visionFrameTick: 0,
  s7WriteTestResult: null,
};

const SITE_WEATHER = {
  'gazipur-01':     { irrad: 760, tempC: 31.2, cloudPct: 14, windKph: 11, label: 'Clear Sky' },
  'ctg-02':         { irrad: 710, tempC: 30.4, cloudPct: 26, windKph: 18, label: 'Coastal Breeze' },
  'narayanganj-03': { irrad: 745, tempC: 31.8, cloudPct: 18, windKph: 9,  label: 'Light Haze' },
  'savar-04':       { irrad: 785, tempC: 30.9, cloudPct: 10, windKph: 12, label: 'High Solar' },
};

function ensureEnterpriseDefaults() {
  if (state.isa88 && Array.isArray(state.isa88.recipes)) {
    if (!state.isa88.recipes.some(r => r.id === 'RCP-DYE-04')) {
      state.isa88.recipes.unshift({
        id: 'RCP-DYE-04',
        name: 'Reactive Jet Dyeing High-Efficiency 65°C',
        siteId: 'gazipur-01',
        version: 'v2.1',
        targetDurationMin: 120,
        targetTempC: 65.0,
        estEnergyKwh: 294,
        phases: ['FILL', 'ALKALI_DOSE', 'HEAT_65C', 'ISOTHERMAL_HOLD', 'RINSE', 'DISCHARGE'],
        mode: 'SIM ONLY · READ_ONLY',
      });
    }
    if (!state.isa88.recipes.some(r => r.id === 'RCP-CHL-02')) {
      state.isa88.recipes.splice(1, 0, {
        id: 'RCP-CHL-02',
        name: 'Chilled Water Loop Optimal Staging 7.0°C',
        siteId: 'gazipur-01',
        version: 'v1.4',
        targetDurationMin: 180,
        targetTempC: 7.0,
        estEnergyKwh: 385,
        phases: ['PRE_COOL', 'CONDENSER_SYNC', 'STABLE_7C', 'PEAK_SHAVE', 'RECOVERY'],
        mode: 'SIM ONLY · READ_ONLY',
      });
    }
  }
  if (state.escalation && !Array.isArray(state.escalation.suppressionWindows)) {
    state.escalation.suppressionWindows = [
      {
        id: 'SUP-01',
        scope: 'CHL-01 (Gazipur)',
        start: '2026-12-06 02:00',
        end: '2026-12-06 04:00',
        reason: 'Scheduled condenser tube descaling (SIM)',
        approvedBy: 'Asif (Tech Lead)',
        status: 'SCHEDULED (SIM)',
      },
    ];
  }
  if (state.escalation?.channels && !state.escalation.channels.telegram) {
    state.escalation.channels.telegram = {
      enabled: false,
      status: 'SIMULATED / PAUSED',
      note: 'Standing Guardrail: External bot dispatch paused',
    };
  }
}

function getLiveGisSiteStats(site, snap) {
  const isActiveSite = site.id === state.activeSite;
  let activeKw = Number(site.activeKw || 0);
  let solarKw = Number(site.solarKw || 0);
  let alarmsActive = Number(site.alarmsActive || 0);
  let hasCrit = false;

  if (isActiveSite && snap && snap.assets) {
    const isPharma = state.activeSite === 'ctg-02';
    const inc = snap.assets[isPharma ? 'MTR-P1' : 'MTR-01'];
    const sol = snap.assets[isPharma ? 'PV-P1' : 'PV-01'];
    if (inc) activeKw = Number(inc.kw || activeKw);
    if (sol) solarKw = Math.abs(Number(sol.kw || solarKw));
    const liveAlarms = (snap.alarms || []).filter(a => a.status === 'ACTIVE');
    alarmsActive = liveAlarms.length;
    hasCrit = liveAlarms.some(a => a.rule?.includes('Temp') || a.rule?.includes('Hi-Hi') || a.quality === 'STALE');
  } else {
    hasCrit = alarmsActive > 1;
  }
  const wx = SITE_WEATHER[site.id] || { irrad: 740, tempC: 31.0, cloudPct: 16, windKph: 10, label: 'Nominal' };
  const liveIrrad = Math.round(wx.irrad + Math.sin((state.seq || 0) * 0.15 + (site.mapX || 1)) * 14);
  return {
    isActiveSite,
    activeKw: +activeKw.toFixed(1),
    solarKw: +solarKw.toFixed(1),
    alarmsActive,
    severity: hasCrit ? 'crit' : alarmsActive > 0 ? 'warn' : (site.status === 'ONLINE' ? 'ok' : 'cyan'),
    irrad: liveIrrad,
    tempC: wx.tempC,
    wxLabel: wx.label,
  };
}

function getLinkLiveMetric(linkIdx) {
  const key = `L${linkIdx}`;
  if (!ui.linkMetrics[key]) {
    const baseMs = linkIdx < 4 ? 1.8 + linkIdx * 0.7 : 4.2 + (linkIdx % 5) * 2.4;
    ui.linkMetrics[key] = { ms: +baseMs.toFixed(1), drop: 0.0 };
  }
  return ui.linkMetrics[key];
}

function stepPurdueLinkMetrics() {
  const links = state.purdueTopology?.links || [];
  links.forEach((lk, idx) => {
    ui.linkMetrics[`L${idx}`] = { ms: 0, drop: 0 };
  });
}

// ============================================================================
// VIEW 1: GIS FLEET MAP & IEC 62443 PURDUE L0-L4 OT NETWORK (#view-fleet-gis)
// ============================================================================
export function renderFleetGis(pane, ctx) {
  if (!pane) return;
  const bn = state.lang === 'bn';
  const snap = getEffectiveSnapshot();
  const sites = state.gisSites || [];
  const selectedSite = sites.find(s => s.id === state.selectedGisSiteId) || sites[0];
  const selStats = selectedSite ? getLiveGisSiteStats(selectedSite, snap) : null;
  const purdue = state.purdueTopology || { levels: [], nodes: [], links: [] };

  const nodes = [...purdue.nodes];
  const links = [...purdue.links];
  if (ui.rogueAlertActive) {
    nodes.push({
      id: 'ROGUE-99',
      level: 'L1',
      label: 'ROGUE LAPTOP (QUARANTINED)',
      ip: '10.10.1.99',
      vlan: 'VLAN-100 (BLOCKED)',
      proto: 'Unauthorized S7/OPC Scan',
      status: 'QUARANTINED',
      x: 645,
      y: 356,
      zone: 'NAC Quarantine',
    });
    links.push({
      from: 'ROGUE-99',
      to: 'GW-SYMPA',
      proto: 'BLOCKED BY 802.1X NAC',
      port: 102,
      encrypted: false,
      direction: 'DENIED',
      status: 'ROGUE_BLOCKED',
    });
  }
  const selNode = nodes.find(n => n.id === ui.purdueSelectedNodeId) || nodes[0];
  const nodeMap = Object.fromEntries(nodes.map(n => [n.id, n]));

  const mapPinPos = (s) => ({
    x: Math.round(50 + ((Number(s.mapX) || 50) / 100) * 260),
    y: Math.round(45 + ((Number(s.mapY) || 50) / 100) * 340),
  });

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          ${escHtml(tr(state.lang, 'gis.title'))}
          <span class="chip warn">SIM ONLY · HW LOCKED</span>
          <span class="chip cyan">OFFLINE SVG · 0 CDN</span>
          ${state.role === 'viewer' ? '<span class="chip warn">VIEWER READ-ONLY</span>' : ''}
        </div>
        <div class="view-sub">${escHtml(tr(state.lang, 'gis.sub'))}</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
        <button class="btn sm ${ui.gisWeatherLayer ? 'ok' : ''}" id="gisWeatherToggle">
          ☀ ${bn ? 'সোলার ইরাডিয়েন্স লেয়ার' : 'Weather / Solar Irradiance'}: ${ui.gisWeatherLayer ? 'ON' : 'OFF'}
        </button>
        <button class="btn sm" id="gisQrBtn">▦ ${escHtml(tr(state.lang, 'act.scanQr'))}</button>
        <button class="btn sm primary" id="gisPopout3dBtn">↗ ${bn ? 'পপআউট 3D' : 'Popout 3D'}</button>
      </div>
    </div>

    <div class="grid-2-1">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'gis.mapTitle'))}</span>
          <div style="display:flex;gap:5px;align-items:center;">
            <span class="chip ok"><span class="sdot ok"></span> ${sites.filter(s => s.status === 'ONLINE').length} LIVE SIM</span>
            <span class="chip cyan">${sites.length} ${bn ? 'সাইট' : 'SITES'}</span>
          </div>
        </div>
        <div class="panel-body" style="padding:8px;">
          <div class="gis-map-wrap" style="min-height:360px;">
            <svg viewBox="0 0 360 440" style="width:100%;height:368px;display:block;" aria-label="Bangladesh Offline Vector GIS Fleet Map">
              <defs>
                <pattern id="bdGrid" width="30" height="30" patternUnits="userSpaceOnUse">
                  <path d="M 30 0 L 0 0 0 30" fill="none" stroke="var(--sld-grid)" stroke-width="0.7"/>
                </pattern>
                <radialGradient id="solarGlow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#E5A00D" stop-opacity="0.34"/>
                  <stop offset="65%" stop-color="#E5A00D" stop-opacity="0.10"/>
                  <stop offset="100%" stop-color="#E5A00D" stop-opacity="0"/>
                </radialGradient>
              </defs>
              <rect width="360" height="440" fill="url(#bdGrid)"/>

              <text x="8" y="16" font-size="8.5" fill="var(--text-muted)" class="num">26°38'N</text>
              <text x="8" y="432" font-size="8.5" fill="var(--text-muted)" class="num">20°34'N · BAY OF BENGAL</text>
              <text x="292" y="16" font-size="8.5" fill="var(--text-muted)" class="num">88°E–92.7°E</text>

              <path d="M 96 34 L 116 28 L 132 48 L 154 46 L 176 62 L 204 72 L 246 78 L 284 82 L 300 100 L 290 124 L 266 144 L 252 174 L 256 208 L 270 238 L 288 264 L 308 308 L 318 358 L 310 402 L 296 392 L 282 346 L 260 310 L 242 294 L 222 314 L 198 326 L 172 324 L 146 330 L 116 324 L 96 306 L 90 264 L 82 222 L 70 182 L 62 142 L 76 108 L 74 72 Z"
                fill="var(--equip-fill)" stroke="var(--flow-cyan)" stroke-width="1.5" stroke-linejoin="round" opacity="0.92"/>

              <path d="M 156 54 Q 152 128 164 188 Q 186 244 218 310" fill="none" stroke="var(--flow-cyan)" stroke-opacity="0.34" stroke-width="2"/>
              <path d="M 74 148 Q 124 176 168 202" fill="none" stroke="var(--flow-cyan)" stroke-opacity="0.30" stroke-width="1.8"/>
              <path d="M 274 96 Q 238 148 216 218 Q 214 268 224 308" fill="none" stroke="var(--flow-cyan)" stroke-opacity="0.28" stroke-width="1.5"/>

              <text x="108" y="96" font-size="8" fill="var(--text-muted)" letter-spacing="0.06em">RANGPUR</text>
              <text x="86" y="156" font-size="8" fill="var(--text-muted)" letter-spacing="0.06em">RAJSHAHI</text>
              <text x="242" y="114" font-size="8" fill="var(--text-muted)" letter-spacing="0.06em">SYLHET</text>
              <text x="150" y="176" font-size="8.5" font-weight="700" fill="var(--text-secondary)" letter-spacing="0.07em">DHAKA</text>
              <text x="106" y="272" font-size="8" fill="var(--text-muted)" letter-spacing="0.06em">KHULNA</text>
              <text x="174" y="294" font-size="8" fill="var(--text-muted)" letter-spacing="0.06em">BARISHAL</text>
              <text x="234" y="264" font-size="8" font-weight="700" fill="var(--text-secondary)" letter-spacing="0.06em">CHATTOGRAM</text>

              ${ui.gisWeatherLayer ? sites.map(s => {
                const pt = mapPinPos(s);
                const st = getLiveGisSiteStats(s, snap);
                return `
                  <g class="gis-wx-layer" data-wx-site="${escHtml(s.id)}">
                    <circle cx="${pt.x}" cy="${pt.y}" r="36" fill="url(#solarGlow)"/>
                  </g>
                `;
              }).join('') : ''}

              ${sites.length >= 2 ? (() => {
                const hub = mapPinPos(sites[0]);
                return sites.slice(1).map(s => {
                  const pt = mapPinPos(s);
                  return `<line x1="${hub.x}" y1="${hub.y}" x2="${pt.x}" y2="${pt.y}" stroke="var(--flow-cyan)" stroke-width="1" stroke-dasharray="4 4" opacity="0.45"/>`;
                }).join('');
              })() : ''}

              ${(() => {
                // De-overlap pin label plates (Dhaka cluster: Gazipur / Savar / Narayanganj sit very close).
                const W = 88, H = ui.gisWeatherLayer ? 34 : 24, placed = [];
                const pins = sites.map(s => mapPinPos(s));
                const hit = (b) => placed.some(p => b.x < p.x + p.w + 3 && b.x + b.w + 3 > p.x && b.y < p.y + p.h + 3 && b.y + b.h + 3 > p.y)
                  || pins.some(pp => pp.x > b.x - 8 && pp.x < b.x + b.w + 8 && pp.y > b.y - 8 && pp.y < b.y + b.h + 8);
                const labelPos = {};
                sites.forEach((s, i) => {
                  const pt = pins[i];
                  const cands = [[-W / 2, 12], [14, -H / 2], [-W - 14, -H / 2], [-W / 2, -H - 12], [14, 12], [-W - 14, 12], [14, -H - 12], [-W - 14, -H - 12], [-W / 2, 40], [-W / 2, -H - 40]];
                  let box = null;
                  for (const [dx, dy] of cands) {
                    const b = { x: pt.x + dx, y: pt.y + dy, w: W, h: H };
                    if (!hit(b)) { box = b; break; }
                  }
                  if (!box) box = { x: pt.x - W / 2, y: pt.y + 12, w: W, h: H };
                  placed.push(box);
                  labelPos[s.id] = box;
                });
                return sites.map((s, i) => {
                const pt = pins[i];
                const lb = labelPos[s.id];
                const st = getLiveGisSiteStats(s, snap);
                const isSel = selectedSite && selectedSite.id === s.id;
                const fill = st.severity === 'crit' ? 'var(--alarm-crit)' : st.severity === 'warn' ? 'var(--status-warn)' : st.severity === 'ok' ? 'var(--status-ok)' : 'var(--flow-cyan)';
                const lcx = Math.max(lb.x, Math.min(pt.x, lb.x + lb.w)), lcy = Math.max(lb.y, Math.min(pt.y, lb.y + lb.h));
                return `
                  <g class="gis-pin" data-gis-pin="${escHtml(s.id)}" style="cursor:pointer;" tabindex="0" role="button" aria-label="${escHtml(s.name)}">
                    <title>${escHtml(s.name)} | ${st.activeKw} kW | Solar -${st.solarKw} kW | ${st.irrad} W/m² · ${st.tempC}°C | ${st.alarmsActive} active alarms</title>
                    <line x1="${pt.x}" y1="${pt.y}" x2="${lcx}" y2="${lcy}" stroke="${isSel ? 'var(--flow-cyan)' : 'var(--border-strong)'}" stroke-width="0.8"/>
                    ${isSel ? `<circle cx="${pt.x}" cy="${pt.y}" r="16" fill="none" stroke="var(--flow-cyan)" stroke-width="1.6" stroke-dasharray="3 2"/>` : ''}
                    ${st.severity === 'crit' ? `<circle cx="${pt.x}" cy="${pt.y}" r="12" fill="var(--alarm-crit-bg)" stroke="var(--alarm-crit)" stroke-width="1.2"/>` : ''}
                    <circle cx="${pt.x}" cy="${pt.y}" r="7" fill="${fill}" stroke="var(--bg-canvas)" stroke-width="1.8" id="gis-pin-dot-${escHtml(s.id)}"/>
                    <rect x="${lb.x}" y="${lb.y}" width="${lb.w}" height="${lb.h}" rx="2" fill="var(--bg-glass)" stroke="${isSel ? 'var(--flow-cyan)' : 'var(--border-strong)'}" stroke-width="${isSel ? 1.3 : 0.8}"/>
                    <text x="${lb.x + lb.w / 2}" y="${lb.y + 10}" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--text-primary)">${escHtml(s.city)}</text>
                    <text x="${lb.x + lb.w / 2}" y="${lb.y + 20}" text-anchor="middle" font-size="8" fill="var(--flow-cyan)" class="num" id="gis-pin-kw-${escHtml(s.id)}">${st.activeKw} kW${st.alarmsActive ? ` · ${st.alarmsActive} ALM` : ''}</text>
                    ${ui.gisWeatherLayer ? `<text x="${lb.x + lb.w / 2}" y="${lb.y + 30}" text-anchor="middle" font-size="7.8" fill="var(--status-warn)" class="num" id="gis-wx-${escHtml(s.id)}">☀ ${st.irrad} W/m² · ${st.tempC}°C</text>` : ''}
                  </g>
                `;
              }).join('');
              })()}

              <g transform="translate(326, 40)">
                <circle cx="0" cy="0" r="14" fill="var(--bg-elevated)" stroke="var(--border-subtle)"/>
                <polygon points="0,-10 3,-2 -3,-2" fill="var(--brand-crimson)"/>
                <polygon points="0,10 3,2 -3,2" fill="var(--text-muted)"/>
                <text x="0" y="-16" text-anchor="middle" font-size="8" font-weight="700" fill="var(--text-secondary)">N</text>
              </g>
            </svg>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${bn ? 'নির্বাচিত সাইট বিবরণ' : 'Selected Factory Site'}</span>
          ${selectedSite ? `<span class="chip ${selStats.severity === 'crit' ? 'crit' : selStats.severity === 'warn' ? 'warn' : 'ok'}">${escHtml(selectedSite.status)}</span>` : ''}
        </div>
        <div class="panel-body">
          ${selectedSite ? `
            <div style="font-size:14px;font-weight:700;color:var(--text-primary);margin-bottom:2px;">
              ${escHtml(bn && selectedSite.nameBn ? selectedSite.nameBn : selectedSite.name)}
            </div>
            <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;">
              ${escHtml(selectedSite.sector)} · ${escHtml(selectedSite.utility)}
            </div>

            <div class="kv-table">
              <div class="kv-item"><span class="k">${bn ? 'অবস্থান (Lat / Lng)' : 'Geo Coordinates'}</span><span class="v num">${selectedSite.lat}°N, ${selectedSite.lng}°E</span></div>
              <div class="kv-item"><span class="k">${bn ? 'লাইভ লোড / ক্ষমতা' : 'Active Load / Capacity'}</span><span class="v num" id="gisDetailKw"><strong>${selStats.activeKw} kW</strong> / ${selectedSite.capacityKw} kW</span></div>
              <div class="kv-item"><span class="k">${bn ? 'সোলার PV অফসেট' : 'Solar PV Offset'}</span><span class="v num" style="color:var(--status-ok);" id="gisDetailSol">-${selStats.solarKw} kW</span></div>
              <div class="kv-item"><span class="k">${bn ? 'পাওয়ার ফ্যাক্টর / সম্পূর্ণতা' : 'Power Factor / Completeness'}</span><span class="v num">PF ${selectedSite.pf} · ${selectedSite.completenessPct}%</span></div>
              <div class="kv-item"><span class="k">${bn ? 'আবহাওয়া ও ইরাডিয়েন্স' : 'Weather / Irradiance'}</span><span class="v num" style="color:var(--status-warn);" id="gisDetailWx">☀ ${selStats.irrad} W/m² · ${selStats.tempC}°C (${escHtml(selStats.wxLabel)})</span></div>
              <div class="kv-item"><span class="k">${bn ? 'সক্রিয় অ্যালার্ম' : 'Active Alarms'}</span><span class="v"><span class="chip ${selStats.alarmsActive ? 'crit' : 'ok'}" id="gisDetailAlm">${selStats.alarmsActive} ACTIVE</span></span></div>
              <div class="kv-item"><span class="k">${bn ? 'অ্যাসেট ও এজ গেটওয়ে' : 'Assets / Edge Nodes'}</span><span class="v num">${selectedSite.assetsCount} assets · ${selectedSite.edgeNodes} Edge GW</span></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px;">
              <button class="btn primary" id="gisOpenSiteBtn" data-open-site="${escHtml(selectedSite.id)}">
                ⌖ ${bn ? 'সাইট খুলুন (Open Site)' : 'Open Site'}
              </button>
              <button class="btn" id="gisActivateOnlyBtn" data-activate-site="${escHtml(selectedSite.id)}">
                ${escHtml(tr(state.lang, 'gis.switchBtn'))}
              </button>
            </div>
          ` : ''}

          <div class="pane-title" style="margin-bottom:5px;">${escHtml(tr(state.lang, 'gis.sitesTitle'))}</div>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>${escHtml(tr(state.lang, 'tbl.site'))}</th>
                  <th class="num-col">${escHtml(tr(state.lang, 'tbl.load'))}</th>
                  <th>${escHtml(tr(state.lang, 'tbl.status'))}</th>
                </tr>
              </thead>
              <tbody>
                ${sites.map(s => {
                  const st = getLiveGisSiteStats(s, snap);
                  return `
                    <tr class="${selectedSite?.id === s.id ? 'selected' : ''}" data-gis-row="${escHtml(s.id)}">
                      <td><strong>${escHtml(s.city)}</strong><div class="con-bus-sub">${escHtml(s.utility)}</div></td>
                      <td class="num-col num" id="gis-row-kw-${escHtml(s.id)}">${st.activeKw} kW</td>
                      <td><span class="chip ${st.severity === 'crit' ? 'crit' : st.severity === 'warn' ? 'warn' : st.severity === 'ok' ? 'ok' : 'cyan'}">${escHtml(s.id === state.activeSite ? 'ACTIVE' : s.status)}</span></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(state.lang, 'purdue.title'))}</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="chip ${ui.rogueAlertActive ? 'crit unack-flash' : 'ok'}" id="purdueNacChip">
            ${ui.rogueAlertActive ? '⚠ ROGUE DEVICE QUARANTINED (SIM)' : '802.1X NAC · ZERO ROGUE NODES'}
          </span>
          <button class="btn sm ${ui.rogueAlertActive ? 'crit' : 'warn'}" id="btnSimRogue" ${state.role === 'viewer' ? 'disabled title="Viewer Role — Read Only"' : ''}>
            ${ui.rogueAlertActive
              ? (bn ? '✕ রোগ ডিভাইস ড্রিল বন্ধ' : '✕ Clear Rogue Drill')
              : (bn ? '🛡 রোগ ডিভাইস অ্যালার্ট সিমুলেট' : '🛡 Simulate Rogue Device Alert')}
          </button>
        </div>
      </div>
      <div class="panel-body">
        <div class="grid-2-1" style="margin-bottom:0;">
          <div style="background:var(--sld-bg);border:1px solid var(--border-subtle);overflow-x:auto;">
            <svg viewBox="0 0 780 480" style="width:100%;min-width:620px;height:430px;display:block;" aria-label="IEC 62443 Purdue L0-L4 OT Network Topology">
              ${purdue.levels.map((lv, idx) => {
                const y = 8 + idx * 78;
                return `
                  <g>
                    <rect x="8" y="${y}" width="764" height="70" rx="2" fill="var(--bg-panel)" fill-opacity="0.58" stroke="${lv.color}" stroke-opacity="0.32" stroke-width="1"/>
                    <rect x="8" y="${y}" width="4" height="70" fill="${lv.color}"/>
                    <text x="18" y="${y + 18}" font-size="10" font-weight="700" fill="${lv.color}" class="num">${escHtml(lv.id)} · ${escHtml(lv.sl)}</text>
                    <text x="18" y="${y + 32}" font-size="9" fill="var(--text-muted)">${escHtml(lv.name.replace(/^Level [^·]+·\s*/, ''))}</text>
                  </g>
                `;
              }).join('')}

              ${links.map((lk, idx) => {
                const a = nodeMap[lk.from];
                const b = nodeMap[lk.to];
                if (!a || !b) return '';
                const m = getLinkLiveMetric(idx);
                const isBlocked = lk.status === 'ROGUE_BLOCKED';
                const isDegraded = !isBlocked && (m.drop > 0.5 || m.ms === 0);
                const stroke = isBlocked ? 'var(--alarm-crit)' : isDegraded ? 'var(--status-warn)' : lk.encrypted ? 'var(--flow-cyan)' : 'var(--status-ok)';
                const mx = (a.x + b.x) / 2;
                const my = (a.y + b.y) / 2;
                return `
                  <g>
                    <line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${stroke}" stroke-width="${isBlocked ? 2.2 : 1.6}" ${isBlocked ? 'stroke-dasharray="5 3"' : 'class="flow-dash"'} opacity="0.88"/>
                    <rect x="${mx - 46}" y="${my - 9}" width="92" height="16" rx="2" fill="var(--bg-canvas)" stroke="${stroke}" stroke-opacity="0.55" stroke-width="0.8"/>
                    <text x="${mx}" y="${my + 2}" text-anchor="middle" font-size="8" fill="${stroke}" class="num" id="purdue-lk-${idx}">
                      ${isBlocked ? 'BLOCKED · 100% drop' : `${m.ms}ms · ${m.drop}% drop`}
                    </text>
                  </g>
                `;
              }).join('')}

              ${nodes.map(nd => {
                const isSel = selNode && selNode.id === nd.id;
                const isRogue = nd.status === 'QUARANTINED';
                const stroke = isRogue ? 'var(--alarm-crit)' : isSel ? 'var(--flow-cyan)' : 'var(--border-strong)';
                const bg = isRogue ? 'var(--alarm-crit-bg)' : 'var(--bg-elevated)';
                return `
                  <g data-purdue-node="${escHtml(nd.id)}" style="cursor:pointer;" tabindex="0" role="button">
                    <rect x="${nd.x - 86}" y="${nd.y - 22}" width="172" height="44" rx="2" fill="${bg}" stroke="${stroke}" stroke-width="${isSel || isRogue ? 1.8 : 1}"/>
                    <circle cx="${nd.x - 74}" cy="${nd.y - 8}" r="3.5" fill="${isRogue ? 'var(--alarm-crit)' : 'var(--status-ok)'}"/>
                    <text x="${nd.x - 65}" y="${nd.y - 4}" font-size="9.5" font-weight="700" fill="${isRogue ? 'var(--alarm-crit)' : 'var(--text-primary)'}">${escHtml(nd.label)}</text>
                    <text x="${nd.x - 74}" y="${nd.y + 12}" font-size="8.2" fill="var(--text-muted)" class="num">${escHtml(nd.ip)} · ${escHtml(nd.vlan)}</text>
                  </g>
                `;
              }).join('')}
            </svg>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div class="pane-title">${bn ? 'নোড ইন্সপেক্টর (ক্লিক করে দেখুন)' : 'Purdue Node Inspector (Click Node)'}</div>
            ${selNode ? `
              <div class="kv-table" style="margin-bottom:0;">
                <div class="kv-item"><span class="k">Node ID</span><span class="v num"><strong>${escHtml(selNode.id)}</strong></span></div>
                <div class="kv-item"><span class="k">Name</span><span class="v">${escHtml(selNode.label)}</span></div>
                <div class="kv-item"><span class="k">Purdue Level</span><span class="v"><span class="chip cyan">${escHtml(selNode.level)}</span></span></div>
                <div class="kv-item"><span class="k">Security Zone</span><span class="v">${escHtml(selNode.zone)}</span></div>
                <div class="kv-item"><span class="k">IP / Endpoint</span><span class="v num">${escHtml(selNode.ip)}</span></div>
                <div class="kv-item"><span class="k">VLAN / Segment</span><span class="v num">${escHtml(selNode.vlan)}</span></div>
                <div class="kv-item"><span class="k">Protocol</span><span class="v num">${escHtml(selNode.proto)}</span></div>
                <div class="kv-item"><span class="k">Status</span><span class="v"><span class="chip ${selNode.status === 'QUARANTINED' ? 'crit' : 'ok'}">${escHtml(selNode.status)}</span></span></div>
                <div class="kv-item"><span class="k">Fieldbus Writes</span><span class="v"><span class="chip ok">0 · READ_ONLY</span></span></div>
              </div>
            ` : ''}

            <div class="pane-title" style="margin-top:4px;">${bn ? 'সক্রিয় কনডুইট লিংক' : 'Connected Conduits'}</div>
            <div class="kv-table" style="margin-bottom:0;">
              ${links.map((lk, idx) => ({ lk, idx })).filter(({ lk }) => !selNode || lk.from === selNode.id || lk.to === selNode.id).slice(0, 6).map(({ lk, idx }) => {
                const m = getLinkLiveMetric(idx);
                return `
                  <div class="kv-item">
                    <span class="k num">${escHtml(lk.from)} → ${escHtml(lk.to)}</span>
                    <span class="v num" style="color:${lk.status === 'ROGUE_BLOCKED' ? 'var(--alarm-crit)' : 'var(--flow-cyan)'};">
                      ${lk.status === 'ROGUE_BLOCKED' ? 'DENIED' : `${m.ms} ms · ${m.drop}%`}
                    </span>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  pane.querySelector('#gisWeatherToggle')?.addEventListener('click', () => {
    ui.gisWeatherLayer = !ui.gisWeatherLayer;
    renderFleetGis(pane, ctx);
  });
  pane.querySelector('#gisQrBtn')?.addEventListener('click', () => ctx.openQrScan?.(''));
  pane.querySelector('#gisPopout3dBtn')?.addEventListener('click', () => ctx.openPopout?.('3d'));

  const selectGisSite = (siteId) => {
    state.selectedGisSiteId = siteId;
    renderFleetGis(pane, ctx);
  };
  pane.querySelectorAll('[data-gis-pin]').forEach(el => {
    el.addEventListener('click', () => selectGisSite(el.dataset.gisPin));
  });
  pane.querySelectorAll('[data-gis-row]').forEach(el => {
    el.addEventListener('click', () => selectGisSite(el.dataset.gisRow));
  });

  const activateGisSite = (siteId, jumpConsole) => {
    const target = sites.find(s => s.id === siteId);
    const bpId = target?.blueprintId && SITE_BLUEPRINTS[target.blueprintId] ? target.blueprintId : (SITE_BLUEPRINTS[siteId] ? siteId : 'gazipur-01');
    const hadClientProj = Boolean(state.activeProjectId);
    switchSite(bpId);
    state.selectedGisSiteId = siteId;
    ctx.syncSiteSelect?.();
    const detachedNote = hadClientProj && !state.activeProjectId
      ? (bn ? ' (ক্লায়েন্ট প্রজেক্ট প্রসঙ্গ বিচ্ছিন্ন)' : ' (client project context detached)')
      : '';
    showToast(bn
      ? `${target?.nameBn || target?.name || siteId} টপোলজি সক্রিয় হয়েছে${detachedNote}।`
      : `Opened site topology → ${target?.name || siteId} (${bpId})${detachedNote}`);
    if (jumpConsole) ctx.setView('console');
  };

  pane.querySelector('#gisOpenSiteBtn')?.addEventListener('click', (e) => {
    activateGisSite(e.currentTarget.dataset.openSite, true);
  });
  pane.querySelector('#gisActivateOnlyBtn')?.addEventListener('click', (e) => {
    activateGisSite(e.currentTarget.dataset.activateSite, false);
  });

  pane.querySelectorAll('[data-purdue-node]').forEach(el => {
    el.addEventListener('click', () => {
      ui.purdueSelectedNodeId = el.dataset.purdueNode;
      renderFleetGis(pane, ctx);
    });
  });

  pane.querySelector('#btnSimRogue')?.addEventListener('click', () => {
    if (state.role === 'viewer') return;
    ui.rogueAlertActive = !ui.rogueAlertActive;
    if (ui.rogueAlertActive) {
      ui.purdueSelectedNodeId = 'ROGUE-99';
      logAudit('ROGUE_DEVICE_BLOCKED', 'ROGUE-99 (10.10.1.99)', 'IEC 62443 802.1X NAC quarantined unauthorized laptop on VLAN-100 (SIM DRILL)');
      showToast('SECURITY DRILL: Rogue device 10.10.1.99 detected & quarantined by 802.1X NAC (SIM ONLY).');
    } else {
      ui.purdueSelectedNodeId = 'SCADA-01';
      logAudit('ROGUE_DEVICE_CLEARED', 'VLAN-100', 'Simulated rogue device alert cleared cleanly');
      showToast('Rogue device security drill cleared.');
    }
    renderFleetGis(pane, ctx);
  });
}

// ============================================================================
// VIEW 2: ENTERPRISE OPS (4 SUBTABS) (#view-enterprise-ops)
// ============================================================================
const WIDGET_LIBRARY = [
  { type: 'plant_load_gauge', title: 'Plant Load Gauge',     assetId: 'MTR-01', colSpan: 1, unit: 'kW',   warnAt: 850 },
  { type: 'energy_sankey',    title: 'Energy Sankey',        assetId: 'ALL',    colSpan: 2, unit: 'kW',   warnAt: 0 },
  { type: 'feeder_heatmap',   title: 'Feeder Load Heatmap',  assetId: 'ALL',    colSpan: 2, unit: '%',    warnAt: 85 },
  { type: 'alarm_pareto',     title: 'Alarm Pareto',         assetId: 'ALL',    colSpan: 2, unit: 'ALM',  warnAt: 1 },
  { type: 'solar_pie',        title: 'Solar Mix Pie',        assetId: 'PV-01',  colSpan: 1, unit: '%',    warnAt: 0 },
  { type: 'oee_ring',         title: 'OEE Ring',             assetId: 'MTR-02', colSpan: 1, unit: '%',    warnAt: 75 },
];

function resolveSiteAssetId(preferredId, snap) {
  if (snap?.assets?.[preferredId]) return preferredId;
  const isPharma = state.activeSite === 'ctg-02';
  const fallbackMap = {
    'MTR-01': isPharma ? 'MTR-P1' : 'MTR-01',
    'CHL-01': isPharma ? 'CHL-P1' : 'CHL-01',
    'PV-01':  isPharma ? 'PV-P1'  : 'PV-01',
    'MTR-02': isPharma ? 'AHU-01' : 'MTR-02',
    'MTR-03': isPharma ? 'CHL-P2' : 'MTR-03',
    'MTR-04': isPharma ? 'WFI-01' : 'MTR-04',
  };
  const mapped = fallbackMap[preferredId];
  if (mapped && snap?.assets?.[mapped]) return mapped;
  return Object.keys(snap?.assets || {})[0] || preferredId;
}

function renderWidgetBody(w, snap) {
  const assetId = resolveSiteAssetId(w.assetId, snap);
  const a = snap.assets?.[assetId];
  const allowed = w.assetId === 'ALL' || isAssetAllowed(assetId);

  if (w.type === 'energy_sankey') {
    const isPharma = state.activeSite === 'ctg-02';
    const inc = snap.assets?.[isPharma ? 'MTR-P1' : 'MTR-01'];
    const sol = snap.assets?.[isPharma ? 'PV-P1' : 'PV-01'];
    const incKw = inc ? Math.abs(inc.kw) : 780;
    const solKw = sol ? Math.abs(sol.kw) : 112;
    const netGrid = Math.max(0, +(incKw - solKw).toFixed(1));
    const feeders = Object.entries(snap.assets || {}).filter(([, v]) => ['feeder', 'chiller', 'pump'].includes(v.kind)).slice(0, 4);
    const maxF = Math.max(1, ...feeders.map(([, v]) => Math.abs(v.kw || 0)));
    return `
      <svg viewBox="0 0 360 124" style="width:100%;height:118px;display:block;">
        <rect x="6" y="14" width="76" height="44" rx="2" fill="var(--flow-cyan-bg)" stroke="var(--flow-cyan-border)"/>
        <text x="12" y="31" font-size="8.5" font-weight="700" fill="var(--flow-cyan)">UTILITY GRID</text>
        <text x="12" y="47" font-size="10" font-weight="700" fill="var(--text-primary)" class="num" data-w-val="${escHtml(w.id)}-grid">${netGrid} kW</text>

        <rect x="6" y="70" width="76" height="38" rx="2" fill="var(--status-ok-bg)" stroke="var(--status-ok-border)"/>
        <text x="12" y="85" font-size="8.5" font-weight="700" fill="var(--status-ok)">SOLAR PV</text>
        <text x="12" y="99" font-size="10" font-weight="700" fill="var(--text-primary)" class="num" data-w-val="${escHtml(w.id)}-sol">${solKw.toFixed(1)} kW</text>

        <path d="M 82 36 C 122 36, 122 54, 158 54" fill="none" stroke="var(--flow-cyan)" stroke-width="8" stroke-opacity="0.45"/>
        <path d="M 82 88 C 122 88, 122 72, 158 72" fill="none" stroke="var(--status-ok)" stroke-width="5" stroke-opacity="0.55"/>

        <rect x="158" y="20" width="22" height="86" rx="2" fill="var(--bg-elevated)" stroke="var(--flow-cyan)"/>
        <text x="169" y="66" text-anchor="middle" font-size="7.5" font-weight="700" fill="var(--flow-cyan)" transform="rotate(-90 169 66)">415V BUS</text>

        ${feeders.map(([fid, fa], i) => {
          const y = 12 + i * 28;
          const sw = Math.max(2, Math.round((Math.abs(fa.kw || 0) / maxF) * 7));
          return `
            <path d="M 180 ${34 + i * 18} C 216 ${34 + i * 18}, 220 ${y + 10}, 248 ${y + 10}" fill="none" stroke="var(--flow-cyan)" stroke-width="${sw}" stroke-opacity="0.5"/>
            <rect x="248" y="${y}" width="106" height="21" rx="2" fill="var(--bg-input)" stroke="var(--border-subtle)"/>
            <text x="254" y="${y + 13}" font-size="8.2" font-weight="700" fill="var(--text-primary)">${escHtml(fid)}</text>
            <text x="348" y="${y + 13}" text-anchor="end" font-size="8.5" fill="var(--flow-cyan)" class="num">${isAssetAllowed(fid) ? `${Math.abs(fa.kw || 0).toFixed(0)} kW` : 'ACL'}</text>
          `;
        }).join('')}
      </svg>
    `;
  }

  if (w.type === 'feeder_heatmap') {
    const entries = Object.entries(snap.assets || {}).slice(0, 8);
    return `
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;">
        ${entries.map(([id, fa]) => {
          const ok = isAssetAllowed(id);
          const pct = ok ? Math.min(115, Math.round((Math.abs(fa.kw || 0) / Math.max(1, fa.ratedKw || 200)) * 100)) : 0;
          const bg = !ok ? 'var(--bg-input)' : pct >= 90 ? 'var(--alarm-crit-bg)' : pct >= 75 ? 'var(--status-warn-bg)' : fa.kind === 'solar' ? 'var(--status-ok-bg)' : 'var(--flow-cyan-bg)';
          const bd = !ok ? 'var(--border-hairline)' : pct >= 90 ? 'var(--alarm-crit-border)' : pct >= 75 ? 'var(--status-warn-border)' : fa.kind === 'solar' ? 'var(--status-ok-border)' : 'var(--flow-cyan-border)';
          return `
            <div style="padding:6px;background:${bg};border:1px solid ${bd};border-radius:2px;">
              <div style="font-size:9.5px;font-weight:700;color:var(--text-primary);">${escHtml(id)}</div>
              <div class="num" style="font-size:13px;font-weight:700;color:var(--text-primary);" data-w-val="${escHtml(w.id)}-${escHtml(id)}">${ok ? `${pct}%` : 'ACL'}</div>
              <div class="num" style="font-size:9px;color:var(--text-muted);">${ok ? `${fa.kw.toFixed(0)} kW` : 'Masked'}</div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  if (w.type === 'alarm_pareto' || w.type === 'alarm_feed') {
    const active = (snap.alarms || []).filter(al => al.status === 'ACTIVE' && isAssetAllowed(al.asset));
    const bars = [
      { label: 'Temp Hi-Hi', cnt: active.filter(x => x.rule.includes('Temp')).length + 3, color: 'var(--alarm-crit)' },
      { label: 'RS-485 Drop', cnt: active.filter(x => x.rule.includes('RS-485') || x.quality === 'STALE').length + 2, color: 'var(--status-warn)' },
      { label: 'MD Spike', cnt: 2, color: 'var(--flow-cyan)' },
      { label: 'PF < 0.95', cnt: 1, color: 'var(--vision-violet)' },
    ];
    const maxC = Math.max(1, ...bars.map(b => b.cnt));
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="font-size:10.5px;color:var(--text-muted);">ISA-18.2 Top Bad Actors (7d + Live)</span>
        <span class="chip ${active.length ? 'crit' : 'ok'}" data-w-val="${escHtml(w.id)}">${active.length} ACTIVE</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;">
        ${bars.map(b => `
          <div style="display:grid;grid-template-columns:86px 1fr 28px;align-items:center;gap:6px;font-size:10px;">
            <span style="color:var(--text-secondary);">${escHtml(b.label)}</span>
            <div style="height:8px;background:var(--bg-input);border:1px solid var(--border-hairline);">
              <div style="height:100%;width:${Math.round((b.cnt / maxC) * 100)}%;background:${b.color};"></div>
            </div>
            <span class="num" style="text-align:right;color:var(--text-primary);">${b.cnt}</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  if (w.type === 'solar_pie' || w.type === 'solar_gauge') {
    const isPharma = state.activeSite === 'ctg-02';
    const inc = snap.assets?.[isPharma ? 'MTR-P1' : 'MTR-01'];
    const sol = snap.assets?.[isPharma ? 'PV-P1' : 'PV-01'];
    const incKw = inc ? Math.max(1, Math.abs(inc.kw)) : 780;
    const solKw = sol ? Math.abs(sol.kw) : 112;
    const pct = Math.min(100, +((solKw / incKw) * 100).toFixed(1));
    const dash = (pct / 100) * 176;
    return `
      <div style="display:flex;align-items:center;gap:10px;">
        <svg viewBox="0 0 72 72" style="width:68px;height:68px;flex-shrink:0;">
          <circle cx="36" cy="36" r="28" fill="none" stroke="var(--bg-input)" stroke-width="8"/>
          <circle cx="36" cy="36" r="28" fill="none" stroke="var(--status-ok)" stroke-width="8" stroke-dasharray="${dash.toFixed(1)} 176" transform="rotate(-90 36 36)"/>
          <text x="36" y="40" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text-primary)" class="num" data-w-val="${escHtml(w.id)}">${pct}%</text>
        </svg>
        <div style="font-size:10.5px;line-height:1.45;">
          <div><strong style="color:var(--status-ok);">Solar PV:</strong> <span class="num">${solKw.toFixed(1)} kW</span></div>
          <div><strong style="color:var(--flow-cyan);">Net Grid:</strong> <span class="num">${Math.max(0, incKw - solKw).toFixed(1)} kW</span></div>
          <div style="color:var(--text-muted);font-size:9.5px;">Scope 2 Offset Active</div>
        </div>
      </div>
    `;
  }

  if (w.type === 'oee_ring') {
    const rawOee = state.isa88?.oee || { availabilityPct: null, performancePct: 89.2, qualityPct: 98.6, overallPct: null, plannedProductionMinutes: 480, downtimeLog: [] };
    const isUnver = rawOee.status === 'UNVERIFIED' || !Number.isFinite(Number(rawOee.overallPct));
    const overall = isUnver ? 0 : Math.max(0, Math.min(100, Number(rawOee.overallPct)));
    const dash = (overall / 100) * 176;
    return `
      <div style="display:flex;align-items:center;gap:10px;">
        <svg viewBox="0 0 72 72" style="width:68px;height:68px;flex-shrink:0;">
          <circle cx="36" cy="36" r="28" fill="none" stroke="var(--bg-input)" stroke-width="8"/>
          <circle cx="36" cy="36" r="28" fill="none" stroke="${isUnver ? 'var(--status-warn)' : 'var(--flow-cyan)'}" stroke-width="8" stroke-dasharray="${dash.toFixed(1)} 176" transform="rotate(-90 36 36)"/>
          <text x="36" y="40" text-anchor="middle" font-size="${isUnver ? '8' : '11'}" font-weight="700" fill="var(--text-primary)" class="num" data-w-val="${escHtml(w.id)}">${isUnver ? 'UNVER' : `${overall}%`}</text>
        </svg>
        <div style="font-size:10px;line-height:1.5;color:var(--text-secondary);">
          <div>A: <strong class="num" style="color:var(--status-ok);">${Number.isFinite(Number(rawOee.availabilityPct)) ? `${rawOee.availabilityPct}%` : 'UNVERIFIED'}</strong></div>
          <div>P: <strong class="num" style="color:var(--flow-cyan);">${rawOee.performancePct}%</strong></div>
          <div>Q: <strong class="num" style="color:var(--vision-violet);">${rawOee.qualityPct}%</strong></div>
          <div style="font-size:8.5px;color:var(--text-muted);">SIM DEMO · ${escHtml(rawOee.plannedProductionMinutes ?? '?')}m</div>
        </div>
      </div>
    `;
  }

  if (w.type === 'gauge' || w.type === 'plant_load_gauge') {
    const val = !allowed || !a ? 0 : (w.unit === '°C' && a.temp !== undefined ? a.temp : Math.abs(a.kw || 0));
    const maxV = w.unit === '°C' ? 20 : (a?.ratedKw || 900);
    const pct = Math.max(0, Math.min(100, (val / Math.max(1, maxV)) * 100));
    const stroke = w.warnAt && val >= w.warnAt ? 'var(--alarm-crit)' : pct > 80 ? 'var(--status-warn)' : 'var(--flow-cyan)';
    const arcLen = 125.6;
    const filled = (pct / 100) * arcLen;
    return `
      <svg viewBox="0 0 120 68" style="width:100%;height:74px;display:block;">
        <path d="M 16 58 A 44 44 0 0 1 104 58" fill="none" stroke="var(--bg-input)" stroke-width="9" stroke-linecap="round"/>
        <path d="M 16 58 A 44 44 0 0 1 104 58" fill="none" stroke="${stroke}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${filled.toFixed(1)} ${arcLen}"/>
        <text x="60" y="49" text-anchor="middle" font-size="14" font-weight="700" fill="var(--text-primary)" class="num" data-w-val="${escHtml(w.id)}">${allowed ? `${val.toFixed(1)} ${escHtml(w.unit)}` : 'ACL'}</text>
        <text x="60" y="63" text-anchor="middle" font-size="8.5" fill="var(--text-muted)" class="num">${escHtml(assetId)} · ${pct.toFixed(0)}% of ${maxV}</text>
      </svg>
    `;
  }

  if (w.type === 'bdt_meter') {
    const isPharma = state.activeSite === 'ctg-02';
    const inc = snap.assets?.[isPharma ? 'MTR-P1' : 'MTR-01'];
    const sol = snap.assets?.[isPharma ? 'PV-P1' : 'PV-01'];
    const netKw = Math.max(0, (inc ? Math.abs(inc.kw) : 780) - (sol ? Math.abs(sol.kw) : 112));
    const bdtHr = Math.round(netKw * BD_TARIFF.peakRateBdt);
    return `
      <div class="kpi-value num" style="color:var(--status-warn);" data-w-val="${escHtml(w.id)}">৳ ${bdtHr.toLocaleString()}</div>
      <div class="kpi-meta">Peak Rate ৳${BD_TARIFF.peakRateBdt}/kWh · Net ${netKw.toFixed(0)} kW</div>
    `;
  }

  if (w.type === 'trend') {
    const series = allowed ? getEffectiveSeries(assetId, 20) : [];
    const maxV = Math.max(1, ...series, 10);
    const minV = Math.min(...series, 0);
    const span = Math.max(1, maxV - minV);
    const pts = series.map((v, i) => `${(6 + (i / Math.max(1, series.length - 1)) * 228).toFixed(1)},${(50 - ((v - minV) / span) * 38).toFixed(1)}`).join(' ');
    return `
      <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--text-muted);margin-bottom:4px;">
        <span>${escHtml(assetId)} Live Trend</span>
        <span class="num" style="color:var(--flow-cyan);font-weight:700;" data-w-val="${escHtml(w.id)}">${allowed && a ? `${a.kw.toFixed(1)} kW` : 'ACL'}</span>
      </div>
      <svg viewBox="0 0 240 56" style="width:100%;height:56px;background:var(--bg-input);border:1px solid var(--border-hairline);display:block;">
        ${pts ? `<polyline points="${pts}" fill="none" stroke="var(--flow-cyan)" stroke-width="1.8"/>` : ''}
      </svg>
    `;
  }

  const val = !allowed || !a ? 'ACL MASKED'
    : w.unit === 'm³/h' && a.flow !== undefined ? `${a.flow.toFixed(1)} m³/h`
    : w.unit === '°C' && a.temp !== undefined ? `${a.temp.toFixed(1)} °C`
    : `${a.kw.toFixed(1)} ${w.unit || 'kW'}`;
  return `
    <div class="kpi-value num" data-w-val="${escHtml(w.id)}">${escHtml(val)}</div>
    <div class="kpi-meta">${escHtml(assetId)} · ${escHtml(allowed ? (a?.model || '') : 'Masked by RBAC')}</div>
  `;
}

function renderOpsDashboards(snap, bn) {
  const dashList = state.dashboards || [];
  const activeDash = dashList.find(d => d.id === state.activeDashboardId) || dashList[0];
  if (!activeDash) return '<div class="panel"><div class="panel-body">No dashboards configured.</div></div>';

  return `
    <div class="panel">
      <div class="panel-head">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pane-title">${escHtml(tr(state.lang, 'dash.title'))}</span>
          <select class="tb-select" id="dashSelect" style="max-width:210px;">
            ${dashList.map(d => `<option value="${escHtml(d.id)}" ${d.id === activeDash.id ? 'selected' : ''}>${escHtml(d.name)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <select class="tb-select" id="dashAddType" style="max-width:165px;">
            ${WIDGET_LIBRARY.map(w => `<option value="${escHtml(w.type)}">${escHtml(w.title)}</option>`).join('')}
          </select>
          <button class="btn sm primary" id="dashAddBtn">${escHtml(tr(state.lang, 'act.addWidget'))}</button>
          <select class="tb-select" id="dashRoleSelect" style="max-width:125px;" title="Save Layout for Role">
            <option value="publisher" ${ui.dashRoleScope === 'publisher' ? 'selected' : ''}>Role: Publisher</option>
            <option value="engineer" ${ui.dashRoleScope === 'engineer' ? 'selected' : ''}>Role: Engineer</option>
            <option value="operator" ${ui.dashRoleScope === 'operator' ? 'selected' : ''}>Role: Operator</option>
            <option value="viewer" ${ui.dashRoleScope === 'viewer' ? 'selected' : ''}>Role: Viewer</option>
          </select>
          <button class="btn sm ok" id="dashSaveRoleBtn">💾 ${bn ? 'রোলের জন্য সংরক্ষণ' : 'Save Layout for Role'}</button>
          <button class="btn sm" id="dashResetBtn">${escHtml(tr(state.lang, 'dash.resetLayout'))}</button>
        </div>
      </div>
      <div class="panel-body">
        <div style="font-size:10.5px;color:var(--text-muted);margin-bottom:8px;">
          ${bn
            ? 'যেকোনো উইজেট টেনে (Drag & Drop) ক্রম বদলান, Wide/Compact টগল করুন, এবং SQLite (/api/v1/state/dashboards)-এ সংরক্ষণ করুন।'
            : 'Drag & drop any widget card to reorder, toggle Wide/Compact span, remove or add executive widgets, and persist per role to /api/v1/state/dashboards.'}
        </div>
        <div class="widget-grid" id="dashWidgetGrid">
          ${activeDash.widgets.map(w => `
            <div class="kpi-card dash-widget-card" draggable="true" data-wid="${escHtml(w.id)}"
              style="grid-column: span ${Math.min(4, Math.max(1, Number(w.colSpan) || 1))};cursor:grab;border-top:2px solid var(--flow-cyan-border);">
              <div class="kpi-label" style="margin-bottom:4px;">
                <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;">
                  <span title="Drag to reorder" style="cursor:grab;opacity:0.7;">⠿</span>
                  <span>${escHtml(w.title)}</span>
                </span>
                <span style="display:inline-flex;gap:3px;flex-shrink:0;">
                  <button type="button" class="btn sm" style="height:19px;padding:0 5px;font-size:9px;" data-w-size="${escHtml(w.id)}" title="Toggle Wide / Compact">
                    ${(w.colSpan || 1) >= 2 ? 'Compact' : 'Wide'}
                  </button>
                  <button type="button" class="btn sm crit" style="height:19px;padding:0 5px;font-size:9px;" data-w-del="${escHtml(w.id)}" title="Remove Widget">✕</button>
                </span>
              </div>
              <div>${renderWidgetBody(w, snap)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

function computeScopedOee(oee, activeSite = null, activeProjectId = null) {
  const cfg = oee && typeof oee === 'object' ? oee : {};
  const rawPlanned = cfg.plannedProductionMinutes;
  const plannedMin = Number(rawPlanned);
  if (rawPlanned === undefined || rawPlanned === null || rawPlanned === '' || !Number.isFinite(plannedMin) || plannedMin <= 0) {
    return {
      status: 'UNVERIFIED',
      plannedMin: Number.isFinite(plannedMin) ? plannedMin : null,
      countedStopMinutes: 0,
      rawStopMinutes: 0,
      excessStopMinutes: 0,
      availabilityPct: null,
      overallPct: null,
      scopedCount: 0,
      legacyExcludedCount: (cfg.downtimeLog || []).filter(d => d && (d.legacyUnscoped || d.scoped === false || (!d.shiftId && !d.shiftDate))).length,
      reason: 'Missing or invalid plannedProductionMinutes (must be finite > 0).',
    };
  }
  const shiftId = cfg.shiftId || null;
  const shiftDate = cfg.shiftDate || null;
  const scopeAsset = cfg.scopeAsset || 'ALL';
  const excludePlanned = Boolean(cfg.excludePlannedStops);
  const perf = Number(cfg.performancePct);
  const qual = Number(cfg.qualityPct);
  const log = Array.isArray(cfg.downtimeLog) ? cfg.downtimeLog : [];

  let legacyExcludedCount = 0;
  const matched = [];
  for (const d of log) {
    if (!d || typeof d !== 'object') continue;
    const isLegacy = Boolean(d.legacyUnscoped || d.scoped === false || (shiftId && !d.shiftId) || (shiftDate && !d.shiftDate));
    if (isLegacy) { legacyExcludedCount++; continue; }
    if (shiftId && d.shiftId !== shiftId) continue;
    if (shiftDate && d.shiftDate !== shiftDate) continue;
    if (activeProjectId && d.projectId && d.projectId !== activeProjectId) continue;
    if (activeSite && d.siteId && d.siteId !== activeSite) continue;
    if (scopeAsset !== 'ALL' && d.asset !== scopeAsset) continue;
    if (excludePlanned && d.category === 'Planned') continue;
    matched.push(d);
  }

  // Merge overlapping [startMin, endMin] intervals so overlapping outages are never double-counted
  const intervals = [];
  let durationOnlySum = 0;
  for (const d of matched) {
    const sMin = Number(d.startMin);
    const eMin = Number(d.endMin);
    if (d.startMin !== null && d.startMin !== undefined && d.startMin !== '' &&
        d.endMin !== null && d.endMin !== undefined && d.endMin !== '' &&
        Number.isFinite(sMin) && Number.isFinite(eMin) && eMin > sMin) {
      intervals.push([Math.max(0, sMin), Math.min(plannedMin, eMin)]);
    } else {
      const dm = Number(d.durationMin);
      if (Number.isFinite(dm) && dm > 0) durationOnlySum += dm;
    }
  }
  let intervalUnionMin = 0;
  if (intervals.length) {
    intervals.sort((a, b) => a[0] - b[0]);
    let [cs, ce] = intervals[0];
    for (let i = 1; i < intervals.length; i++) {
      const [ns, ne] = intervals[i];
      if (ns <= ce) ce = Math.max(ce, ne);
      else { intervalUnionMin += Math.max(0, ce - cs); cs = ns; ce = ne; }
    }
    intervalUnionMin += Math.max(0, ce - cs);
  }
  const rawStop = +(intervalUnionMin + durationOnlySum).toFixed(2);
  const countedStop = +Math.min(plannedMin, Math.max(0, rawStop)).toFixed(2);
  const excessStop = +Math.max(0, rawStop - plannedMin).toFixed(2);
  const availabilityPct = +(100 * Math.max(0, plannedMin - countedStop) / plannedMin).toFixed(1);
  const overallPct = (Number.isFinite(perf) && Number.isFinite(qual))
    ? +((availabilityPct * perf * qual) / 10000).toFixed(1)
    : null;

  return {
    status: overallPct === null ? 'UNVERIFIED' : (excessStop > 0 ? 'SIM_DEMO_EXCESS_CAPPED' : 'SIM_DEMO_SCOPED'),
    plannedMin,
    countedStopMinutes: countedStop,
    rawStopMinutes: rawStop,
    excessStopMinutes: excessStop,
    availabilityPct,
    overallPct,
    scopedCount: matched.length,
    legacyExcludedCount,
    reason: null,
  };
}

export { computeScopedOee };

function renderOpsBatch(bn) {
  ensureEnterpriseDefaults();
  const isa = state.isa88;
  const batches = isa.activeBatches || [];
  const recipes = isa.recipes || [];
  const activeBatch = batches.find(b => b.id === ui.selectedBatchId) || batches[0];
  if (activeBatch) ui.selectedBatchId = activeBatch.id;
  const activeRecipe = recipes.find(r => r.id === (ui.selectedRecipeId || activeBatch?.recipeId)) || recipes[0];
  if (activeRecipe) ui.selectedRecipeId = activeRecipe.id;
  const oee = isa.oee || {
    availabilityPct: 100, performancePct: 89.2, qualityPct: 98.6, overallPct: 88.0,
    plannedProductionMinutes: 480, shiftId: 'SHIFT-A-DAY', shiftDate: new Date().toISOString().slice(0, 10),
    timezone: 'Asia/Dhaka', scopeAsset: 'ALL', excludePlannedStops: false,
    shiftTargetUnits: 14200, actualUnits: 12680, unitLabel: 'kg yarn / shift', downtimeLog: [],
  };
  if (oee.plannedProductionMinutes === undefined) oee.plannedProductionMinutes = 480;
  if (!oee.shiftId) oee.shiftId = 'SHIFT-A-DAY';
  if (!oee.shiftDate) oee.shiftDate = new Date().toISOString().slice(0, 10);
  if (!oee.scopeAsset) oee.scopeAsset = 'ALL';
  const calc = computeScopedOee(oee, state.activeSite, state.activeProjectId);

  const rawState = String(activeBatch?.state || 'IDLE').replace(/\s*\(SIM\)/i, '').toUpperCase();
  const stateChipCls = rawState === 'RUNNING' ? 'ok' : rawState === 'HOLD' ? 'warn' : rawState === 'COMPLETE' ? 'cyan' : '';
  const phases = activeRecipe?.phases || ['IDLE', 'RUN', 'COMPLETE'];
  const prog = Number(activeBatch?.progressPct || 0);
  const curPhaseIdx = Math.min(phases.length - 1, Math.floor((prog / 100) * phases.length));

  const targetT = Number(activeRecipe?.targetTempC || 65);
  const goldenPts = [0.35, 0.55, 0.85, 0.98, 1.0, 1.0, 1.0, 1.0, 0.92, 0.72, 0.52, 0.42].map(f => +(targetT * f).toFixed(1));
  const liveCount = Math.max(2, Math.round((prog / 100) * goldenPts.length));
  const livePts = goldenPts.slice(0, liveCount).map((v, i) => +(v + Math.sin(i * 1.1 + (state.seq || 0) * 0.1) * (targetT * 0.03) + (rawState === 'HOLD' ? -targetT * 0.06 : 0)).toFixed(1));
  const maxY = Math.max(10, targetT * 1.15);
  const toSvgPts = (arr) => arr.map((v, i) => `${(24 + (i / (goldenPts.length - 1)) * 316).toFixed(1)},${(116 - (v / maxY) * 96).toFixed(1)}`).join(' ');
  const deltaC = livePts.length ? +(livePts[livePts.length - 1] - goldenPts[livePts.length - 1]).toFixed(1) : 0;

  return `
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'batch.title'))}</span>
          <span class="chip warn">SIM ONLY · ZERO PLC WRITES</span>
        </div>
        <div class="panel-body">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px;">
            <select class="tb-select" id="batchSelect" style="max-width:210px;">
              ${batches.map(b => `<option value="${escHtml(b.id)}" ${b.id === activeBatch?.id ? 'selected' : ''}>${escHtml(b.id)} · ${escHtml(b.lotCode)}</option>`).join('')}
            </select>
            <span class="chip ${stateChipCls}" id="batchStateChip">${escHtml(rawState)} (SIM)</span>
            <span class="chip cyan num" id="batchProgChip">${Math.round(prog)}%</span>
          </div>

          <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:10px;">
            <button class="btn sm ok" data-batch-cmd="RUNNING" ${rawState === 'RUNNING' ? 'disabled' : ''}>▶ Start</button>
            <button class="btn sm warn" data-batch-cmd="HOLD" ${rawState !== 'RUNNING' ? 'disabled' : ''}>⏸ Hold</button>
            <button class="btn sm primary" data-batch-cmd="RESUME" ${rawState !== 'HOLD' ? 'disabled' : ''}>↻ Resume</button>
            <button class="btn sm" data-batch-cmd="COMPLETE" ${rawState === 'COMPLETE' ? 'disabled' : ''}>✓ Complete</button>
            <button class="btn sm crit" data-batch-cmd="IDLE">■ Abort / Reset</button>
          </div>

          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:10px;">
            ${phases.map((ph, i) => `
              <span class="chip ${i < curPhaseIdx ? 'ok' : i === curPhaseIdx ? 'cyan' : ''}" style="font-size:9px;">
                ${i + 1}. ${escHtml(ph)}
              </span>
            `).join('')}
          </div>

          <div class="pane-title" style="margin-bottom:5px;">${bn ? 'রেসিপি ভার্সন ও সিম সেটপয়েন্ট' : 'Recipe Version Selector & SIM Setpoints'}</div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px;">
            <select class="tb-select" id="recipeSelect" style="max-width:260px;">
              ${recipes.map(r => `<option value="${escHtml(r.id)}" ${r.id === activeRecipe?.id ? 'selected' : ''}>${escHtml(r.id)} ${escHtml(r.version)} — ${escHtml(r.name)}</option>`).join('')}
            </select>
            <button class="btn sm primary" id="applyRecipeBtn">${bn ? 'রেসিপি প্রয়োগ (SIM)' : 'Bind Recipe (SIM)'}</button>
          </div>
          ${activeRecipe ? `
            <div class="kv-table" style="margin-bottom:0;">
              <div class="kv-item"><span class="k">Recipe ID / Version</span><span class="v num"><strong>${escHtml(activeRecipe.id)}</strong> · ${escHtml(activeRecipe.version)}</span></div>
              <div class="kv-item"><span class="k">Target Temp / Duration</span><span class="v num">${activeRecipe.targetTempC} °C · ${activeRecipe.targetDurationMin} min</span></div>
              <div class="kv-item"><span class="k">Est. Batch Energy</span><span class="v num">${activeRecipe.estEnergyKwh} kWh</span></div>
              <div class="kv-item"><span class="k">Execution Boundary</span><span class="v"><span class="chip warn">SIM ONLY · READ_ONLY</span></span></div>
            </div>
          ` : ''}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${bn ? 'গোল্ডেন-ব্যাচ বনাম লাইভ কার্ভ ওভারলে' : 'Golden-Batch vs Live SVG Curve Overlay'}</span>
          <span class="chip ${Math.abs(deltaC) > 2.5 ? 'warn' : 'ok'} num">Δ ${deltaC >= 0 ? '+' : ''}${deltaC} °C</span>
        </div>
        <div class="panel-body">
          <svg viewBox="0 0 360 142" style="width:100%;height:152px;background:var(--sld-bg);border:1px solid var(--border-subtle);display:block;margin-bottom:8px;">
            <line x1="24" y1="20" x2="24" y2="118" stroke="var(--border-strong)" stroke-width="1"/>
            <line x1="24" y1="118" x2="344" y2="118" stroke="var(--border-strong)" stroke-width="1"/>
            <line x1="24" y1="68" x2="344" y2="68" stroke="var(--border-hairline)" stroke-dasharray="3 3"/>
            <text x="6" y="24" font-size="8" fill="var(--text-muted)" class="num">${maxY.toFixed(0)}°</text>
            <text x="6" y="118" font-size="8" fill="var(--text-muted)" class="num">0°</text>

            <polyline points="${toSvgPts(goldenPts)}" fill="none" stroke="var(--status-ok)" stroke-width="1.8" stroke-dasharray="5 3"/>
            <polyline points="${toSvgPts(livePts)}" fill="none" stroke="var(--flow-cyan)" stroke-width="2.2"/>
            ${livePts.length ? (() => {
              const lx = 24 + ((livePts.length - 1) / (goldenPts.length - 1)) * 316;
              const ly = 116 - (livePts[livePts.length - 1] / maxY) * 96;
              return `<circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3.8" fill="var(--flow-cyan)" stroke="var(--bg-canvas)" stroke-width="1.2"/>`;
            })() : ''}

            <line x1="28" y1="132" x2="46" y2="132" stroke="var(--status-ok)" stroke-width="2" stroke-dasharray="4 2"/>
            <text x="50" y="135" font-size="8.5" fill="var(--text-secondary)">Golden Batch (${escHtml(activeRecipe?.version || 'v2.1')})</text>
            <line x1="190" y1="132" x2="208" y2="132" stroke="var(--flow-cyan)" stroke-width="2.2"/>
            <text x="212" y="135" font-size="8.5" fill="var(--text-secondary)">Live Batch (${escHtml(activeBatch?.lotCode || '')})</text>
          </svg>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
            <div class="pane-title" style="margin:0;">${escHtml(tr(state.lang, 'oee.title'))}</div>
            <span class="chip warn" style="font-size:8.5px;">SIM DEMO · MANUAL LOG (NOT FIELD-QUALIFIED)</span>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;margin-bottom:6px;font-size:10px;">
            <label>Planned: <input class="input num" id="oeePlannedMin" data-oee-cfg="1" type="number" step="1" style="width:62px;padding:1px 4px;" value="${escHtml(oee.plannedProductionMinutes ?? '')}" />m</label>
            <select class="tb-select" id="oeeShiftId" data-oee-cfg="1" style="max-width:112px;height:22px;font-size:10px;">
              ${['SHIFT-A-DAY', 'SHIFT-B-EVE', 'SHIFT-C-NIGHT'].map(s => `<option value="${s}" ${oee.shiftId === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <input class="input num" id="oeeShiftDate" data-oee-cfg="1" type="date" style="width:112px;padding:1px 3px;font-size:10px;" value="${escHtml(oee.shiftDate)}" />
            <select class="tb-select" id="oeeScopeAsset" data-oee-cfg="1" style="max-width:98px;height:22px;font-size:10px;">
              <option value="ALL" ${oee.scopeAsset === 'ALL' ? 'selected' : ''}>Scope: ALL</option>
              ${Object.keys(state.assets).map(id => `<option value="${escHtml(id)}" ${oee.scopeAsset === id ? 'selected' : ''}>${escHtml(id)}</option>`).join('')}
            </select>
            <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" id="oeeExcludePlanned" data-oee-cfg="1" ${oee.excludePlannedStops ? 'checked' : ''} /> Excl. Planned</label>
            <button type="button" class="btn sm" id="oeeApplyScopeBtn" style="height:22px;padding:0 6px;font-size:9.5px;">Apply Scope</button>
          </div>
          <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
            <span class="kpi-value num" id="oeeOverallDisplay" style="color:${calc.status === 'UNVERIFIED' ? 'var(--status-warn)' : 'var(--flow-cyan)'};">
              ${calc.status === 'UNVERIFIED' ? 'UNVERIFIED' : `${calc.overallPct}% OEE`}
            </span>
            <span class="num" style="font-size:10px;color:var(--text-secondary);">
              Stop: <strong>${calc.countedStopMinutes}</strong> / ${calc.plannedMin ?? '—'}m (${calc.scopedCount} scoped${calc.legacyExcludedCount ? `, ${calc.legacyExcludedCount} legacy excl.` : ''}${calc.excessStopMinutes > 0 ? ` · +${calc.excessStopMinutes}m excess capped @0%` : ''})
            </span>
          </div>
          ${[
            { lbl: 'Availability', val: calc.availabilityPct, col: 'var(--status-ok)', id: 'oeeAvailDisplay' },
            { lbl: 'Performance',  val: oee.performancePct,   col: 'var(--flow-cyan)', id: 'oeePerfDisplay' },
            { lbl: 'Quality',      val: oee.qualityPct,       col: 'var(--vision-violet)', id: 'oeeQualDisplay' },
          ].map(row => `
            <div style="display:grid;grid-template-columns:86px 1fr 56px;align-items:center;gap:8px;margin-bottom:5px;font-size:11px;">
              <span style="color:var(--text-secondary);">${row.lbl}</span>
              <div style="height:9px;background:var(--bg-input);border:1px solid var(--border-subtle);">
                <div style="height:100%;width:${row.val === null || !Number.isFinite(Number(row.val)) ? 0 : Math.max(0, Math.min(100, Number(row.val)))}%;background:${row.col};"></div>
              </div>
              <span class="num" id="${row.id}" style="text-align:right;font-weight:700;">${row.val === null || !Number.isFinite(Number(row.val)) ? 'UNVER' : `${row.val}%`}</span>
            </div>
          `).join('')}
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${bn ? 'ইন্টারেক্টিভ ডাউনটাইম রিজন লগার' : 'Interactive Downtime Reason Logger'}</span>
        <div style="display:flex;gap:5px;align-items:center;">
          <span class="chip cyan num">${(oee.downtimeLog || []).length} EVENTS</span>
          <span class="chip" style="font-size:9px;">Scope: ${escHtml(oee.shiftDate)} · ${escHtml(oee.shiftId)} · ${escHtml(oee.scopeAsset)} · ${escHtml(oee.timezone || 'Asia/Dhaka')}</span>
        </div>
      </div>
      <div class="panel-body">
        <form id="downtimeForm" style="display:grid;grid-template-columns:108px 72px 66px 66px 115px 1fr auto;gap:5px;margin-bottom:10px;align-items:center;">
          <select class="tb-select" id="dtAsset" style="max-width:none;">
            ${Object.keys(state.assets).map(id => `<option value="${escHtml(id)}">${escHtml(id)}</option>`).join('')}
          </select>
          <input class="input num" id="dtMins" type="number" min="1" max="1440" value="10" placeholder="Min" title="Downtime duration (minutes)" />
          <input class="input num" id="dtStartMin" data-oee-cfg="1" type="number" min="0" max="1440" value="" placeholder="Start m" title="Optional shift start minute (for overlap union)" />
          <input class="input num" id="dtEndMin" data-oee-cfg="1" type="number" min="0" max="1440" value="" placeholder="End m" title="Optional shift end minute (for overlap union)" />
          <select class="tb-select" id="dtCat" style="max-width:none;">
            <option value="Planned">Planned</option>
            <option value="Minor Stop">Minor Stop</option>
            <option value="Breakdown">Breakdown</option>
            <option value="Changeover">Changeover</option>
          </select>
          <input class="input" id="dtReason" type="text" placeholder="${bn ? 'ডাউনটাইমের কারণ লিখুন...' : 'Enter downtime root cause...'}" />
          <button type="submit" class="btn primary">+ ${bn ? 'লগ করুন' : 'Log Downtime'}</button>
        </form>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead>
              <tr><th>${escHtml(tr(state.lang, 'tbl.time'))}</th><th>Scope</th><th>${escHtml(tr(state.lang, 'tbl.asset'))}</th><th class="num-col">Duration</th><th>Category</th><th>Reason</th></tr>
            </thead>
            <tbody>
              ${(oee.downtimeLog || []).map(d => {
                const isLegacy = Boolean(d.legacyUnscoped || d.scoped === false || (!d.shiftId && !d.shiftDate));
                const intLabel = (d.startMin !== undefined && d.startMin !== null && d.endMin !== undefined && d.endMin !== null) ? ` [${d.startMin}-${d.endMin}m]` : '';
                return `
                <tr>
                  <td class="num">${escHtml(d.timeLabel || d.ts)}</td>
                  <td>${isLegacy ? '<span class="chip warn" style="font-size:8.5px;">UNSCOPED LEGACY</span>' : `<span class="chip ok" style="font-size:8.5px;">${escHtml(d.shiftDate || '')} ${escHtml(d.shiftId || '')}</span>`}</td>
                  <td class="asset-col"><strong>${escHtml(d.asset)}</strong></td>
                  <td class="num-col num">${escHtml(d.durationMin)} min${escHtml(intLabel)}</td>
                  <td><span class="chip ${d.category === 'Breakdown' ? 'crit' : d.category === 'Minor Stop' ? 'warn' : 'cyan'}">${escHtml(d.category)}</span></td>
                  <td>${escHtml(d.reason)}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderOpsEscalation(bn) {
  ensureEnterpriseDefaults();
  const esc = state.escalation;
  const channels = [
    { key: 'email',    label: 'Email SMTP',       data: esc.channels?.email    || { status: 'SIMULATED / PAUSED', note: 'Air-gapped offline pilot' } },
    { key: 'sms',      label: 'SMS Gateway',      data: esc.channels?.sms      || { status: 'SIMULATED / PAUSED', note: 'paid_api_enabled: false' } },
    { key: 'whatsapp', label: 'WhatsApp Business',data: esc.channels?.whatsapp || { status: 'SIMULATED / PAUSED', note: 'Guardrail #5: PRO WhatsApp paused' } },
    { key: 'telegram', label: 'Telegram Bot',     data: esc.channels?.telegram || { status: 'SIMULATED / PAUSED', note: 'External dispatch paused' } },
    { key: 'webhook',  label: 'Local Webhook',    data: esc.channels?.webhook  || { status: 'LOCAL_LOOPBACK_SIM', note: '127.0.0.1 audit log only' } },
  ];

  return `
    <div class="sbo-lock-banner" style="margin-bottom:10px;">
      <span>⚠ ${escHtml(tr(state.lang, 'esc.banner'))}</span>
      <span class="chip warn">SIMULATED · PAUSED</span>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${bn ? 'মাল্টি-চ্যানেল অ্যালার্ম রাউটিং (Email / SMS / WhatsApp / Telegram / Webhook)' : 'Multi-Channel Routing Matrix (Email / SMS / WhatsApp / Telegram / Webhook)'}</span>
        <span class="chip warn">SIMULATED · PAUSED</span>
      </div>
      <div class="panel-body">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;">
          ${channels.map(ch => `
            <div class="kpi-card" style="border-color:var(--status-warn-border);">
              <div class="kpi-label"><span>${escHtml(ch.label)}</span></div>
              <span class="chip warn" style="width:fit-content;margin:2px 0;">SIMULATED · PAUSED</span>
              <div style="font-size:10px;color:var(--text-muted);margin-bottom:4px;">${escHtml(ch.data.note || '')}</div>
              <button type="button" class="btn sm" data-esc-dryrun="${escHtml(ch.key)}">Dry-Run Audit</button>
            </div>
          `).join('')}
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'esc.title'))}</span>
          <button class="btn sm ok" id="escSaveAllBtn">💾 ${escHtml(tr(state.lang, 'act.save'))}</button>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="margin-bottom:8px;">
            <table class="data-table compact">
              <thead>
                <tr><th>Tier</th><th>Target Role</th><th>Channel</th><th class="num-col">Ack Timeout</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                ${(esc.rules || []).map((r, idx) => `
                  <tr>
                    <td><strong>${escHtml(r.tier)}</strong><div class="con-bus-sub">${escHtml(r.severity)}</div></td>
                    <td>${escHtml(r.targetRole)}</td>
                    <td>${escHtml(r.channel)}</td>
                    <td class="num-col">
                      <input class="input num" style="width:58px;padding:2px 4px;text-align:right;" type="number" min="0" max="120" value="${Number(r.delayMin || 0)}" data-esc-delay="${idx}" /> m
                    </td>
                    <td><span class="chip warn">SIMULATED · PAUSED</span></td>
                    <td><button type="button" class="btn sm crit" data-esc-del="${idx}">✕</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <form id="escAddRuleForm" style="display:grid;grid-template-columns:1fr 1fr 70px auto;gap:5px;align-items:center;">
            <input class="input" id="escNewRole" type="text" placeholder="Target Role (e.g. Plant Mgr)" />
            <select class="tb-select" id="escNewChan" style="max-width:none;">
              <option value="Email (SIMULATED · PAUSED)">Email (SIMULATED · PAUSED)</option>
              <option value="SMS (SIMULATED · PAUSED)">SMS (SIMULATED · PAUSED)</option>
              <option value="WhatsApp (SIMULATED · PAUSED)">WhatsApp (SIMULATED · PAUSED)</option>
              <option value="Telegram (SIMULATED · PAUSED)">Telegram (SIMULATED · PAUSED)</option>
              <option value="Local Webhook (SIM)">Local Webhook (SIM)</option>
            </select>
            <input class="input num" id="escNewMin" type="number" min="1" max="120" value="20" title="Ack timeout minutes" />
            <button type="submit" class="btn sm primary">+ Add Tier</button>
          </form>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${bn ? 'শিফট অন-কল রোস্টার ও মেইনটেন্যান্স সাপ্রেশন' : 'Interactive Shift On-Call Roster & Suppression Windows'}</span>
          <span class="chip cyan">Asia/Dhaka</span>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="margin-bottom:10px;">
            <table class="data-table compact">
              <thead><tr><th>Shift</th><th>Primary</th><th>Backup</th><th>Duty</th></tr></thead>
              <tbody>
                ${(esc.roster || []).map((r, idx) => `
                  <tr>
                    <td style="font-size:10px;">${escHtml(r.shift)}</td>
                    <td><strong>${escHtml(r.primary)}</strong></td>
                    <td>${escHtml(r.backup)}</td>
                    <td>
                      <button type="button" class="btn sm ${r.status.includes('ON_DUTY') ? 'ok' : ''}" data-roster-toggle="${idx}">
                        ${escHtml(r.status)}
                      </button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div class="pane-title" style="margin-bottom:5px;">${bn ? 'মেইনটেন্যান্স সাপ্রেশন উইন্ডো তৈরি করুন' : 'Maintenance Suppression Window Creator'}</div>
          <form id="supWinForm" style="display:grid;grid-template-columns:110px 1fr 1fr auto;gap:5px;margin-bottom:8px;">
            <select class="tb-select" id="supAsset" style="max-width:none;">
              ${Object.keys(state.assets).map(id => `<option value="${escHtml(id)}">${escHtml(id)}</option>`).join('')}
            </select>
            <input class="input" id="supWindow" type="text" value="2026-12-08 02:00–04:00" placeholder="Time window" />
            <input class="input" id="supReason" type="text" placeholder="Maintenance reason..." />
            <button type="submit" class="btn sm warn">+ Suppress</button>
          </form>
          <div class="kv-table" style="margin-bottom:0;">
            ${(esc.suppressionWindows || []).map((sw, i) => `
              <div class="kv-item">
                <span class="k"><strong>${escHtml(sw.scope)}</strong> · ${escHtml(sw.start)}${sw.end ? ` → ${escHtml(sw.end)}` : ''}</span>
                <span class="v" style="display:inline-flex;gap:5px;align-items:center;">
                  <span style="color:var(--text-muted);">${escHtml(sw.reason)}</span>
                  <button type="button" class="btn sm crit" style="height:18px;padding:0 4px;" data-sup-del="${i}">✕</button>
                </span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

function daysUntil(dateStr) {
  const t = Date.parse(dateStr);
  if (!Number.isFinite(t)) return 999;
  return Math.ceil((t - Date.now()) / 86_400_000);
}

function renderOpsCmms(bn) {
  const cmms = state.cmms || { assets: [], workOrders: [], spareParts: [], calibrations: [] };

  return `
    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(state.lang, 'cmms.vault'))} &amp; PM Calendar</span>
        <div style="display:flex;gap:5px;">
          <button class="btn sm primary" id="cmmsScanQrBtn">▦ ${escHtml(tr(state.lang, 'act.scanQr'))}</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="table-wrap" style="margin-bottom:10px;">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>Asset</th><th>Serial / Nameplate</th><th>QR / NFC Plate</th><th class="num-col">Runtime</th><th>Next PM</th><th class="num-col">Health</th><th>Warranty / Manual</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${(cmms.assets || []).map((a, idx) => `
                <tr>
                  <td class="asset-col"><strong>${escHtml(a.assetId)}</strong><div class="con-bus-sub">${escHtml(a.criticality)}${a.siteId ? ` · ${escHtml(a.siteId)}` : ''}</div></td>
                  <td class="num">${escHtml(a.serial)}</td>
                  <td class="num"><span class="chip cyan">${escHtml(a.qrCode)}</span></td>
                  <td class="num-col num">${Number(a.runtimeHrs || 0).toLocaleString()} h</td>
                  <td class="num">${escHtml(a.nextPm)}</td>
                  <td class="num-col num"><span class="chip ${a.healthPct < 80 ? 'warn' : 'ok'}">${a.healthPct}%</span></td>
                  <td style="font-size:10px;color:var(--text-secondary);">OEM PDF · Exp ${escHtml((a.installed || '2024').slice(0, 4))}+3y</td>
                  <td style="white-space:nowrap;">
                    <button type="button" class="btn sm" data-cmms-qr="${escHtml(a.qrCode)}" data-cmms-site="${escHtml(a.siteId || '')}" data-cmms-uid="${escHtml(a.uid || '')}" data-cmms-idx="${idx}">QR</button>
                    <button type="button" class="btn sm primary" data-cmms-fly="${escHtml(a.assetId)}" data-cmms-site="${escHtml(a.siteId || '')}" data-cmms-uid="${escHtml(a.uid || '')}" data-cmms-idx="${idx}">3D</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="pane-title" style="margin-bottom:5px;">${bn ? 'প্রিভেন্টিভ মেইনটেন্যান্স ও ওয়ার্ক অর্ডার' : 'PM Schedule & HITL Work Orders'}</div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th>WO ID</th><th>Asset</th><th>Task</th><th>Priority</th><th>Assignee</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>
              ${(cmms.workOrders || []).map(wo => `
                <tr>
                  <td class="num"><strong>${escHtml(wo.id)}</strong></td>
                  <td class="asset-col">${escHtml(wo.assetId)}</td>
                  <td>${escHtml(wo.title)}</td>
                  <td><span class="chip ${wo.priority === 'HIGH' ? 'crit' : wo.priority === 'MEDIUM' ? 'warn' : 'cyan'}">${escHtml(wo.priority)}</span></td>
                  <td>${escHtml(wo.assignee)}</td>
                  <td class="num">${escHtml(wo.due)}</td>
                  <td><span class="chip ${wo.status.includes('OPEN') ? 'warn' : 'ok'}">${escHtml(wo.status)}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'cmms.spares'))}</span>
          <span class="chip ${(cmms.spareParts || []).some(p => p.qty <= p.minQty) ? 'warn' : 'ok'}">
            ${(cmms.spareParts || []).filter(p => p.qty <= p.minQty).length} LOW STOCK
          </span>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>SKU / Bin</th><th>Part Name</th><th class="num-col">Stock / Min</th><th class="num-col">Unit BDT</th><th>Action</th></tr></thead>
              <tbody>
                ${(cmms.spareParts || []).map((p, idx) => {
                  const low = Number(p.qty) <= Number(p.minQty);
                  return `
                    <tr>
                      <td class="num"><strong>${escHtml(p.sku)}</strong><div class="con-bus-sub">${escHtml(p.bin)}</div></td>
                      <td>${escHtml(p.name)} ${low ? '<span class="chip crit" style="margin-left:4px;">LOW STOCK</span>' : ''} ${p.reorderDraft ? `<span class="chip warn" style="margin-left:4px;">PO DRAFT +${p.reorderDraft}</span>` : ''}</td>
                      <td class="num-col num" style="color:${low ? 'var(--alarm-crit)' : 'var(--status-ok)'};font-weight:700;">${p.qty} / ${p.minQty}</td>
                      <td class="num-col num">৳${Number(p.unitBdt || 0).toLocaleString()}</td>
                      <td style="white-space:nowrap;">
                        <button type="button" class="btn sm" data-spare-use="${idx}" ${p.qty <= 0 ? 'disabled' : ''}>-1</button>
                        <button type="button" class="btn sm ${low ? 'warn' : 'primary'}" data-spare-reorder="${idx}">+ Draft Reorder</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'cmms.cal'))}</span>
          <span class="chip cyan">ISO/IEC 17025 · BSTI</span>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="margin-bottom:8px;">
            <table class="data-table compact">
              <thead><tr><th>Cert No</th><th>Asset</th><th>Standard / Lab</th><th>Expires</th><th>Countdown</th></tr></thead>
              <tbody>
                ${(cmms.calibrations || []).map(c => {
                  const dl = daysUntil(c.expires);
                  const cls = dl <= 0 ? 'crit' : dl <= 45 ? 'warn' : 'ok';
                  const lbl = dl <= 0 ? `EXPIRED (${dl}d)` : `${dl}d left`;
                  return `
                    <tr>
                      <td class="num"><strong>${escHtml(c.certNo)}</strong></td>
                      <td class="asset-col">${escHtml(c.assetId)}</td>
                      <td>${escHtml(c.standard)}<div class="con-bus-sub">${escHtml(c.lab)}</div></td>
                      <td class="num">${escHtml(c.expires)}</td>
                      <td><span class="chip ${cls} num">${lbl}</span></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          <form id="cmmsCalForm" style="display:grid;grid-template-columns:100px 1fr 116px auto;gap:5px;">
            <select class="tb-select" id="calAsset" style="max-width:none;">
              ${Object.keys(state.assets).map(id => `<option value="${escHtml(id)}">${escHtml(id)}</option>`).join('')}
            </select>
            <input class="input" id="calStd" type="text" placeholder="Standard (e.g. IEC 62053-22)" />
            <input class="input num" id="calExp" type="date" value="2027-08-15" />
            <button type="submit" class="btn sm primary">+ Add Cert</button>
          </form>
        </div>
      </div>
    </div>
  `;
}

export function renderEnterpriseOps(pane, ctx) {
  if (!pane) return;
  const bn = state.lang === 'bn';
  const isViewer = state.role === 'viewer';
  const snap = getEffectiveSnapshot();
  ensureEnterpriseDefaults();

  const tabs = [
    { id: 'dashboards', label: bn ? '১. KPI ড্যাশবোর্ড বিল্ডার' : '1. KPI Dashboard Builder' },
    { id: 'batch',      label: bn ? '২. ISA-88 ব্যাচ ও OEE' : '2. ISA-88 Batch & OEE' },
    { id: 'escalation', label: bn ? '৩. অ্যালার্ম এস্কেলেশন ও রোস্টার' : '3. Alarm Escalation & Roster' },
    { id: 'cmms',       label: bn ? '৪. CMMS ও ক্যালিব্রেশন ভল্ট' : '4. CMMS & Calibration Vault' },
  ];

  let bodyHtml = '';
  if (ui.opsSubtab === 'dashboards') bodyHtml = renderOpsDashboards(snap, bn);
  else if (ui.opsSubtab === 'batch') bodyHtml = renderOpsBatch(bn);
  else if (ui.opsSubtab === 'escalation') bodyHtml = renderOpsEscalation(bn);
  else bodyHtml = renderOpsCmms(bn);

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          ${escHtml(tr(state.lang, 'ent.title'))}
          <span class="chip warn">SIM ONLY · SQLITE PERSISTENT</span>
          ${isViewer ? '<span class="chip warn">VIEWER READ-ONLY</span>' : ''}
        </div>
        <div class="view-sub">${escHtml(tr(state.lang, 'ent.sub'))}</div>
      </div>
      <div class="seg-group" id="opsSubtabBar">
        ${tabs.map(t => `<button type="button" class="seg-btn ${ui.opsSubtab === t.id ? 'active' : ''}" data-ops-tab="${t.id}">${escHtml(t.label)}</button>`).join('')}
      </div>
    </div>
    ${bodyHtml}
  `;

  if (isViewer) {
    const roSelectors = [
      '#dashAddBtn', '#dashSaveRoleBtn', '#dashResetBtn', '[data-w-size]', '[data-w-del]',
      '#applyRecipeBtn', '[data-batch-cmd]', '#oeeApplyScopeBtn', '#downtimeForm button[type="submit"]',
      '[data-esc-dryrun]', '#escSaveAllBtn', '[data-esc-del]', '#escAddRuleForm button[type="submit"]',
      '[data-roster-toggle]', '#supWinForm button[type="submit"]', '[data-sup-del]',
      '[data-spare-use]', '[data-spare-reorder]', '#cmmsCalForm button[type="submit"]',
    ];
    pane.querySelectorAll(roSelectors.join(',')).forEach(el => {
      el.disabled = true;
      el.title = 'Viewer Role — Read Only';
    });
    pane.querySelectorAll('.dash-widget-card').forEach(card => {
      card.setAttribute('draggable', 'false');
    });
  }

  pane.querySelectorAll('[data-ops-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      ui.opsSubtab = btn.dataset.opsTab;
      renderEnterpriseOps(pane, ctx);
    });
  });

  // Subtab 1: Dashboard Builder
  if (ui.opsSubtab === 'dashboards') {
    const activeDash = state.dashboards.find(d => d.id === state.activeDashboardId) || state.dashboards[0];
    pane.querySelector('#dashSelect')?.addEventListener('change', (e) => {
      state.activeDashboardId = e.target.value;
      renderEnterpriseOps(pane, ctx);
    });
    pane.querySelector('#dashRoleSelect')?.addEventListener('change', (e) => {
      ui.dashRoleScope = e.target.value;
    });
    pane.querySelector('#dashAddBtn')?.addEventListener('click', () => {
      if (isViewer || !activeDash) return;
      const type = pane.querySelector('#dashAddType')?.value || 'plant_load_gauge';
      const tpl = WIDGET_LIBRARY.find(x => x.type === type) || WIDGET_LIBRARY[0];
      const nextDashboards = structuredClone(state.dashboards);
      const nextDash = nextDashboards.find(d => d.id === activeDash.id);
      if (!nextDash) return;
      nextDash.widgets.push({
        id: 'w-' + Date.now().toString(36).slice(-5),
        type: tpl.type,
        title: tpl.title,
        assetId: tpl.assetId,
        colSpan: tpl.colSpan,
        unit: tpl.unit,
        warnAt: tpl.warnAt,
      });
      Promise.resolve(saveDashboardLayout(nextDashboards)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to persist widget "${tpl.title}" (${res?.error || 'persistence rejected'}) — local layout unchanged.`);
          return;
        }
        showToast(`Added "${tpl.title}" widget to ${nextDash.name}.`);
      });
    });
    pane.querySelector('#dashSaveRoleBtn')?.addEventListener('click', () => {
      if (isViewer) return;
      const roleScope = ui.dashRoleScope;
      const nextDashboards = structuredClone(state.dashboards);
      const nextDash = activeDash ? nextDashboards.find(d => d.id === activeDash.id) : null;
      if (nextDash) nextDash.savedForRole = roleScope;
      Promise.resolve(saveDashboardLayout(nextDashboards)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to save dashboard layout for role "${roleScope.toUpperCase()}" (${res?.error || (res?.offline ? 'offline' : `HTTP ${res?.status || 'ERR'}`)}) — changes not persisted.`);
          return;
        }
        if (activeDash) activeDash.savedForRole = roleScope;
        logAudit('DASHBOARD_SAVE', activeDash?.id || 'dash', `Saved KPI layout for role=${roleScope} to /api/v1/state/dashboards`);
        showToast(`Saved dashboard layout for role "${roleScope.toUpperCase()}" to SQLite!`);
      });
    });
    pane.querySelector('#dashResetBtn')?.addEventListener('click', () => {
      if (isViewer) return;
      const factoryDashboards = structuredClone(INITIAL_DASHBOARDS);
      Promise.resolve(saveDashboardLayout(factoryDashboards)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to reset dashboard layout (${res?.error || 'persistence rejected'}) — local layout unchanged.`);
          return;
        }
        state.activeDashboardId = state.dashboards[0]?.id;
        showToast('Dashboard layout reset to factory defaults.');
      });
    });

    pane.querySelectorAll('[data-w-size]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer || !activeDash) return;
        const nextDashboards = structuredClone(state.dashboards);
        const nextDash = nextDashboards.find(d => d.id === activeDash.id);
        const w = nextDash?.widgets.find(x => x.id === btn.dataset.wSize);
        if (!w) return;
        w.colSpan = (w.colSpan || 1) >= 2 ? 1 : 2;
        Promise.resolve(saveDashboardLayout(nextDashboards)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to persist widget resize (${res?.error || 'persistence rejected'}) — local layout unchanged.`);
          }
        });
      });
    });
    pane.querySelectorAll('[data-w-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer || !activeDash) return;
        const nextDashboards = structuredClone(state.dashboards);
        const nextDash = nextDashboards.find(d => d.id === activeDash.id);
        if (!nextDash) return;
        nextDash.widgets = nextDash.widgets.filter(x => x.id !== btn.dataset.wDel);
        Promise.resolve(saveDashboardLayout(nextDashboards)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to remove widget (${res?.error || 'persistence rejected'}) — local layout unchanged.`);
          }
        });
      });
    });

    pane.querySelectorAll('.dash-widget-card').forEach(card => {
      card.addEventListener('dragstart', (e) => {
        if (isViewer) { e.preventDefault(); return; }
        ui.dashDragWidgetId = card.dataset.wid;
        card.style.opacity = '0.45';
        e.dataTransfer?.setData('text/plain', card.dataset.wid);
      });
      card.addEventListener('dragend', () => {
        card.style.opacity = '1';
        ui.dashDragWidgetId = null;
      });
      card.addEventListener('dragover', (e) => {
        if (isViewer) return;
        e.preventDefault();
        card.style.borderColor = 'var(--flow-cyan)';
      });
      card.addEventListener('dragleave', () => {
        card.style.borderColor = '';
      });
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.style.borderColor = '';
        if (isViewer) return;
        const srcId = ui.dashDragWidgetId || e.dataTransfer?.getData('text/plain');
        const dstId = card.dataset.wid;
        if (!activeDash || !srcId || !dstId || srcId === dstId) return;
        const nextDashboards = structuredClone(state.dashboards);
        const nextDash = nextDashboards.find(d => d.id === activeDash.id);
        if (!nextDash) return;
        const fromIdx = nextDash.widgets.findIndex(w => w.id === srcId);
        const toIdx = nextDash.widgets.findIndex(w => w.id === dstId);
        if (fromIdx < 0 || toIdx < 0) return;
        const [moved] = nextDash.widgets.splice(fromIdx, 1);
        nextDash.widgets.splice(toIdx, 0, moved);
        Promise.resolve(saveDashboardLayout(nextDashboards)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to persist widget reorder (${res?.error || 'persistence rejected'}) — local layout unchanged.`);
            return;
          }
          showToast('Reordered KPI widget & saved layout.');
        });
      });
    });
  }

  // Subtab 2: ISA-88 Batch & OEE
  if (ui.opsSubtab === 'batch') {
    const isa = state.isa88;
    const activeBatch = isa.activeBatches.find(b => b.id === ui.selectedBatchId) || isa.activeBatches[0];
    pane.querySelector('#batchSelect')?.addEventListener('change', (e) => {
      ui.selectedBatchId = e.target.value;
      const b = isa.activeBatches.find(x => x.id === ui.selectedBatchId);
      if (b) ui.selectedRecipeId = b.recipeId;
      renderEnterpriseOps(pane, ctx);
    });
    pane.querySelector('#recipeSelect')?.addEventListener('change', (e) => {
      ui.selectedRecipeId = e.target.value;
      renderEnterpriseOps(pane, ctx);
    });
    pane.querySelector('#applyRecipeBtn')?.addEventListener('click', () => {
      if (isViewer) return;
      if (activeBatch && ui.selectedRecipeId) {
        const recipeId = ui.selectedRecipeId;
        const nextIsa = structuredClone(isa);
        const nextBatch = nextIsa.activeBatches.find(b => b.id === activeBatch.id);
        if (!nextBatch) return;
        nextBatch.recipeId = recipeId;
        const r = nextIsa.recipes.find(x => x.id === recipeId);
        if (r?.phases?.[0]) nextBatch.currentPhase = r.phases[0];
        Promise.resolve(saveIsa88State(nextIsa)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to persist recipe binding for ${activeBatch.id} (${res?.error || 'persistence rejected'}) — changes not saved.`);
            return;
          }
          logAudit('ISA88_RECIPE_BIND', activeBatch.id, `Bound ${recipeId} (SIM ONLY)`);
          showToast(`Bound recipe ${recipeId} to ${activeBatch.id} (SIM ONLY).`);
        });
      }
    });
    pane.querySelectorAll('[data-batch-cmd]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer || !activeBatch) return;
        const cmd = btn.dataset.batchCmd;
        const nextIsa = structuredClone(isa);
        const nextBatch = nextIsa.activeBatches.find(b => b.id === activeBatch.id);
        if (!nextBatch) return;
        if (cmd === 'RUNNING' || cmd === 'RESUME') {
          nextBatch.state = 'RUNNING (SIM)';
          if (nextBatch.progressPct >= 100) nextBatch.progressPct = 5;
        } else if (cmd === 'HOLD') {
          nextBatch.state = 'HOLD (SIM)';
        } else if (cmd === 'COMPLETE') {
          nextBatch.state = 'COMPLETE (SIM)';
          nextBatch.progressPct = 100;
        } else {
          nextBatch.state = 'IDLE (SIM)';
          nextBatch.progressPct = 0;
        }
        Promise.resolve(saveIsa88State(nextIsa)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to persist batch state for ${activeBatch.id} (${res?.error || 'persistence rejected'}) — state unchanged.`);
            return;
          }
          logAudit('ISA88_BATCH_CMD', activeBatch.id, `State → ${nextBatch.state} (SIM ONLY · 0 PLC writes)`);
          showToast(`Batch ${activeBatch.id} → ${nextBatch.state}`);
        });
      });
    });
    pane.querySelector('#oeeApplyScopeBtn')?.addEventListener('click', () => {
      if (isViewer) return;
      const plannedRaw = Number(pane.querySelector('#oeePlannedMin')?.value);
      const shiftId = pane.querySelector('#oeeShiftId')?.value || 'SHIFT-A-DAY';
      const shiftDate = pane.querySelector('#oeeShiftDate')?.value || new Date().toISOString().slice(0, 10);
      const scopeAsset = pane.querySelector('#oeeScopeAsset')?.value || 'ALL';
      const excludePlannedStops = Boolean(pane.querySelector('#oeeExcludePlanned')?.checked);
      const nextIsa = structuredClone(isa);
      nextIsa.oee.plannedProductionMinutes = Number.isFinite(plannedRaw) ? plannedRaw : NaN;
      nextIsa.oee.shiftId = shiftId;
      nextIsa.oee.shiftDate = shiftDate;
      nextIsa.oee.scopeAsset = scopeAsset;
      nextIsa.oee.excludePlannedStops = excludePlannedStops;
      const calcRes = computeScopedOee(nextIsa.oee, state.activeSite, state.activeProjectId);
      nextIsa.oee.status = calcRes.status;
      nextIsa.oee.availabilityPct = calcRes.availabilityPct;
      nextIsa.oee.overallPct = calcRes.overallPct;
      nextIsa.oee.countedStopMinutes = calcRes.countedStopMinutes;
      nextIsa.oee.excessStopMinutes = calcRes.excessStopMinutes;
      if (calcRes.status === 'UNVERIFIED') {
        showToast('Invalid plannedProductionMinutes (must be finite > 0) — OEE marked UNVERIFIED (not persisted).');
        return;
      }
      Promise.resolve(saveIsa88State(nextIsa)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to persist OEE scope (${res?.error || 'persistence rejected'}) — scope unchanged.`);
          return;
        }
        isa.oee = nextIsa.oee;
        logAudit('OEE_SCOPE_UPDATE', scopeAsset, `${shiftDate} ${shiftId} · planned=${plannedRaw}m · exclPlanned=${excludePlannedStops} -> A=${calcRes.availabilityPct}% OEE=${calcRes.overallPct}%`);
        showToast(`OEE scope updated (${plannedRaw}m · ${shiftId} · ${scopeAsset}) — A=${calcRes.availabilityPct}%, OEE=${calcRes.overallPct}% (SIM DEMO).`);
      });
    });
    pane.querySelector('#downtimeForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (isViewer) return;
      const asset = String(pane.querySelector('#dtAsset')?.value || 'CHL-01').trim() || 'CHL-01';
      const rawMinsVal = pane.querySelector('#dtMins')?.value;
      const startEl = pane.querySelector('#dtStartMin');
      const endEl = pane.querySelector('#dtEndMin');
      const hasInterval = Boolean(
        startEl && startEl.dataset && startEl.dataset.oeeCfg === '1' && startEl.value !== '' &&
        endEl && endEl.dataset && endEl.dataset.oeeCfg === '1' && endEl.value !== ''
      );
      const startMin = hasInterval ? Number(startEl.value) : null;
      const endMin = hasInterval ? Number(endEl.value) : null;
      if (hasInterval && (!Number.isFinite(startMin) || !Number.isFinite(endMin) || startMin < 0 || endMin <= startMin)) {
        showToast('Invalid downtime interval — end minute must be strictly greater than start minute (>= 0).');
        return;
      }
      const mins = hasInterval ? +(endMin - startMin).toFixed(2) : Number(rawMinsVal);
      if (!Number.isFinite(mins) || mins <= 0) {
        showToast('Invalid downtime duration — must be a finite positive number (minutes > 0).');
        return;
      }
      const category = pane.querySelector('#dtCat')?.value || 'Minor Stop';
      const reason = String(pane.querySelector('#dtReason')?.value || '').trim() || 'Operator logged downtime';

      const nextIsa = structuredClone(isa);
      if (!nextIsa.oee) nextIsa.oee = { performancePct: 100, qualityPct: 100, downtimeLog: [] };
      if (!Array.isArray(nextIsa.oee.downtimeLog)) nextIsa.oee.downtimeLog = [];

      const cfgPlannedEl = pane.querySelector('#oeePlannedMin');
      const hasCfgPlanned = Boolean(cfgPlannedEl && cfgPlannedEl.dataset && cfgPlannedEl.dataset.oeeCfg === '1');
      const rawPlanned = hasCfgPlanned
        ? cfgPlannedEl.value
        : (Object.prototype.hasOwnProperty.call(nextIsa.oee, 'plannedProductionMinutes') ? nextIsa.oee.plannedProductionMinutes : 480);
      const plannedMin = Number(rawPlanned);
      if (rawPlanned === '' || rawPlanned === null || !Number.isFinite(plannedMin) || plannedMin <= 0) {
        showToast('Invalid plannedProductionMinutes — must be finite > 0 (OEE UNVERIFIED; event not saved).');
        return;
      }

      const cfgShiftEl = pane.querySelector('#oeeShiftId');
      const cfgDateEl = pane.querySelector('#oeeShiftDate');
      const cfgScopeEl = pane.querySelector('#oeeScopeAsset');
      const cfgExclEl = pane.querySelector('#oeeExcludePlanned');
      const now = new Date();
      const shiftId = (cfgShiftEl && cfgShiftEl.dataset && cfgShiftEl.dataset.oeeCfg === '1' && cfgShiftEl.value)
        ? cfgShiftEl.value
        : (nextIsa.oee.shiftId || 'SHIFT-A-DAY');
      const shiftDate = (cfgDateEl && cfgDateEl.dataset && cfgDateEl.dataset.oeeCfg === '1' && cfgDateEl.value)
        ? cfgDateEl.value
        : (nextIsa.oee.shiftDate || now.toISOString().slice(0, 10));
      const scopeAsset = (cfgScopeEl && cfgScopeEl.dataset && cfgScopeEl.dataset.oeeCfg === '1' && cfgScopeEl.value)
        ? cfgScopeEl.value
        : (nextIsa.oee.scopeAsset || 'ALL');
      const excludePlannedStops = (cfgExclEl && cfgExclEl.dataset && cfgExclEl.dataset.oeeCfg === '1')
        ? Boolean(cfgExclEl.checked)
        : Boolean(nextIsa.oee.excludePlannedStops);
      const curSiteId = (typeof state !== 'undefined' && state && state.activeSite) ? state.activeSite : (nextIsa.oee.siteId || null);
      const curProjectId = (typeof state !== 'undefined' && state && state.activeProjectId) ? state.activeProjectId : (nextIsa.oee.projectId || null);

      nextIsa.oee.plannedProductionMinutes = plannedMin;
      nextIsa.oee.shiftId = shiftId;
      nextIsa.oee.shiftDate = shiftDate;
      nextIsa.oee.timezone = nextIsa.oee.timezone || 'Asia/Dhaka';
      nextIsa.oee.scopeAsset = scopeAsset;
      nextIsa.oee.excludePlannedStops = excludePlannedStops;
      nextIsa.oee.downtimeLog.unshift({
        ts: now.toISOString(),
        timeLabel: now.toTimeString().slice(0, 8),
        shiftDate,
        shiftId,
        siteId: curSiteId,
        projectId: curProjectId,
        asset,
        durationMin: mins,
        startMin,
        endMin,
        reason,
        category,
        scoped: true,
      });

      const intervals = [];
      let durationOnlySum = 0;
      for (const d of nextIsa.oee.downtimeLog) {
        if (!d || typeof d !== 'object') continue;
        if (d.legacyUnscoped || d.scoped === false || !d.shiftId || !d.shiftDate) continue;
        if (d.shiftId !== shiftId || d.shiftDate !== shiftDate) continue;
        if (curProjectId && d.projectId && d.projectId !== curProjectId) continue;
        if (curSiteId && d.siteId && d.siteId !== curSiteId) continue;
        if (scopeAsset !== 'ALL' && d.asset !== scopeAsset) continue;
        if (excludePlannedStops && d.category === 'Planned') continue;
        if (d.startMin !== null && d.startMin !== undefined && d.endMin !== null && d.endMin !== undefined && Number.isFinite(Number(d.startMin)) && Number.isFinite(Number(d.endMin)) && Number(d.endMin) > Number(d.startMin)) {
          intervals.push([Math.max(0, Number(d.startMin)), Math.min(plannedMin, Number(d.endMin))]);
        } else {
          const dm = Number(d.durationMin);
          if (Number.isFinite(dm) && dm > 0) durationOnlySum += dm;
        }
      }
      let unionMin = 0;
      if (intervals.length) {
        intervals.sort((a, b) => a[0] - b[0]);
        let cs = intervals[0][0];
        let ce = intervals[0][1];
        for (let i = 1; i < intervals.length; i++) {
          if (intervals[i][0] <= ce) ce = Math.max(ce, intervals[i][1]);
          else { unionMin += Math.max(0, ce - cs); cs = intervals[i][0]; ce = intervals[i][1]; }
        }
        unionMin += Math.max(0, ce - cs);
      }
      const rawStop = +(unionMin + durationOnlySum).toFixed(2);
      const countedStop = +Math.min(plannedMin, Math.max(0, rawStop)).toFixed(2);
      const excessStop = +Math.max(0, rawStop - plannedMin).toFixed(2);
      const avail = +(100 * Math.max(0, plannedMin - countedStop) / plannedMin).toFixed(1);
      const perf = Number(nextIsa.oee.performancePct);
      const qual = Number(nextIsa.oee.qualityPct);
      nextIsa.oee.countedStopMinutes = countedStop;
      nextIsa.oee.excessStopMinutes = excessStop;
      nextIsa.oee.availabilityPct = avail;
      nextIsa.oee.overallPct = (Number.isFinite(perf) && Number.isFinite(qual))
        ? +((avail * perf * qual) / 10000).toFixed(1)
        : null;
      nextIsa.oee.status = nextIsa.oee.overallPct === null ? 'UNVERIFIED' : (excessStop > 0 ? 'SIM_DEMO_EXCESS_CAPPED' : 'SIM_DEMO_SCOPED');

      Promise.resolve(saveIsa88State(nextIsa)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to persist downtime log (${res?.error || (res?.offline ? 'offline' : `HTTP ${res?.status || 'ERR'}`)}) — OEE unchanged.`);
          return;
        }
        isa.oee = nextIsa.oee;
        logAudit('OEE_DOWNTIME_LOG', asset, `${mins}m [${category}] (${shiftDate} ${shiftId} / ${plannedMin}m): ${reason}`);
        showToast(`Logged ${mins}m downtime on ${asset} — Scoped A=${avail}%, OEE=${nextIsa.oee.overallPct ?? 'UNVERIFIED'}% (SIM DEMO).`);
      });
    });
  }

  // Subtab 3: Alarm Escalation & Roster
  if (ui.opsSubtab === 'escalation') {
    const esc = state.escalation;
    pane.querySelectorAll('[data-esc-dryrun]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer) return;
        const ch = btn.dataset.escDryrun;
        logAudit('ESCALATION_DRYRUN', ch.toUpperCase(), 'Simulated dry-run only (SIMULATED · PAUSED · 0 external dispatches)');
        showToast(`${ch.toUpperCase()} dry-run logged locally (SIMULATED · PAUSED — zero external message sent).`);
      });
    });
    pane.querySelector('#escSaveAllBtn')?.addEventListener('click', () => {
      if (isViewer) return;
      const nextEsc = structuredClone(esc);
      pane.querySelectorAll('[data-esc-delay]').forEach(inp => {
        const idx = Number(inp.dataset.escDelay);
        if (nextEsc.rules[idx]) nextEsc.rules[idx].delayMin = Math.max(0, Number(inp.value || 0));
      });
      Promise.resolve(saveEscalationState(nextEsc)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to persist escalation rules (${res?.error || (res?.offline ? 'offline' : `HTTP ${res?.status || 'ERR'}`)}) — changes not saved.`);
          return;
        }
        if (Array.isArray(esc.rules)) {
          nextEsc.rules.forEach((nr, i) => { if (esc.rules[i]) esc.rules[i].delayMin = nr.delayMin; });
        }
        logAudit('ESCALATION_SAVE', 'escalation_rules', `Persisted ${nextEsc.rules.length} escalation rules (SIMULATED · PAUSED)`);
        showToast('Escalation chain & ack-timeouts persisted to /api/v1/state/escalation_rules.');
      });
    });
    pane.querySelectorAll('[data-esc-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer) return;
        const nextEsc = structuredClone(esc);
        nextEsc.rules.splice(Number(btn.dataset.escDel), 1);
        Promise.resolve(saveEscalationState(nextEsc)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to delete escalation tier (${res?.error || 'persistence rejected'}) — rules unchanged.`);
          }
        });
      });
    });
    pane.querySelector('#escAddRuleForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (isViewer) return;
      const role = (pane.querySelector('#escNewRole')?.value || '').trim();
      const channel = pane.querySelector('#escNewChan')?.value || 'Email (SIMULATED · PAUSED)';
      const delayMin = Math.max(1, Number(pane.querySelector('#escNewMin')?.value || 20));
      if (!role) return showToast('Enter a target role for the escalation tier.');
      const nextEsc = structuredClone(esc);
      nextEsc.rules.push({
        id: 'ESC-' + String(nextEsc.rules.length + 1).padStart(2, '0'),
        tier: `Tier ${nextEsc.rules.length + 1} (>${delayMin} min)`,
        severity: 'CRIT UNACK',
        targetRole: role,
        channel,
        delayMin,
        status: 'SIMULATED / PAUSED',
        active: true,
      });
      Promise.resolve(saveEscalationState(nextEsc)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to add escalation tier (${res?.error || 'persistence rejected'}) — rules unchanged.`);
          return;
        }
        showToast(`Added escalation tier for ${role} (SIMULATED · PAUSED).`);
      });
    });
    pane.querySelectorAll('[data-roster-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer) return;
        const idx = Number(btn.dataset.rosterToggle);
        const nextEsc = structuredClone(esc);
        const r = nextEsc.roster[idx];
        if (!r) return;
        const cycle = ['ON_DUTY (SIM)', 'STANDBY (SIM)', 'OFF_SHIFT'];
        r.status = cycle[(cycle.indexOf(r.status) + 1) % cycle.length];
        Promise.resolve(saveEscalationState(nextEsc)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to update on-call roster (${res?.error || 'persistence rejected'}) — roster unchanged.`);
          }
        });
      });
    });
    pane.querySelector('#supWinForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (isViewer) return;
      const scope = pane.querySelector('#supAsset')?.value || 'CHL-01';
      const win = (pane.querySelector('#supWindow')?.value || '').trim() || '2026-12-08 02:00–04:00';
      const reason = (pane.querySelector('#supReason')?.value || '').trim() || 'Planned preventive maintenance';
      const nextEsc = structuredClone(esc);
      nextEsc.suppressionWindows.unshift({
        id: 'SUP-' + Date.now().toString(36).slice(-4).toUpperCase(),
        scope,
        start: win,
        end: '',
        reason,
        approvedBy: state.role.toUpperCase(),
        status: 'SCHEDULED (SIM)',
      });
      Promise.resolve(saveEscalationState(nextEsc)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to save maintenance suppression window (${res?.error || 'persistence rejected'}) — not saved.`);
          return;
        }
        logAudit('MAINT_SUPPRESSION_ADD', scope, `${win} · ${reason}`);
        showToast(`Maintenance suppression window created for ${scope}.`);
      });
    });
    pane.querySelectorAll('[data-sup-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer) return;
        const nextEsc = structuredClone(esc);
        nextEsc.suppressionWindows.splice(Number(btn.dataset.supDel), 1);
        Promise.resolve(saveEscalationState(nextEsc)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to remove suppression window (${res?.error || 'persistence rejected'}) — unchanged.`);
          }
        });
      });
    });
  }

  // Subtab 4: CMMS & Calibration
  if (ui.opsSubtab === 'cmms') {
    const cmms = state.cmms;
    pane.querySelector('#cmmsScanQrBtn')?.addEventListener('click', () => ctx.openQrScan?.(''));
    pane.querySelectorAll('[data-cmms-qr]').forEach(btn => {
      btn.addEventListener('click', () => ctx.openQrScan?.(btn.dataset.cmmsQr));
    });
    pane.querySelectorAll('[data-cmms-fly]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const target = String(btn.dataset.cmmsFly || '').trim();
        const rowIdx = btn.dataset.cmmsIdx !== undefined && btn.dataset.cmmsIdx !== '' ? Number(btn.dataset.cmmsIdx) : -1;
        const rowSite = String(btn.dataset.cmmsSite || '').trim();
        const rowUid = String(btn.dataset.cmmsUid || '').trim();
        const rec = (rowIdx >= 0 && cmms.assets[rowIdx] && cmms.assets[rowIdx].assetId === target)
          ? cmms.assets[rowIdx]
          : (cmms.assets.find(x => x.assetId === target && (!rowSite || x.siteId === rowSite) && (!rowUid || x.uid === rowUid))
            || cmms.assets.find(x => x.assetId === target));
        const targetSite = rowSite || rec?.siteId || '';
        const targetUid = rowUid || rec?.uid || '';

        // Always honor the registry row's authoritative siteId BEFORE checking local state.assets (prevents duplicate-ID cross-site collisions!)
        if (targetSite && targetSite !== state.activeSite) {
          const matchedProj = Array.isArray(state.builderProjects)
            ? state.builderProjects.find(p => p && p.siteId === targetSite)
            : null;
          if (matchedProj && typeof ctx.selectClientProject === 'function') {
            const swRes = await ctx.selectClientProject(matchedProj.id, state.builderScreen || 'workspace');
            if (!swRes || swRes.ok === false) {
              showToast(`Cannot switch to project site "${targetSite}" for ${target} — 3D navigation cancelled.`);
              return;
            }
          } else if (SITE_BLUEPRINTS[targetSite]) {
            switchSite(targetSite);
            ctx.syncSiteSelect?.();
          } else {
            showToast(`CMMS target site "${targetSite}" for ${target} is not registered — 3D navigation aborted.`);
            return;
          }
        }

        // Resolve and validate exact asset ID + point_uid inside the target site
        let resolvedId = state.assets[target] ? target : null;
        if (targetUid) {
          const byUid = Object.keys(state.assets || {}).find(k => state.assets[k]?.uid === targetUid);
          if (byUid) {
            resolvedId = byUid;
          } else if (resolvedId && state.assets[resolvedId]?.uid && state.assets[resolvedId].uid !== targetUid) {
            showToast(`UID mismatch for ${target} on site "${state.activeSite}" (expected ${targetUid}, found ${state.assets[resolvedId].uid}) — 3D navigation aborted.`);
            return;
          }
        }
        if (!resolvedId || !state.assets[resolvedId]) {
          showToast(`Asset "${target}"${targetUid ? ` (${targetUid})` : ''} not found in site "${targetSite || state.activeSite}" — 3D navigation aborted.`);
          return;
        }
        (ctx.flyToAsset || ctx.flyTo3DAsset)?.(resolvedId);
      });
    });
    pane.querySelectorAll('[data-spare-use]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer) return;
        const idx = Number(btn.dataset.spareUse);
        const curSp = cmms.spareParts[idx];
        if (!curSp || curSp.qty <= 0) return;
        const nextCmms = structuredClone(cmms);
        const sp = nextCmms.spareParts[idx];
        sp.qty -= 1;
        Promise.resolve(saveCmmsState(nextCmms)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to issue spare ${sp.sku} (${res?.error || (res?.offline ? 'offline' : `HTTP ${res?.status || 'ERR'}`)}) — stock unchanged.`);
            return;
          }
          curSp.qty = sp.qty;
          logAudit('CMMS_SPARE_ISSUE', sp.sku, `Issued 1× ${sp.name} (remaining=${sp.qty})`);
          if (sp.qty <= sp.minQty) showToast(`LOW STOCK ALERT: ${sp.sku} dropped to ${sp.qty} (min ${sp.minQty}).`);
        });
      });
    });
    pane.querySelectorAll('[data-spare-reorder]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isViewer) return;
        const idx = Number(btn.dataset.spareReorder);
        const curSp = cmms.spareParts[idx];
        if (!curSp) return;
        const orderQty = Math.max(2, (curSp.minQty * 2) - curSp.qty);
        const nextCmms = structuredClone(cmms);
        const sp = nextCmms.spareParts[idx];
        sp.reorderDraft = (sp.reorderDraft || 0) + orderQty;
        Promise.resolve(saveCmmsState(nextCmms)).then((res) => {
          if (!res || !res.ok) {
            showToast(`Failed to persist HITL Reorder PO for ${sp.sku} (${res?.error || (res?.offline ? 'offline — backend unreachable' : `HTTP ${res?.status || 'ERR'}`)}) — draft not saved.`);
            return;
          }
          curSp.reorderDraft = sp.reorderDraft;
          logAudit('CMMS_DRAFT_REORDER', sp.sku, `Drafted HITL reorder PO for +${orderQty}× ${sp.name} (৳${(orderQty * sp.unitBdt).toLocaleString()})`);
          showToast(`Drafted HITL Reorder PO: +${orderQty}× ${sp.sku} (persisted to SQLite).`);
        });
      });
    });
    pane.querySelector('#cmmsCalForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (isViewer) return;
      const assetId = pane.querySelector('#calAsset')?.value || 'MTR-01';
      const standard = (pane.querySelector('#calStd')?.value || '').trim() || 'ISO/IEC 17025 Field Verification';
      const expires = pane.querySelector('#calExp')?.value || '2027-08-15';
      const nextCmms = structuredClone(cmms);
      nextCmms.calibrations.unshift({
        certNo: 'CAL-' + new Date().getFullYear() + '-' + Math.floor(100 + Math.random() * 899),
        assetId,
        standard,
        lab: 'BSTI / Local Metrology',
        issued: new Date().toISOString().slice(0, 10),
        expires,
        status: daysUntil(expires) <= 45 ? 'EXPIRING_SOON' : 'VALID',
      });
      Promise.resolve(saveCmmsState(nextCmms)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to save calibration certificate for ${assetId} (${res?.error || 'persistence rejected'}) — not saved.`);
          return;
        }
        logAudit('CMMS_CAL_CERT_ADD', assetId, `${standard} · expires ${expires}`);
        showToast(`Calibration certificate added for ${assetId} & persisted to SQLite.`);
      });
    });
  }
}

// ============================================================================
// VIEW 3: VISIONOS AI CAMERA FEEDS & IEC 62443 CYBER OPS (#view-cyber-vision)
// ============================================================================
let visionAnimTimer = null;

function drawThermalSolarCanvas(canvas, t, solarAssetId) {
  if (!canvas) return;
  const c = canvas.getContext('2d');
  if (!c) return;
  const w = canvas.width;
  const h = canvas.height;

  const bg = c.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#120826');
  bg.addColorStop(0.5, '#2b0f4c');
  bg.addColorStop(1, '#1a0a33');
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);

  const cols = 6, rows = 4;
  const padX = 24, padY = 34;
  const cellW = (w - padX * 2) / cols;
  const cellH = (h - padY * 2) / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = padX + col * cellW + 2;
      const y = padY + r * cellH + 2;
      const isHotCell = (r === 1 && col === 4);
      const isSoiled = (r === 2 && (col === 1 || col === 2));
      c.fillStyle = isHotCell ? '#b91c1c' : isSoiled ? '#7c2d12' : '#3b1c6e';
      c.fillRect(x, y, cellW - 4, cellH - 4);
      c.strokeStyle = 'rgba(255,255,255,0.16)';
      c.lineWidth = 1;
      c.strokeRect(x, y, cellW - 4, cellH - 4);
    }
  }

  const hx = padX + 4.5 * cellW + Math.sin(t * 0.08) * 2;
  const hy = padY + 1.5 * cellH + Math.cos(t * 0.07) * 1.5;
  const pulse = 26 + Math.sin(t * 0.14) * 5;
  const rad = c.createRadialGradient(hx, hy, 2, hx, hy, pulse);
  rad.addColorStop(0, '#fef08a');
  rad.addColorStop(0.35, '#f97316');
  rad.addColorStop(0.7, 'rgba(239,68,68,0.65)');
  rad.addColorStop(1, 'rgba(239,68,68,0)');
  c.fillStyle = rad;
  c.beginPath();
  c.arc(hx, hy, pulse, 0, Math.PI * 2);
  c.fill();

  const bx1 = padX + 3.85 * cellW;
  const by1 = padY + 0.9 * cellH;
  const bw1 = cellW * 1.3;
  const bh1 = cellH * 1.2;
  c.strokeStyle = '#ef4444';
  c.lineWidth = 2;
  c.strokeRect(bx1, by1, bw1, bh1);
  const conf1 = (93.4 + Math.sin(t * 0.11) * 0.9).toFixed(1);
  const peakC = (68.4 + Math.sin(t * 0.09) * 1.3).toFixed(1);
  c.fillStyle = 'rgba(239,68,68,0.92)';
  c.fillRect(bx1, by1 - 15, 146, 15);
  c.fillStyle = '#ffffff';
  c.font = '700 9.5px Consolas, monospace';
  c.fillText(`HOTSPOT B4 ${conf1}% · ${peakC}°C`, bx1 + 4, by1 - 4);

  const bx2 = padX + 0.95 * cellW;
  const by2 = padY + 1.95 * cellH;
  const bw2 = cellW * 2.1;
  const bh2 = cellH * 1.1;
  c.strokeStyle = '#e5a00d';
  c.lineWidth = 1.6;
  c.setLineDash([4, 3]);
  c.strokeRect(bx2, by2, bw2, bh2);
  c.setLineDash([]);
  c.fillStyle = 'rgba(229,160,13,0.9)';
  c.fillRect(bx2, by2 - 14, 122, 14);
  c.fillStyle = '#0a0c0f';
  c.fillText('SOILING R2 87.2%', bx2 + 4, by2 - 3);

  c.fillStyle = 'rgba(10,12,15,0.78)';
  c.fillRect(0, 0, w, 22);
  c.fillStyle = '#22c3e6';
  c.font = '700 10px Consolas, monospace';
  c.fillText(`LWIR THERMAL · ${solarAssetId} · visionAddon=true`, 8, 14);
  c.fillStyle = '#10b981';
  c.fillText(`15 FPS · ${new Date().toTimeString().slice(0, 8)}`, w - 122, 14);

  const scaleGrad = c.createLinearGradient(0, 34, 0, h - 22);
  scaleGrad.addColorStop(0, '#fef08a');
  scaleGrad.addColorStop(0.35, '#ef4444');
  scaleGrad.addColorStop(0.7, '#7e22ce');
  scaleGrad.addColorStop(1, '#1e1b4b');
  c.fillStyle = scaleGrad;
  c.fillRect(w - 14, 34, 7, h - 56);
}

function drawOpticalSwitchgearCanvas(canvas, t, swAssetId) {
  if (!canvas) return;
  const c = canvas.getContext('2d');
  if (!c) return;
  const w = canvas.width;
  const h = canvas.height;

  c.fillStyle = '#0f141c';
  c.fillRect(0, 0, w, h);

  c.fillStyle = '#171f2b';
  c.fillRect(0, h * 0.66, w, h * 0.34);
  c.strokeStyle = '#e5a00d';
  c.lineWidth = 2;
  c.setLineDash([10, 6]);
  c.beginPath();
  c.moveTo(0, h * 0.78);
  c.lineTo(w, h * 0.78);
  c.stroke();
  c.setLineDash([]);

  for (let i = 0; i < 4; i++) {
    const cx = 24 + i * 76;
    c.fillStyle = '#252e3d';
    c.fillRect(cx, 38, 66, 108);
    c.strokeStyle = '#3b475c';
    c.lineWidth = 1.2;
    c.strokeRect(cx, 38, 66, 108);
    c.fillStyle = '#0b0e12';
    c.fillRect(cx + 10, 50, 26, 16);
    c.fillStyle = i === 0 ? '#22c3e6' : '#10b981';
    c.beginPath();
    c.arc(cx + 50, 58, 3.2, 0, Math.PI * 2);
    c.fill();
  }

  const intrusionActive = ui.rogueAlertActive || state.chillerOvertemp;
  c.fillStyle = intrusionActive ? 'rgba(239,68,68,0.18)' : 'rgba(34,195,230,0.08)';
  c.strokeStyle = intrusionActive ? '#ef4444' : '#22c3e6';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(16, 146);
  c.lineTo(230, 146);
  c.lineTo(255, 198);
  c.lineTo(10, 198);
  c.closePath();
  c.fill();
  c.stroke();

  const px = 278 + Math.sin(t * 0.05) * 32;
  const py = 104;
  c.fillStyle = '#facc15';
  c.beginPath();
  c.arc(px + 14, py + 8, 8, Math.PI, 0);
  c.fill();
  c.fillStyle = '#cbd5e1';
  c.fillRect(px + 9, py + 8, 10, 9);
  c.fillStyle = '#10b981';
  c.fillRect(px + 4, py + 18, 20, 32);
  c.fillStyle = '#334155';
  c.fillRect(px + 6, py + 50, 7, 26);
  c.fillRect(px + 15, py + 50, 7, 26);

  const conf = (98.4 + Math.cos(t * 0.1) * 0.6).toFixed(1);
  c.strokeStyle = '#10b981';
  c.lineWidth = 2;
  c.strokeRect(px - 2, py - 4, 32, 84);
  c.fillStyle = 'rgba(16,185,129,0.92)';
  c.fillRect(px - 28, py - 19, 102, 15);
  c.fillStyle = '#0a0c0f';
  c.font = '700 9px Consolas, monospace';
  c.fillText(`PPE HELMET ${conf}%`, px - 24, py - 8);

  c.fillStyle = intrusionActive ? 'rgba(239,68,68,0.9)' : 'rgba(16,185,129,0.85)';
  c.fillRect(18, 152, 152, 15);
  c.fillStyle = '#ffffff';
  c.fillText(intrusionActive ? 'HV BAY ZONE: ALERT (SIM)' : 'HV BAY INTRUSION: CLEAR', 22, 163);

  c.fillStyle = 'rgba(255,255,255,0.025)';
  for (let y = 24; y < h; y += 4) c.fillRect(0, y, w, 1);

  c.fillStyle = 'rgba(10,12,15,0.8)';
  c.fillRect(0, 0, w, 22);
  c.fillStyle = '#22c3e6';
  c.font = '700 10px Consolas, monospace';
  c.fillText(`OPTICAL PPE/INTRUSION · ${swAssetId} BAY`, 8, 14);
  c.fillStyle = '#10b981';
  c.fillText(`25 FPS · ${new Date().toTimeString().slice(0, 8)}`, w - 122, 14);
}

function drawVisionCanvasesNow() {
  if (state.activeView !== 'cyber-vision') return;
  const isPharma = state.activeSite === 'ctg-02';
  const solarAssetId = isPharma ? 'PV-P1' : 'PV-01';
  const swAssetId = isPharma ? 'MTR-P1' : 'MTR-01';
  ui.visionFrameTick += 1;
  if (!ui.visionPaused.cam1) {
    drawThermalSolarCanvas(document.getElementById('visCanvasThermal'), ui.visionFrameTick, solarAssetId);
  }
  if (!ui.visionPaused.cam2) {
    drawOpticalSwitchgearCanvas(document.getElementById('visCanvasOptical'), ui.visionFrameTick, swAssetId);
  }
}

function ensureVisionLoop() {
  // Synthetic vision animation loop disabled (zero simulator mode)
}

export function renderCyberVision(pane, ctx) {
  if (!pane) return;
  const bn = state.lang === 'bn';
  const isPharma = state.activeSite === 'ctg-02';
  const solarAssetId = isPharma ? 'PV-P1' : 'PV-01';
  const swAssetId = isPharma ? 'MTR-P1' : 'MTR-01';
  const solarAsset = state.assets[solarAssetId];
  const hasVisionAddon = Boolean(solarAsset?.visionAddon);
  const cyber = state.cyberOps || { compliancePct: 94, zones: [], certificates: [], firewallPorts: [], usbPolicy: {}, failedLogins: [] };

  const serverFailed = (state.auditLog || [])
    .filter(l => l.action === 'LOGIN_FAILED' || l.action === 'ROGUE_DEVICE_BLOCKED' || l.action === 'LEGACY_WRITE_BLOCKED')
    .map(l => ({ ts: l.ts, userId: l.target, source: '127.0.0.1 (SQLite Audit)', reason: l.detail, action: l.action }));
  const failedRows = [...serverFailed, ...(cyber.failedLogins || [])].slice(0, 10);

  const sbomRows = [
    { pkg: 'node:sqlite (Node 24 Built-In)',  lic: 'MIT',           cve: '0 Critical / 0 High', status: 'ALLOW' },
    { pkg: 'three@0.180.0 (Offline Vendored)', lic: 'MIT',           cve: '0 Critical / 0 High', status: 'ALLOW' },
    { pkg: 'pymodbus + asyncpg (Part 2)',      lic: 'BSD-3/Apache-2',cve: '0 Critical / 0 High', status: 'ALLOW' },
    { pkg: 'asyncua (OPC UA Client)',          lic: 'LGPL-3*',       cve: '0 Critical · Tracked Exception', status: 'TRACKED' },
    { pkg: 'fins==1.0.5 (Omron FINS)',         lic: 'GPLv2 TAINT',   cve: 'POLICY VIOLATION', status: 'BANNED' },
  ];

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          ${escHtml(tr(state.lang, 'cv.title'))}
          <span class="chip vision">visionAddon: ${hasVisionAddon ? 'true' : 'false'} (${escHtml(solarAssetId)})</span>
          <span class="chip ok">IEC 62443 · ${cyber.compliancePct}%</span>
        </div>
        <div class="view-sub">${escHtml(tr(state.lang, 'cv.sub'))}</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="btn sm" id="cvRefreshAuditBtn">↻ ${bn ? 'সার্ভার অডিট রিফ্রেশ' : 'Refresh Server Audit'}</button>
        <button class="btn sm warn" id="cvTestS7Btn">🛡 Test Legacy s7-write (404)</button>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(state.lang, 'vision.title'))}</span>
        <div style="display:flex;gap:5px;align-items:center;">
          <span class="chip vision">VisionOS Edge AI · visionAddon=true</span>
          <span class="chip warn">SIMULATED STREAMS · 0 EXTERNAL RTSP</span>
        </div>
      </div>
      <div class="panel-body">
        <div class="grid-2" style="margin-bottom:${ui.visionSnapshots.length ? '10px' : '0'};">
          <div class="camera-feed-card">
            <div class="panel-head" style="min-height:28px;">
              <span class="pane-title">1. Thermal Rooftop Solar ${escHtml(solarAssetId)} · Hotspot &amp; String Defect</span>
              <span class="chip vision">visionAddon: true</span>
            </div>
            <canvas id="visCanvasThermal" width="420" height="214" style="width:100%;height:214px;display:block;background:#0a0c0f;"></canvas>
            <div style="padding:7px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;background:var(--bg-elevated);border-top:1px solid var(--border-hairline);">
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                <button type="button" class="btn sm ${ui.visionPaused.cam1 ? 'warn' : 'ok'}" id="visPause1">${ui.visionPaused.cam1 ? '▶ Live' : '⏸ Pause'}</button>
                <button type="button" class="btn sm" id="visSnap1">📷 Capture Snapshot</button>
              </div>
              <button type="button" class="btn sm primary" id="visFly1">⌖ Fly 3D Camera to ${escHtml(solarAssetId)}</button>
            </div>
          </div>

          <div class="camera-feed-card">
            <div class="panel-head" style="min-height:28px;">
              <span class="pane-title">2. Switchgear Bay ${escHtml(swAssetId)} · Optical PPE &amp; Intrusion</span>
              <span class="chip ok">PPE 98.4%</span>
            </div>
            <canvas id="visCanvasOptical" width="420" height="214" style="width:100%;height:214px;display:block;background:#0a0c0f;"></canvas>
            <div style="padding:7px 8px;display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;background:var(--bg-elevated);border-top:1px solid var(--border-hairline);">
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                <button type="button" class="btn sm ${ui.visionPaused.cam2 ? 'warn' : 'ok'}" id="visPause2">${ui.visionPaused.cam2 ? '▶ Live' : '⏸ Pause'}</button>
                <button type="button" class="btn sm" id="visSnap2">📷 Capture Snapshot</button>
              </div>
              <button type="button" class="btn sm primary" id="visFly2">⌖ Fly 3D Camera to ${escHtml(swAssetId)}</button>
            </div>
          </div>
        </div>

        ${ui.visionSnapshots.length ? `
          <div style="border-top:1px solid var(--border-hairline);padding-top:8px;">
            <div class="pane-title" style="margin-bottom:6px;">Captured VisionOS Audit Snapshots (${ui.visionSnapshots.length})</div>
            <div style="display:flex;gap:8px;overflow-x:auto;">
              ${ui.visionSnapshots.slice(0, 4).map(s => `
                <div style="border:1px solid var(--border-subtle);background:var(--bg-input);padding:4px;width:156px;flex-shrink:0;">
                  <img src="${s.dataUrl}" alt="${escHtml(s.label)}" style="width:100%;height:74px;object-fit:cover;display:block;margin-bottom:3px;"/>
                  <div style="font-size:9.5px;font-weight:700;color:var(--text-primary);">${escHtml(s.label)}</div>
                  <div class="num" style="font-size:9px;color:var(--text-muted);">${escHtml(s.ts)}</div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'cyber.certs'))}</span>
          <span class="chip ok">Ed25519 · TLS 1.3</span>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>ID / CN · Alg</th><th>Expires</th><th class="num-col">Left</th><th></th></tr></thead>
              <tbody>
                ${(cyber.certificates || []).map((cert, idx) => {
                  const dl = daysUntil(cert.expires);
                  const cls = dl <= 60 ? 'warn' : 'ok';
                  return `
                    <tr>
                      <td style="max-width:190px;"><strong>${escHtml(cert.id)}</strong><div class="con-bus-sub num" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(cert.cn)}">${escHtml(cert.cn)} · ${escHtml(cert.alg)}</div></td>
                      <td class="num nw">${escHtml(cert.expires)}</td>
                      <td class="num-col"><span class="chip ${cls} num">${dl}d</span></td>
                      <td class="nw"><button type="button" class="btn sm" data-cert-rot="${idx}" title="Rotate certificate (SIM)">Rotate</button></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'cyber.failed'))}</span>
          <span class="chip ${serverFailed.length ? 'warn' : 'ok'} num">${failedRows.length} EVENTS</span>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>Time</th><th>Target / User · Detail</th><th>Event</th></tr></thead>
              <tbody>
                ${failedRows.map(f => `
                  <tr>
                    <td class="num nw">${escHtml(f.ts)}</td>
                    <td style="max-width:210px;"><strong class="num" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(f.userId)}">${escHtml(f.userId)}</strong><div style="font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(f.reason)}">${escHtml(f.reason)}</div></td>
                    <td class="nw"><span class="chip ${String(f.action).includes('FAILED') || String(f.action).includes('BLOCKED') ? 'crit' : 'warn'}" title="${escHtml(f.action)}">${escHtml(String(f.action).includes('ROGUE') ? 'ROGUE' : String(f.action).includes('LEGACY') ? 'BLOCKED' : String(f.action).includes('FAIL') ? 'FAILED' : String(f.action).replace(/_/g, ' ').slice(0, 10))}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'cyber.fw'))}</span>
          <span class="chip ok num">Loopback · s7-write=404</span>
        </div>
        <div class="panel-body">
          ${ui.s7WriteTestResult ? `
            <div style="padding:6px 8px;margin-bottom:8px;border:1px solid ${ui.s7WriteTestResult.startsWith('LIVE PROBE VERIFIED:') ? 'var(--status-ok-border)' : 'var(--alarm-crit-border)'};background:${ui.s7WriteTestResult.startsWith('LIVE PROBE VERIFIED:') ? 'var(--status-ok-bg)' : 'var(--alarm-crit-bg)'};color:${ui.s7WriteTestResult.startsWith('LIVE PROBE VERIFIED:') ? 'var(--status-ok)' : 'var(--alarm-crit)'};font-size:10.5px;" class="num">
              ${escHtml(ui.s7WriteTestResult)}
            </div>
          ` : ''}
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>Port</th><th>Bind / CIDR</th><th>Service</th><th>Policy</th></tr></thead>
              <tbody>
                ${(cyber.firewallPorts || []).map(fw => `
                  <tr>
                    <td class="num"><strong>${escHtml(fw.port)}</strong></td>
                    <td class="num">${escHtml(fw.bind)}</td>
                    <td>${escHtml(fw.service)}</td>
                    <td><span class="chip ${fw.policy.startsWith('DENY') ? 'crit' : fw.policy === 'ALLOW_LOOPBACK' ? 'cyan' : 'ok'}">${escHtml(fw.policy)}</span></td>
                  </tr>
                `).join('')}
                <tr>
                  <td class="num"><strong>HTTP POST</strong></td>
                  <td class="num">/api/communication/s7-write</td>
                  <td>Legacy PLC Write Route</td>
                  <td><span class="chip crit">404 HARD REMOVED</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Live SBOM / CVE Matrix &amp; ${escHtml(tr(state.lang, 'cyber.usb'))}</span>
          <span class="chip ok">0 CRITICAL CVE</span>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="margin-bottom:10px;">
            <table class="data-table compact">
              <thead><tr><th>Package / Driver</th><th>License</th><th>CVE / Policy</th><th>Gate</th></tr></thead>
              <tbody>
                ${sbomRows.map(s => `
                  <tr>
                    <td class="num"><strong>${escHtml(s.pkg)}</strong></td>
                    <td class="num">${escHtml(s.lic)}</td>
                    <td style="font-size:10px;">${escHtml(s.cve)}</td>
                    <td><span class="chip ${s.status === 'BANNED' ? 'crit' : s.status === 'TRACKED' ? 'warn' : 'ok'}">${escHtml(s.status)}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div class="kv-table" style="margin-bottom:0;">
            <div class="kv-item"><span class="k">USB Removable Storage</span><span class="v"><span class="chip crit">${escHtml(cyber.usbPolicy?.removableStorage || 'DENY_WRITE_AND_EXEC')}</span></span></div>
            <div class="kv-item"><span class="k">Authorized Hardware Keys</span><span class="v num">${escHtml((cyber.usbPolicy?.authorizedTokens || []).join(', '))}</span></div>
            <div class="kv-item"><span class="k">Last Blocked USB Event</span><span class="v" style="font-size:10px;color:var(--status-warn);">${escHtml(cyber.usbPolicy?.lastBlockedEvent || 'None')}</span></div>
            <div class="kv-item"><span class="k">Auto-Lock Screen Timeout</span><span class="v num">${cyber.usbPolicy?.autoLockTimeoutMin || 15} min</span></div>
          </div>
        </div>
      </div>
    </div>
  `;

  ensureVisionLoop();
  drawVisionCanvasesNow();

  pane.querySelector('#visPause1')?.addEventListener('click', () => {
    ui.visionPaused.cam1 = !ui.visionPaused.cam1;
    renderCyberVision(pane, ctx);
  });
  pane.querySelector('#visPause2')?.addEventListener('click', () => {
    ui.visionPaused.cam2 = !ui.visionPaused.cam2;
    renderCyberVision(pane, ctx);
  });
  const captureCanvas = (canvasId, label) => {
    const cv = document.getElementById(canvasId);
    if (!cv) return;
    try {
      const dataUrl = cv.toDataURL('image/png');
      ui.visionSnapshots.unshift({ label, ts: new Date().toTimeString().slice(0, 8), dataUrl });
      if (ui.visionSnapshots.length > 6) ui.visionSnapshots.pop();
      logAudit('VISION_SNAPSHOT', label, `Captured VisionOS AI frame (${cv.width}x${cv.height})`);
      showToast(`Captured VisionOS snapshot: ${label}`);
      renderCyberVision(pane, ctx);
    } catch {
      showToast('Snapshot capture unavailable.');
    }
  };
  pane.querySelector('#visSnap1')?.addEventListener('click', () => captureCanvas('visCanvasThermal', `${solarAssetId} Thermal IR`));
  pane.querySelector('#visSnap2')?.addEventListener('click', () => captureCanvas('visCanvasOptical', `${swAssetId} Optical PPE`));

  pane.querySelector('#visFly1')?.addEventListener('click', () => (ctx.flyToAsset || ctx.flyTo3DAsset)?.(solarAssetId));
  pane.querySelector('#visFly2')?.addEventListener('click', () => (ctx.flyToAsset || ctx.flyTo3DAsset)?.(swAssetId));

  pane.querySelector('#cvRefreshAuditBtn')?.addEventListener('click', async () => {
    await hydrateFromBackend();
    showToast('Refreshed live SQLite audit & failed-login records.');
    renderCyberVision(pane, ctx);
  });

  pane.querySelector('#cvTestS7Btn')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/communication/s7-write', { method: 'POST' });
      if (res.status === 404) {
        ui.s7WriteTestResult = 'LIVE PROBE VERIFIED: POST /api/communication/s7-write → HTTP 404 (ROUTE REMOVED / HARD BLOCKED · READ_ONLY_MODE=true)';
        await hydrateFromBackend();
        showToast('Legacy s7-write probe verified: HTTP 404 (route removed / hard blocked).');
      } else if (res.status === 401 || res.status === 403 || res.status === 405) {
        ui.s7WriteTestResult = `LIVE PROBE WARNING: POST /api/communication/s7-write → HTTP ${res.status} (DENIED, NOT 404 REMOVED — CHECK POLICY)`;
        showToast(`Legacy s7-write probe returned HTTP ${res.status} (denied, expected 404 route removal).`);
      } else {
        ui.s7WriteTestResult = `LIVE PROBE POLICY ALERT: POST /api/communication/s7-write → HTTP ${res.status} (UNEXPECTED RESPONSE — NOT HARD BLOCKED; AUDIT POLICY)`;
        showToast(`POLICY ALERT: Legacy s7-write probe returned HTTP ${res.status} — NOT hard blocked!`);
      }
    } catch {
      ui.s7WriteTestResult = 'PROBE UNVERIFIED (OFFLINE / NETWORK ERROR): POST /api/communication/s7-write received no HTTP response — status unknown.';
      showToast('Legacy s7-write probe failed: backend unreachable (status unverified).');
    }
    renderCyberVision(pane, ctx);
  });

  if (state.role === 'viewer') {
    pane.querySelectorAll('[data-cert-rot]').forEach(btn => {
      btn.disabled = true;
      btn.title = 'Viewer Role — Read Only';
    });
  }

  pane.querySelectorAll('[data-cert-rot]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (state.role === 'viewer') return;
      const idx = Number(btn.dataset.certRot);
      const curCert = cyber.certificates[idx];
      if (!curCert) return;
      const nextCyber = structuredClone(cyber);
      const cert = nextCyber.certificates[idx];
      const nextYear = new Date();
      nextYear.setFullYear(nextYear.getFullYear() + 2);
      cert.expires = nextYear.toISOString().slice(0, 10);
      cert.daysLeft = daysUntil(cert.expires);
      cert.status = 'VALID';
      Promise.resolve(persistCollection('cyber_events', nextCyber)).then((res) => {
        if (!res || !res.ok) {
          showToast(`Failed to persist rotation for ${cert.id} (${res?.error || (res?.offline ? 'offline' : `HTTP ${res?.status || 'ERR'}`)}) — certificate unchanged.`);
          return;
        }
        state.cyberOps = nextCyber;
        logAudit('CERT_ROTATE_SIM', cert.id, `Rotated ${cert.cn} (${cert.alg}) valid until ${cert.expires} (SIM)`);
        showToast(`Rotated ${cert.id} certificate (SIM) — valid until ${cert.expires}.`);
        renderCyberVision(pane, ctx);
      });
    });
  });
}

// ============================================================================
// LIGHTWEIGHT 1 HZ ENTERPRISE TICK PATCHER (ZERO DOM NUKE / ZERO FOCUS LOSS!)
// ============================================================================
export function patchEnterpriseTick(activeView, pane) {
  if (!pane) return;
  const snap = getEffectiveSnapshot();

  if (activeView === 'fleet-gis') {
    stepPurdueLinkMetrics();
    (state.gisSites || []).forEach(s => {
      const st = getLiveGisSiteStats(s, snap);
      const kwEl = document.getElementById(`gis-pin-kw-${s.id}`);
      if (kwEl) kwEl.textContent = `${st.activeKw} kW${st.alarmsActive ? ` · ${st.alarmsActive} ALM` : ''}`;
      const wxEl = document.getElementById(`gis-wx-${s.id}`);
      if (wxEl) wxEl.textContent = `☀ ${st.irrad} W/m² · ${st.tempC}°C`;
      const rowEl = document.getElementById(`gis-row-kw-${s.id}`);
      if (rowEl) rowEl.textContent = `${st.activeKw} kW`;
      if (s.id === state.selectedGisSiteId) {
        const dKw = document.getElementById('gisDetailKw');
        if (dKw) dKw.innerHTML = `<strong>${st.activeKw} kW</strong> / ${s.capacityKw} kW`;
        const dSol = document.getElementById('gisDetailSol');
        if (dSol) dSol.textContent = `-${st.solarKw} kW`;
        const dWx = document.getElementById('gisDetailWx');
        if (dWx) dWx.textContent = `☀ ${st.irrad} W/m² · ${st.tempC}°C (${st.wxLabel})`;
        const dAlm = document.getElementById('gisDetailAlm');
        if (dAlm) {
          dAlm.textContent = `${st.alarmsActive} ACTIVE`;
          dAlm.className = `chip ${st.alarmsActive ? 'crit' : 'ok'}`;
        }
      }
    });
    const links = state.purdueTopology?.links || [];
    links.forEach((lk, idx) => {
      const el = document.getElementById(`purdue-lk-${idx}`);
      if (!el) return;
      const m = getLinkLiveMetric(idx);
      el.textContent = `${m.ms}ms · ${m.drop}% drop`;
    });
    return;
  }

  if (activeView === 'enterprise-ops') {
    if (ui.opsSubtab === 'dashboards') {
      const dash = (state.dashboards || []).find(d => d.id === state.activeDashboardId) || state.dashboards?.[0];
      if (!dash) return;
      const isPharma = state.activeSite === 'ctg-02';
      const inc = snap.assets?.[isPharma ? 'MTR-P1' : 'MTR-01'];
      const sol = snap.assets?.[isPharma ? 'PV-P1' : 'PV-01'];
      const incKw = inc ? Math.abs(inc.kw) : 780;
      const solKw = sol ? Math.abs(sol.kw) : 112;

      dash.widgets.forEach(w => {
        if (w.type === 'energy_sankey') {
          const gEl = pane.querySelector(`[data-w-val="${w.id}-grid"]`);
          const sEl = pane.querySelector(`[data-w-val="${w.id}-sol"]`);
          if (gEl) gEl.textContent = `${Math.max(0, +(incKw - solKw).toFixed(1))} kW`;
          if (sEl) sEl.textContent = `${solKw.toFixed(1)} kW`;
          return;
        }
        if (w.type === 'feeder_heatmap') {
          Object.entries(snap.assets || {}).forEach(([id, fa]) => {
            const el = pane.querySelector(`[data-w-val="${w.id}-${id}"]`);
            if (el && isAssetAllowed(id)) {
              const pct = Math.min(115, Math.round((Math.abs(fa.kw || 0) / Math.max(1, fa.ratedKw || 200)) * 100));
              el.textContent = `${pct}%`;
            }
          });
          return;
        }
        const el = pane.querySelector(`[data-w-val="${w.id}"]`);
        if (!el) return;
        const aid = resolveSiteAssetId(w.assetId, snap);
        const a = snap.assets?.[aid];
        const allowed = w.assetId === 'ALL' || isAssetAllowed(aid);
        if (w.type === 'bdt_meter') {
          el.textContent = `৳ ${Math.round(Math.max(0, incKw - solKw) * BD_TARIFF.peakRateBdt).toLocaleString()}`;
        } else if (w.type === 'solar_pie' || w.type === 'solar_gauge') {
          el.textContent = `${Math.min(100, +((solKw / Math.max(1, incKw)) * 100).toFixed(1))}%`;
        } else if (w.type === 'alarm_pareto' || w.type === 'alarm_feed') {
          const cnt = (snap.alarms || []).filter(al => al.status === 'ACTIVE' && isAssetAllowed(al.asset)).length;
          el.textContent = `${cnt} ACTIVE`;
        } else if (allowed && a) {
          const val = w.unit === '°C' && a.temp !== undefined ? `${a.temp.toFixed(1)} °C`
            : w.unit === 'm³/h' && a.flow !== undefined ? `${a.flow.toFixed(1)} m³/h`
            : `${a.kw.toFixed(1)} ${w.unit || 'kW'}`;
          el.textContent = val;
        }
      });
    } else if (ui.opsSubtab === 'batch') {
      const b = (state.isa88?.activeBatches || []).find(x => x.id === ui.selectedBatchId);
      if (b && String(b.state).startsWith('RUNNING') && b.progressPct < 100) {
        b.progressPct = Math.min(100, +(b.progressPct + 0.5).toFixed(1));
        const progEl = document.getElementById('batchProgChip');
        if (progEl) progEl.textContent = `${Math.round(b.progressPct)}%`;
      }
    }
    return;
  }

  if (activeView === 'cyber-vision') {
    drawVisionCanvasesNow();
  }
}
