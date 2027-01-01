// Operations Views: Targeted-Patch Overview, IEC 60617 2D SLD (Auto/CAD) + Persistent 3D Console (Floor/Gizmo/GLB/Popout),
// ISA-18.2 Alarms + Rule Authoring CRUD + Semantic RCA DAG + Site-Filtered Persistent SOPs,
// Multi-Y Historian + Click-Drag Zoom Brush + Alarm Annotations + XY Scatter + PNG/CSV Export,
// Real OpenXML .xlsx / Bangla Print-PDF + origin_mode=LIVE 409 Billing Gate + Full Report Schedule CRUD

import { CONTRACTS, SITE_BLUEPRINTS, BD_TARIFF } from './data.js';
import {
  state, savePref, isAssetAllowed, getEffectiveQuality, getEffectiveSnapshot,
  getEffectiveSeries, getSiteBlueprint, switchSite, unshelveAlarm,
  persistCollection, getExportUrl, logAudit, notify, showToast,
  fetchProjectTrends, getActiveClientProject, updateActiveProjectWorkspaceState,
} from './store.js';
import { escHtml, renderMonaco, renderMAI, downloadFile, tr } from './utils.js';
import { twin3D } from './twin3d.js';

function isBessAsset(id, a) {
  return Boolean(a && (a.assetClass === 'bess' || a.socPct !== undefined || /^BESS/i.test(String(id || ''))));
}

function formatBessMetric(a) {
  const soc = a?.socPct ?? 84;
  const tempPart = a?.temp !== undefined ? ` · ${Number(a.temp).toFixed(1)} °C` : '';
  return `SOC ${soc}%${tempPart}`;
}

// Bilingual helper: checks i18n.js dictionary first, falls back to explicit EN/BN strings
function t(key, enFallback, bnFallback) {
  const hit = tr(state.lang, key);
  if (hit && hit !== key) return hit;
  return state.lang === 'bn' ? (bnFallback || enFallback || key) : (enFallback || key);
}

// ==================== HELPER: CRISP 20x16 IEC 60617 EQUIPMENT GLYPHS ====================
function iecGlyphSvg(kind, x, y, color) {
  switch (kind) {
    case 'transformer':
      return `<g transform="translate(${x},${y})" stroke="${color}" fill="none" stroke-width="1.5">
        <circle cx="6.5" cy="8" r="5"/>
        <circle cx="13.5" cy="8" r="5"/>
      </g>`;
    case 'incomer':
      return `<g transform="translate(${x},${y})" stroke="${color}" fill="none" stroke-width="1.5">
        <rect x="2" y="2" width="16" height="12" rx="1"/>
        <line x1="5" y1="11" x2="15" y2="5" stroke-width="1.8"/>
        <circle cx="5" cy="11" r="1.1" fill="${color}"/>
        <circle cx="15" cy="5" r="1.1" fill="${color}"/>
      </g>`;
    case 'solar':
      return `<g transform="translate(${x},${y})" stroke="${color}" fill="none" stroke-width="1.3">
        <polygon points="2,13 5,3 18,3 15,13"/>
        <line x1="10" y1="3" x2="8.5" y2="13"/>
        <line x1="3.5" y1="8" x2="16.5" y2="8"/>
      </g>`;
    case 'chiller':
      return `<g transform="translate(${x},${y})" stroke="${color}" fill="none" stroke-width="1.3">
        <rect x="1.5" y="2" width="17" height="12" rx="1.5"/>
        <ellipse cx="6.5" cy="8" rx="3" ry="3.2"/>
        <ellipse cx="13.5" cy="8" rx="3" ry="3.2"/>
        <line x1="6.5" y1="8" x2="13.5" y2="8"/>
      </g>`;
    case 'pump':
      return `<g transform="translate(${x},${y})" stroke="${color}" fill="none" stroke-width="1.4">
        <circle cx="9.5" cy="8" r="6"/>
        <polygon points="8,4.8 14,8 8,11.2" fill="${color}" stroke="none"/>
      </g>`;
    default: // feeder / meter
      return `<g transform="translate(${x},${y})" stroke="${color}" fill="none" stroke-width="1.4">
        <circle cx="10" cy="8" r="6.2"/>
        <text x="10" y="10.6" text-anchor="middle" font-family="var(--font-mono)" font-size="6.8" font-weight="700" fill="${color}" stroke="none">kW</text>
      </g>`;
  }
}

function fmtShortUid(uid) {
  if (!uid) return '—';
  if (uid.length <= 14) return uid;
  return `${uid.slice(0, 5)}…${uid.slice(-8)}`;
}

function triggerPopout(ctx, target) {
  if (ctx?.openPopout) {
    ctx.openPopout(target);
    return;
  }
  const url = `/?popout=${encodeURIComponent(target)}`;
  const win = window.open(url, `ngx_popout_${target}`, 'width=1280,height=800,noopener');
  if (!win) {
    showToast(t('toast.popoutBlocked', `Popup blocked — open ${url} in a second monitor window.`, `পপআপ ব্লক হয়েছে — দ্বিতীয় মনিটরে ${url} খুলুন।`));
  } else {
    logAudit('POPOUT_OPEN', target, `Opened multi-monitor popout window (${url})`);
  }
}

// ==================== VIEW 1: OVERVIEW & FLEET (TARGETED IN-PLACE PATCHING) ====================
export function renderOverview(pane, ctx) {
  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const key = `${state.activeSite}:${state.role}:${state.persona}:${state.lang}:${state.quickStartDismissed}:${state.selectedContract}:${Object.keys(snap.assets).join(',')}:${state.dvrMode}:${Object.keys(SITE_BLUEPRINTS).length}`;

  if (pane.dataset.ovKey !== key) {
    pane.dataset.ovKey = key;
    const isAdvanced = state.persona !== 'operator';

    const qsHtml = !state.quickStartDismissed ? `
      <div class="quickstart-strip">
        <div style="flex:1;min-width:260px;">
          <div style="font-weight:700;font-size:12px;color:var(--flow-cyan);margin-bottom:2px;">${escHtml(tr(state.lang, 'qs.title'))}</div>
          <div style="font-size:11.5px;color:var(--text-secondary);">${escHtml(tr(state.lang, 'qs.body'))}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn sm primary" id="qsGoConsole">${escHtml(tr(state.lang, 'qs.btnConsole'))}</button>
          <button class="btn sm" id="qsGoAi">${escHtml(tr(state.lang, 'qs.btnAi'))}</button>
          <button class="btn sm" id="qsDismiss">${escHtml(tr(state.lang, 'qs.dismiss'))}</button>
        </div>
      </div>` : '';

    const contractsPanel = isAdvanced ? `
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(t('ov.contractsTitle', '5 Frozen Narrow-Waist Contracts (ngx-contracts v1)', '৫টি স্থির ন্যারো-ওয়েস্ট কনট্র্যাক্ট (ngx-contracts v1)'))}</span>
          <span class="chip cyan">${escHtml(t('ov.contractsBadge', '10-Year Plug-In Spine · Zero Core Rewrites', '১০-বছর প্লাগ-ইন স্পাইন · ০ কোর রিরাইট'))}</span>
        </div>
        <div class="panel-body">
          <div class="seg-group" style="margin-bottom:8px;flex-wrap:wrap;">
            ${CONTRACTS.map(c => `<button class="seg-btn ${state.selectedContract === c.id ? 'active' : ''}" data-contract="${escHtml(c.id)}">${escHtml(c.id)}</button>`).join('')}
          </div>
          ${(() => {
            const c = CONTRACTS.find(x => x.id === state.selectedContract) || CONTRACTS[0];
            return `
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px;">
                <div><strong>${escHtml(c.title)}</strong> <span style="color:var(--text-muted);font-size:11px;">· ${escHtml(c.owner)}</span></div>
                <span class="chip ok">CONTRACT v1 FROZEN</span>
              </div>
              <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:6px;">${escHtml(c.summary)}</div>
              <div class="monaco">${renderMonaco(c.schema.split('\n'))}</div>`;
          })()}
        </div>
      </div>` : '';

    pane.innerHTML = `
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>${escHtml(t(`site.${bp.id}`, bp.name, bp.name))}</span>
            <span class="chip cyan">${escHtml(bp.sector)}</span>
            <span class="chip ${state.dvrMode === 'replay' ? 'warn' : 'ok'}" id="ovModeChip">${state.dvrMode === 'replay' ? t('ov.replayBadge', 'TIME-MACHINE REPLAY', 'টাইম-মেশিন রিপ্লে') : t('ov.liveBadge', 'LIVE SSE', 'লাইভ SSE')}</span>
          </div>
          <div class="view-sub">${escHtml(tr(state.lang, 'sub.overview'))} · <code>${escHtml(state.rev)}</code>${isAdvanced ? ' · <code>stale_ui_mismatch == 0</code>' : ''}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn primary" id="ovOpenSplit">${escHtml(tr(state.lang, 'ov.openSplit'))}</button>
          <button class="btn" id="ovOpenAlarms"><span id="ovAlarmCount">0</span> ${escHtml(tr(state.lang, 'ov.activeAlarms'))}</button>
        </div>
      </div>

      ${qsHtml}

      <div class="grid-4">
        <div class="kpi-card" id="ovKpiLoadCard">
          <div class="kpi-label"><span>${escHtml(tr(state.lang, 'kpi.load'))}</span><span class="chip ok" id="ovKpiLoadQ">GOOD</span></div>
          <div class="kpi-value num" id="ovKpiLoadVal">—</div>
          <div class="kpi-meta" id="ovKpiLoadMeta">—</div>
          <div id="ovKpiLoadMai"></div>
        </div>

        <div class="kpi-card" id="ovKpiCompCard">
          <div class="kpi-label"><span>${escHtml(tr(state.lang, 'kpi.comp'))}</span><span class="chip ok">GO ≥ 99%</span></div>
          <div class="kpi-value num" id="ovKpiCompVal">—</div>
          <div class="kpi-meta" id="ovKpiCompMeta">—</div>
          <div id="ovKpiCompMai"></div>
        </div>

        <div class="kpi-card" id="ovKpiBdtCard">
          <div class="kpi-label"><span>${escHtml(tr(state.lang, 'kpi.energy'))}</span><span class="chip vision">BDT</span></div>
          <div class="kpi-value num" id="ovKpiBdtVal">—</div>
          <div class="kpi-meta" id="ovKpiBdtMeta">—</div>
          <div id="ovKpiBdtMai"></div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label"><span>${escHtml(tr(state.lang, 'kpi.esg'))}</span><span class="chip vision">ESG</span></div>
          <div class="kpi-value num" id="ovKpiEsgVal">—</div>
          <div class="kpi-meta" id="ovKpiEsgMeta">—</div>
          <div id="ovKpiEsgMai"></div>
        </div>
      </div>

      <div class="grid-2-1">
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">${escHtml(tr(state.lang, 'ov.matrixTitle'))}</span>
            <span class="chip cyan num">${Object.keys(snap.assets).length} ${escHtml(t('ov.assetsUnit', 'Assets', 'অ্যাসেট'))}</span>
          </div>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>${escHtml(tr(state.lang, 'tbl.asset'))}</th>
                  <th>${escHtml(tr(state.lang, 'tbl.model'))}</th>
                  <th class="num-col">${escHtml(tr(state.lang, 'tbl.load'))}</th>
                  <th>${escHtml(tr(state.lang, 'tbl.quality'))}</th>
                  <th class="num-col">${escHtml(t('ov.rulVib', 'RUL / Vib', 'RUL / কম্পন'))}</th>
                </tr>
              </thead>
              <tbody id="ovMatrixBody">
                ${Object.entries(snap.assets).map(([id, a]) => {
                  const allowed = isAssetAllowed(id);
                  return `<tr id="ov-row-${escHtml(id)}" class="${state.selectedAsset === id ? 'selected' : ''} ${!allowed ? 'masked-row' : ''}" data-sel-asset="${escHtml(id)}">
                    <td class="num asset-id-cell"><strong>${escHtml(id)}</strong></td>
                    <td>${allowed ? escHtml(a.name) : escHtml(t('ov.restricted', 'Restricted Device', 'সীমিত ডিভাইস'))}<div style="font-size:10px;color:var(--text-muted);">${allowed ? escHtml(a.model) : 'ACL Masked (' + escHtml(state.role) + ')'}</div></td>
                    <td class="num num-col" id="ov-met-${escHtml(id)}" style="white-space:nowrap;">—</td>
                    <td><span class="chip" id="ov-q-${escHtml(id)}">—</span></td>
                    <td class="num num-col" id="ov-rul-${escHtml(id)}" style="white-space:nowrap;">${allowed ? `${a.rulDays}d · ${a.vibMmS} mm/s` : '—'}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">${escHtml(tr(state.lang, 'ov.fleetTitle'))}</span>
            <span class="chip ok">${Object.keys(SITE_BLUEPRINTS).length} ${escHtml(t('ov.sitesOnline', 'Sites Online (Sim)', 'সাইট অনলাইন (সিম)'))}</span>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
            ${Object.values(SITE_BLUEPRINTS).map(s => `
              <div style="border:1px solid ${s.id === state.activeSite ? 'var(--flow-cyan-border)' : 'var(--border-subtle)'};background:${s.id === state.activeSite ? 'var(--flow-cyan-bg)' : 'var(--bg-elevated)'};padding:8px;cursor:pointer;" data-switch-site="${escHtml(s.id)}">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
                  <strong style="font-size:12px;">${escHtml(t(`site.${s.id}`, s.name, s.name))}</strong>
                  <span class="chip ${s.id === state.activeSite ? 'cyan' : ''}">${s.id === state.activeSite ? t('ov.activeLbl', 'ACTIVE', 'সক্রিয়') : t('ov.switchLbl', 'SWITCH', 'পরিবর্তন')}</span>
                </div>
                <div style="font-size:11px;color:var(--text-secondary);">${escHtml(s.region)}</div>
                <div class="num" style="font-size:10.5px;color:var(--text-muted);margin-top:4px;">${Object.keys(s.assets).length} ${escHtml(t('ov.uniqueAssets', 'unique assets', 'অ্যাসেট'))} · ${s.kwh24h.toLocaleString()} kWh/24h · MD ${s.contractedMdKw} kW</div>
              </div>
            `).join('')}

            <div class="kv-table" style="margin-bottom:0;">
              <div class="kv-item"><span class="k">${escHtml(t('ov.archLbl', 'Architecture', 'আর্কিটেকচার'))}</span><span class="v">2 OS Procs (Py Collector + Node App)</span></div>
              <div class="kv-item"><span class="k">${escHtml(t('ov.hwGate', 'Hardware Gate', 'হার্ডওয়্যার গেট'))}</span><span class="v"><span class="chip warn">physical test pending</span></span></div>
              <div class="kv-item"><span class="k">${escHtml(t('ov.writeAuth', 'Write Authority', 'রাইট নিয়ন্ত্রণ'))}</span><span class="v"><span class="chip ok">0 Writes · READ_ONLY</span></span></div>
              <div class="kv-item"><span class="k">${escHtml(t('ov.chillerStat', 'Chiller Status', 'চিলার অবস্থা'))}</span><span class="v num" id="ovChillerStat">—</span></div>
            </div>
          </div>
        </div>
      </div>

      ${contractsPanel}
    `;

    pane.querySelector('#qsGoConsole')?.addEventListener('click', () => ctx.setView('console'));
    pane.querySelector('#qsGoAi')?.addEventListener('click', () => ctx.openCopilot());
    pane.querySelector('#qsDismiss')?.addEventListener('click', () => {
      state.quickStartDismissed = true;
      savePref('quickStartDismissed', true);
      pane.dataset.ovKey = '';
      renderOverview(pane, ctx);
    });
    pane.querySelector('#ovOpenSplit')?.addEventListener('click', () => {
      state.consoleMode = 'split';
      savePref('consoleMode', 'split');
      ctx.setView('console');
    });
    pane.querySelector('#ovOpenAlarms')?.addEventListener('click', () => ctx.setView('alarms'));

    pane.querySelectorAll('[data-sel-asset]').forEach(trEl => {
      trEl.addEventListener('click', () => {
        state.selectedAsset = trEl.dataset.selAsset;
        ctx.renderInspector();
        patchOverview(pane);
      });
    });

    pane.querySelectorAll('[data-switch-site]').forEach(card => {
      card.addEventListener('click', () => {
        if (card.dataset.switchSite !== state.activeSite) {
          switchSite(card.dataset.switchSite);
          ctx.syncSiteSelect?.();
        }
      });
    });

    pane.querySelectorAll('[data-contract]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedContract = btn.dataset.contract;
        pane.dataset.ovKey = '';
        renderOverview(pane, ctx);
      });
    });
  }

  patchOverview(pane);
}

export function patchOverview(pane) {
  if (!pane || !pane.dataset.ovKey) return;
  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const incomerId = snap.assets['MTR-P1'] ? 'MTR-P1' : (snap.assets['MTR-01'] ? 'MTR-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'incomer') || Object.keys(snap.assets)[0]);
  const solarId = snap.assets['PV-P1'] ? 'PV-P1' : (snap.assets['PV-01'] ? 'PV-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'solar'));
  const chillerId = (snap.assets['CHL-P1'] && !isBessAsset('CHL-P1', snap.assets['CHL-P1']))
    ? 'CHL-P1'
    : (snap.assets['CHL-01'] && !isBessAsset('CHL-01', snap.assets['CHL-01']))
      ? 'CHL-01'
      : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'chiller' && !isBessAsset(k, snap.assets[k]));

  const inc = snap.assets[incomerId];
  const sol = solarId ? snap.assets[solarId] : null;
  const incAllowed = isAssetAllowed(incomerId);
  const solAllowed = solarId ? isAssetAllowed(solarId) : false;
  const incKw = inc ? inc.kw : 0;
  const solKw = sol ? Math.abs(sol.kw) : 0;
  const netGridKw = Math.max(0, +(incKw - solKw).toFixed(1));
  const estPeakBdtHr = Math.round(netGridKw * BD_TARIFF.peakRateBdt);
  const mdForecastKw = +(netGridKw * 1.04).toFixed(1);
  const co2DayKg = Math.round((bp.kwh24h - (sol?.kwh || 0)) * BD_TARIFF.gridCo2KgPerKwh);
  const activeCrits = snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset)).length;

  const setTxt = (id, v) => { const el = pane.querySelector('#' + id); if (el) el.textContent = v; };
  const setHtml = (id, v) => { const el = pane.querySelector('#' + id); if (el) el.innerHTML = v; };

  setTxt('ovAlarmCount', String(activeCrits));
  const incQ = getEffectiveQuality(incomerId, snap);
  const loadQEl = pane.querySelector('#ovKpiLoadQ');
  if (loadQEl) {
    loadQEl.className = `chip ${incAllowed ? (incQ === 'GOOD' ? 'ok' : 'warn') : ''}`;
    loadQEl.textContent = incAllowed ? incQ : 'ACL';
  }
  pane.querySelector('#ovKpiLoadCard')?.classList.toggle('warn', incAllowed && incKw > bp.contractedMdKw * 0.94);
  setTxt('ovKpiLoadVal', incAllowed ? `${incKw.toFixed(1)} kW` : 'ACL MASKED');
  setTxt('ovKpiLoadMeta', `${t('ov.netGrid', 'Net Grid', 'নেট গ্রিড')}: ${incAllowed ? netGridKw + ' kW' : '—'} · PF ${incAllowed && inc?.pf ? inc.pf.toFixed(2) : '—'}`);
  setHtml('ovKpiLoadMai', incAllowed ? renderMAI(incKw, 0, bp.contractedMdKw * 1.15, bp.contractedMdKw * 0.45, bp.contractedMdKw * 0.88, bp.contractedMdKw) : '');

  pane.querySelector('#ovKpiCompCard')?.classList.toggle('warn', snap.walBacklog > 0);
  setTxt('ovKpiCompVal', `${(snap.completeness ?? state.completeness).toFixed(2)}%`);
  setHtml('ovKpiCompMeta', `${t('ov.walBacklog', 'WAL Backlog', 'WAL ব্যাকলগ')}: <strong class="num">${snap.walBacklog ?? state.walBacklog}</strong> · ${t('ov.reconLbl', 'Recon', 'রিকন')} ±${state.reconciliationPct}%`);
  setHtml('ovKpiCompMai', renderMAI(snap.completeness ?? state.completeness, 95, 100, 99, 100, 101));

  pane.querySelector('#ovKpiBdtCard')?.classList.toggle('crit', mdForecastKw > bp.contractedMdKw * 0.95);
  setTxt('ovKpiBdtVal', incAllowed ? `৳${estPeakBdtHr.toLocaleString()}/hr` : 'ACL MASKED');
  setHtml('ovKpiBdtMeta', `${t('ov.mdForecast', '15m MD Forecast', '১৫মি MD পূর্বাভাস')}: <strong class="num">${incAllowed ? mdForecastKw + ' kW' : '—'}</strong> / ${bp.contractedMdKw} kW`);
  setHtml('ovKpiBdtMai', incAllowed ? renderMAI(mdForecastKw, 0, bp.contractedMdKw * 1.15, bp.contractedMdKw * 0.5, bp.contractedMdKw * 0.9, bp.contractedMdKw) : '');

  setTxt('ovKpiEsgVal', !solarId ? '0.0 kW (No PV)' : solAllowed ? `-${solKw.toFixed(1)} kW` : 'ACL MASKED');
  setHtml('ovKpiEsgMeta', `${t('ov.scope2', 'Scope 2', 'স্কোপ ২')}: <strong class="num">${incAllowed && (!solarId || solAllowed) ? co2DayKg.toLocaleString() + ' kg CO₂e/d' : 'ACL MASKED'}</strong>`);
  setHtml('ovKpiEsgMai', solarId && solAllowed ? renderMAI(solKw, 0, sol?.ratedKw || 180, (sol?.ratedKw || 180) * 0.3, (sol?.ratedKw || 180) * 0.92, (sol?.ratedKw || 180) * 1.05) : '');

  const chlAsset = chillerId ? snap.assets[chillerId] : null;
  setTxt('ovChillerStat', !chillerId ? 'N/A (Sector)' : isAssetAllowed(chillerId) ? (isBessAsset(chillerId, chlAsset) ? formatBessMetric(chlAsset) : chlAsset?.temp !== undefined ? `${chlAsset.temp.toFixed(1)} °C${chlAsset.cop != null ? ` · COP ${chlAsset.cop}` : ''}` : `${(chlAsset?.kw || 0).toFixed(1)} kW`) : 'ACL MASKED');

  Object.entries(snap.assets).forEach(([id, a]) => {
    const allowed = isAssetAllowed(id);
    const q = getEffectiveQuality(id, snap);
    const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
    const row = pane.querySelector(`#ov-row-${CSS.escape(id)}`);
    if (row) row.classList.toggle('selected', state.selectedAsset === id);
    const met = pane.querySelector(`#ov-met-${CSS.escape(id)}`);
    if (met) {
      const mStr = isBessAsset(id, a)
        ? `${a.kw.toFixed(1)} kW · ${formatBessMetric(a)}`
        : a.temp !== undefined ? `${a.kw.toFixed(1)} kW · ${a.temp.toFixed(1)}°C`
        : a.flow !== undefined ? `${a.kw.toFixed(1)} kW · ${a.flow.toFixed(1)} m³/h`
        : `${a.kw.toFixed(1)} kW`;
      met.textContent = allowed ? mStr : 'MASKED';
    }
    const qEl = pane.querySelector(`#ov-q-${CSS.escape(id)}`);
    if (qEl) {
      qEl.className = `chip ${!allowed ? '' : hasCrit ? 'crit' : q === 'GOOD' ? 'ok' : 'warn'}`;
      qEl.textContent = !allowed ? 'ACL MASKED' : hasCrit ? 'CRIT' : q;
    }
  });
}

// ==================== VIEW 2: PERSISTENT 2D IEC 60617 SLD (AUTO/CAD) + REAL 3D DIGITAL TWIN ====================
function getCadCoordsMap(siteId) {
  const authored = state.authoredSldCoords?.[siteId] || state.projectLock?.authoredSldCoords?.[siteId];
  if (authored && typeof authored === 'object' && Object.keys(authored).length > 0) {
    return authored;
  }
  if (Array.isArray(state.cadNodes) && state.cadNodes.length > 0) {
    const map = {};
    for (const n of state.cadNodes) {
      const aid = n.assetRef || String(n.id || '').replace(/^D-/, '').toUpperCase();
      if (aid && Number.isFinite(n.x) && Number.isFinite(n.y)) {
        map[aid] = { x: n.x, y: n.y };
      }
    }
    if (Object.keys(map).length > 0) return map;
  }
  return null;
}

function buildSldSvg(snap) {
  const bp = getSiteBlueprint();
  const isPharma = bp.id === 'ctg-02';
  const isSplit = state.consoleMode === 'split';
  const showCallouts = !!state.cadLayers.callouts;
  const showBus = !!state.cadLayers.bus;
  const useCadLayout = state.sldLayoutMode === 'cad';

  const vbW = isSplit ? 548 : 760;
  const vbH = isSplit ? 412 : 396;
  const padX = 14;
  const busY = isSplit ? 204 : 196;
  const topY = isSplit ? 46 : 44;
  const botY = isSplit ? 250 : 244;
  const boxH = isSplit ? 96 : 86;
  const gap = isSplit ? 8 : 12;
  const legY = vbH - 38;

  const entries = Object.entries(snap.assets);
  const totalAssets = entries.length;
  const hallLabel = bp.hallTitle.replace(/\(\d+ Assets\)/, `(${totalAssets} Assets)`);
  const clipName = (str, maxC) => (str.length <= maxC ? str : str.slice(0, maxC - 1).trimEnd() + '…');

  const renderNodeBox = (id, a, x, y, boxW, isTop, nodeH = boxH) => {
    const allowed = isAssetAllowed(id);
    const maxNameChars = Math.max(10, Math.floor((boxW - 20) / (isSplit ? 6.0 : 6.2)));
    const cx = +(x + boxW / 2).toFixed(1);
    const lineY1 = isTop ? y + nodeH : busY;
    const lineY2 = isTop ? busY - 4 : y - 4;
    const brkY = Math.round((lineY1 + lineY2) / 2);
    const isClosed = a.breaker !== 'OPEN';
    const metricY = y + nodeH - 12;

    return `
      ${showBus ? `
        <line id="sld-wire-${escHtml(id)}" data-flow-dir="${isTop ? 'to-bus' : 'from-bus'}" x1="${cx}" y1="${lineY1}" x2="${cx}" y2="${lineY2}" stroke="var(--flow-cyan)" stroke-width="1.9" marker-end="url(#flowArrow)" />
        <circle id="sld-tap-${escHtml(id)}" cx="${cx}" cy="${busY}" r="3.2" fill="var(--flow-cyan)" />
        <g class="sld-breaker" transform="translate(${cx - 6},${brkY - 6})">
          <rect width="12" height="12" rx="1" fill="var(--bg-panel)" stroke="var(--border-strong)" stroke-width="1"/>
          ${isClosed
            ? '<line x1="6" y1="2" x2="6" y2="10" stroke="var(--status-ok)" stroke-width="1.8"/>'
            : '<line x1="3" y1="9" x2="9" y2="3" stroke="var(--alarm-crit)" stroke-width="1.8"/>'}
        </g>
      ` : ''}
      <g class="sld-node" id="sld-node-${escHtml(id)}" data-sld-asset="${escHtml(id)}">
        <rect class="node-box" id="sld-box-${escHtml(id)}" x="${x}" y="${y}" width="${boxW}" height="${nodeH}" rx="2" fill="var(--equip-fill)" stroke="var(--equip-stroke)" stroke-width="1.3" />
        <rect id="sld-bar-${escHtml(id)}" x="${x}" y="${y}" width="4" height="${nodeH}" fill="var(--border-strong)"/>
        ${iecGlyphSvg(a.kind, x + 9, y + 8, 'var(--text-secondary)')}
        <text x="${x + 33}" y="${y + 20}" font-family="var(--font-mono)" font-size="${isSplit ? 11 : 12}" font-weight="700" fill="var(--text-primary)">${escHtml(id)}</text>
        <text id="sld-q-${escHtml(id)}" x="${x + boxW - 8}" y="${y + 19}" text-anchor="end" font-family="var(--font-mono)" font-size="9" font-weight="700" fill="var(--text-muted)">GOOD</text>
        <text x="${x + 10}" y="${y + (nodeH <= 84 ? 40 : 44)}" font-size="${isSplit ? 9.8 : 10.6}" fill="var(--text-secondary)">${allowed ? escHtml(clipName(a.name, maxNameChars)) : escHtml(t('ov.restricted', 'Restricted Device', 'সীমিত ডিভাইস'))}</text>
        ${showCallouts ? `
          <line x1="${x + 8}" y1="${y + nodeH - 28}" x2="${x + boxW - 8}" y2="${y + nodeH - 28}" stroke="var(--border-hairline)" stroke-width="1"/>
          <text id="sld-kw-${escHtml(id)}" x="${x + 10}" y="${metricY}" font-family="var(--font-mono)" font-size="${isSplit ? 10.5 : 11.5}" font-weight="700" fill="var(--text-primary)">—</text>
          <text id="sld-sec-${escHtml(id)}" x="${x + boxW - 8}" y="${metricY}" text-anchor="end" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-muted)">—</text>
        ` : ''}
      </g>`;
  };

  let nodes = '';
  const cadMap = useCadLayout ? getCadCoordsMap(state.activeSite) : null;
  if (useCadLayout && cadMap) {
    const matchedPts = entries.map(([id]) => cadMap[id]).filter(Boolean);
    const xs = matchedPts.map(p => Number(p.x) || 0);
    const ys = matchedPts.map(p => Number(p.y) || 0);
    const minX = xs.length ? Math.min(...xs) : 0;
    const maxX = xs.length ? Math.max(...xs) : 520;
    const minY = ys.length ? Math.min(...ys) : 0;
    const maxY = ys.length ? Math.max(...ys) : 280;
    const spanX = Math.max(120, maxX - minX);
    const spanY = Math.max(80, maxY - minY);
    const cadBoxH = isSplit ? 84 : 80;
    const availH = Math.max(60, legY - 40 - cadBoxH);

    const placed = entries.map(([id, a], idx) => {
      const pt = cadMap[id];
      let y = pt ? 38 + ((pt.y - minY) / spanY) * availH : (a.sld.y < bp.busbarY ? topY : botY);
      y = Math.round(Math.max(34, Math.min(legY - cadBoxH - 8, y)));
      const isTop = (y + cadBoxH / 2) < busY;
      if (isTop && y + cadBoxH > busY - 18) y = Math.max(34, busY - cadBoxH - 22);
      if (!isTop && y < busY + 18) y = Math.min(legY - cadBoxH - 8, busY + 20);
      return { id, a, pt, idx, y, isTop };
    });
    const maxBandCount = Math.max(1, placed.filter(p => p.isTop).length, placed.filter(p => !p.isTop).length);
    const minGap = isSplit ? 6 : 10;
    const maxFittingW = Math.floor((vbW - padX * 2 - minGap * (maxBandCount - 1)) / maxBandCount);
    const cadBoxW = Math.max(96, Math.min(isSplit ? 124 : 156, maxFittingW));
    const availW = Math.max(40, vbW - padX * 2 - cadBoxW);

    placed.forEach(p => {
      const rawX = p.pt ? padX + ((p.pt.x - minX) / spanX) * availW : padX + ((p.idx % maxBandCount) * (cadBoxW + minGap));
      p.x = Math.round(Math.max(padX, Math.min(vbW - padX - cadBoxW, rawX)));
    });

    const resolveBand = (band) => {
      band.sort((a, b) => a.x - b.x);
      for (let i = 1; i < band.length; i++) {
        const prev = band[i - 1], cur = band[i];
        if (Math.abs(cur.y - prev.y) < cadBoxH && cur.x < prev.x + cadBoxW + minGap) {
          cur.x = prev.x + cadBoxW + minGap;
        }
      }
      const rightLimit = vbW - padX - cadBoxW;
      for (let i = band.length - 1; i >= 0; i--) {
        if (band[i].x > rightLimit) band[i].x = rightLimit;
        if (i < band.length - 1 && Math.abs(band[i + 1].y - band[i].y) < cadBoxH && band[i].x + cadBoxW + minGap > band[i + 1].x) {
          band[i].x = Math.max(padX, band[i + 1].x - cadBoxW - minGap);
        }
      }
    };
    resolveBand(placed.filter(p => p.isTop));
    resolveBand(placed.filter(p => !p.isTop));

    nodes = placed.map(p => renderNodeBox(p.id, p.a, p.x, p.y, cadBoxW, p.isTop, cadBoxH)).join('');
  } else {
    const topRow = entries.filter(([, a]) => a.sld.y < bp.busbarY).sort((x, y) => x[1].sld.x - y[1].sld.x);
    const botRow = entries.filter(([, a]) => a.sld.y >= bp.busbarY).sort((x, y) => x[1].sld.x - y[1].sld.x);
    const layoutRow = (row, y, isTop) => {
      const n = Math.max(1, row.length);
      const usableW = vbW - padX * 2;
      const boxW = Math.floor((usableW - gap * (n - 1)) / n);
      return row.map(([id, a], idx) => {
        const x = padX + idx * (boxW + gap);
        return renderNodeBox(id, a, x, y, boxW, isTop);
      }).join('');
    };
    nodes = layoutRow(topRow, topY, true) + layoutRow(botRow, botY, false);
  }

  const modeBadge = useCadLayout ? ' · CAD COORDS' : '';

  return `
    <svg class="sld-svg" id="sldRootSvg" viewBox="0 0 ${vbW} ${vbH}" preserveAspectRatio="xMidYMid meet">
      <defs>
        <pattern id="sldGridPat" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--sld-grid)" stroke-width="0.7"/>
        </pattern>
        <marker id="flowArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--flow-cyan);"/></marker>
        <marker id="flowArrowOk" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--status-ok);"/></marker>
        <marker id="flowArrowWarn" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--status-warn);"/></marker>
        <marker id="flowArrowCrit" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M 0 1.5 L 9 5 L 0 8.5 z" style="fill:var(--alarm-crit);"/></marker>
      </defs>
      <rect x="0" y="0" width="${vbW}" height="${vbH}" fill="url(#sldGridPat)" />
      <text x="${padX}" y="22" font-family="var(--font-mono)" font-size="11" font-weight="700" fill="var(--text-secondary)">
        ${isSplit ? `IEC 60617 SLD · ${escHtml(isPharma ? 'Chattogram GMP Wing' : bp.id)} (${totalAssets})${modeBadge}` : `IEC 60617 2D SLD · ${escHtml(hallLabel)}${modeBadge}`}
      </text>
      <text id="sld-status-txt" x="${vbW - padX}" y="22" text-anchor="end" font-family="var(--font-mono)" font-size="10" fill="var(--status-ok)">NOMINAL</text>
      ${showBus ? `<line id="sld-busbar" x1="${padX}" y1="${busY}" x2="${vbW - padX}" y2="${busY}" stroke="var(--flow-cyan)" stroke-width="4" />` : ''}
      ${nodes}
      ${showBus ? `
        <g pointer-events="none">
          <rect x="${padX}" y="${busY - 19}" width="168" height="14" rx="2" fill="var(--sld-bg)" stroke="var(--border-hairline)" stroke-width="0.8" fill-opacity="0.96"/>
          <text x="${padX + 5}" y="${busY - 9}" font-family="var(--font-mono)" font-size="9" fill="var(--text-muted)">415V BUSBAR · ${escHtml(state.rev)} · 50Hz</text>
          <rect x="${vbW - padX - 186}" y="${busY - 19}" width="186" height="14" rx="2" fill="var(--sld-bg)" stroke="var(--border-hairline)" stroke-width="0.8" fill-opacity="0.96"/>
          <text id="sld-bus-summary" x="${vbW - padX - 5}" y="${busY - 9}" text-anchor="end" font-family="var(--font-mono)" font-size="9" fill="var(--flow-cyan)">—</text>
        </g>` : ''}
      <rect x="${padX}" y="${legY}" width="${vbW - padX * 2}" height="28" rx="2" fill="var(--bg-panel)" stroke="var(--border-subtle)" stroke-width="1"/>
      <rect x="${padX + 10}" y="${legY + 9}" width="3.5" height="10" fill="var(--border-strong)"/><text x="${padX + 19}" y="${legY + 18}" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-secondary)">Normal</text>
      <rect x="${padX + 70}" y="${legY + 9}" width="3.5" height="10" fill="var(--status-ok)"/><text x="${padX + 79}" y="${legY + 18}" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-secondary)">Solar PV</text>
      <rect x="${padX + 140}" y="${legY + 9}" width="3.5" height="10" fill="var(--flow-cyan)"/><text x="${padX + 149}" y="${legY + 18}" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-secondary)">Selected</text>
      <rect x="${padX + 210}" y="${legY + 9}" width="3.5" height="10" fill="var(--status-warn)"/><text x="${padX + 219}" y="${legY + 18}" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-secondary)">Stale</text>
      <rect x="${padX + 266}" y="${legY + 9}" width="3.5" height="10" fill="var(--alarm-crit)"/><text x="${padX + 275}" y="${legY + 18}" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-secondary)">Alarm</text>
      <text x="${vbW - padX - 10}" y="${legY + 18}" text-anchor="end" font-family="var(--font-mono)" font-size="9.2" fill="var(--text-muted)">IEC 60617 · READ_ONLY</text>
    </svg>`;
}

function patchSldInPlace(wrap2d, snap) {
  const bp = getSiteBlueprint();
  const isPharma = bp.id === 'ctg-02';
  const showFlow = !!state.cadLayers.flow;

  const incId = snap.assets['MTR-P1'] ? 'MTR-P1' : (snap.assets['MTR-01'] ? 'MTR-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'incomer') || Object.keys(snap.assets)[0]);
  const solId = snap.assets['PV-P1'] ? 'PV-P1' : (snap.assets['PV-01'] ? 'PV-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'solar'));
  const incAllowed = isAssetAllowed(incId);
  const solAllowed = solId ? isAssetAllowed(solId) : false;
  const incKw = incAllowed ? (snap.assets[incId]?.kw || 0) : 0;
  const solKw = solAllowed ? Math.abs(snap.assets[solId]?.kw || 0) : 0;
  const netKw = Math.max(0, incKw - solKw);

  const stTxt = wrap2d.querySelector('#sld-status-txt');
  if (stTxt) {
    stTxt.textContent = snap.connectionDegraded ? 'DEGRADED · STALE' : isPharma ? '33kV/415V GMP · NOMINAL' : '11kV/415V BUS · NOMINAL';
    stTxt.setAttribute('fill', snap.connectionDegraded ? 'var(--status-warn)' : 'var(--status-ok)');
  }
  const busBar = wrap2d.querySelector('#sld-busbar');
  if (busBar) busBar.setAttribute('stroke', snap.connectionDegraded ? 'var(--status-warn)' : 'var(--flow-cyan)');
  const busSum = wrap2d.querySelector('#sld-bus-summary');
  if (busSum) busSum.textContent = incAllowed ? `INC ${incKw.toFixed(0)}kW · PV -${solKw.toFixed(0)}kW · NET ${netKw.toFixed(0)}kW` : 'BUS ACL MASKED';

  Object.entries(snap.assets).forEach(([id, a]) => {
    const allowed = isAssetAllowed(id);
    const q = getEffectiveQuality(id, snap);
    const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
    const isSel = state.selectedAsset === id;

    const barColor = !allowed ? 'var(--equip-deenergized)'
      : hasCrit ? 'var(--alarm-crit)'
      : q !== 'GOOD' ? 'var(--status-warn)'
      : isSel ? 'var(--flow-cyan)'
      : a.kind === 'solar' ? 'var(--status-ok)'
      : 'var(--border-strong)';

    const boxStroke = !allowed ? 'var(--equip-deenergized)'
      : hasCrit ? 'var(--alarm-crit)'
      : q !== 'GOOD' ? 'var(--status-warn)'
      : isSel ? 'var(--flow-cyan)'
      : 'var(--equip-stroke)';

    const wireCol = !allowed ? 'var(--equip-deenergized)'
      : hasCrit ? 'var(--alarm-crit)'
      : q !== 'GOOD' ? 'var(--status-warn)'
      : a.kind === 'solar' ? 'var(--status-ok)'
      : 'var(--flow-cyan)';

    const box = wrap2d.querySelector(`#sld-box-${CSS.escape(id)}`);
    if (box) {
      box.setAttribute('stroke', boxStroke);
      box.setAttribute('stroke-width', isSel || hasCrit ? '2.1' : '1.25');
      box.setAttribute('fill', hasCrit ? 'var(--alarm-crit-bg)' : 'var(--equip-fill)');
    }
    const bar = wrap2d.querySelector(`#sld-bar-${CSS.escape(id)}`);
    if (bar) bar.setAttribute('fill', barColor);

    const wire = wrap2d.querySelector(`#sld-wire-${CSS.escape(id)}`);
    if (wire) {
      const mId = !allowed ? 'flowArrow' : hasCrit ? 'flowArrowCrit' : q !== 'GOOD' ? 'flowArrowWarn' : a.kind === 'solar' ? 'flowArrowOk' : 'flowArrow';
      wire.setAttribute('stroke', wireCol);
      wire.setAttribute('stroke-width', isSel ? '2.5' : '1.8');
      wire.setAttribute('marker-end', `url(#${mId})`);
      wire.classList.toggle('flow-dash', showFlow && allowed && q === 'GOOD');
    }
    const tap = wrap2d.querySelector(`#sld-tap-${CSS.escape(id)}`);
    if (tap) tap.setAttribute('fill', wireCol);

    const qEl = wrap2d.querySelector(`#sld-q-${CSS.escape(id)}`);
    if (qEl) {
      qEl.textContent = !allowed ? 'ACL' : hasCrit ? 'CRIT' : q;
      qEl.setAttribute('fill', !allowed ? 'var(--text-muted)' : hasCrit ? 'var(--alarm-crit)' : q === 'GOOD' ? 'var(--status-ok)' : 'var(--status-warn)');
    }

    const kwEl = wrap2d.querySelector(`#sld-kw-${CSS.escape(id)}`);
    if (kwEl) {
      kwEl.textContent = !allowed ? '🔒 MASKED' : `${a.kw.toFixed(1)} kW`;
      kwEl.setAttribute('fill', !allowed ? 'var(--text-muted)' : hasCrit ? 'var(--alarm-crit)' : q !== 'GOOD' ? 'var(--status-warn)' : 'var(--text-primary)');
    }
    const secEl = wrap2d.querySelector(`#sld-sec-${CSS.escape(id)}`);
    if (secEl) {
      const secTxt = !allowed ? 'ACL'
        : isBessAsset(id, a) ? formatBessMetric(a)
        : a.temp !== undefined ? `${a.temp.toFixed(1)}°C`
        : a.flow !== undefined ? `${a.flow.toFixed(0)} m³/h`
        : a.pf !== undefined ? `PF ${a.pf.toFixed(2)}`
        : a.irrad !== undefined ? `${a.irrad} W/m²`
        : a.loadPct !== undefined ? `${a.loadPct}%`
        : `${Math.round(Math.abs(a.kw) / (a.ratedKw || 200) * 100)}%`;
      secEl.textContent = secTxt;
    }
  });
}

export function renderConsole(pane, ctx) {
  if (!state.sldLayoutMode) state.sldLayoutMode = 'auto';
  if (!state.twinFloor) state.twinFloor = 'all';
  if (!state.twinGizmoMode) state.twinGizmoMode = 'off';

  const activeProj = Array.isArray(state.builderProjects)
    ? state.builderProjects.find(p => p.id === state.activeProjectId)
    : null;
  const is2dOnlyDeployment = Boolean(activeProj && (activeProj.deploymentMode === '2d-only' || activeProj.blueprint?.deploymentMode === '2d-only'));
  if (is2dOnlyDeployment) {
    if (state.consoleMode !== '2d') {
      state._consoleModeBefore2dOnly = state.consoleMode || 'split';
      state.consoleMode = '2d';
      state._forced2dOnly = true;
    }
  } else if (state._forced2dOnly) {
    state.consoleMode = state._consoleModeBefore2dOnly || 'split';
    state._forced2dOnly = false;
  }

  if (pane.dataset.mounted !== '1') {
    pane.dataset.mounted = '1';
    pane.innerHTML = `
      <div class="view-header">
        <div>
          <div class="view-title">
            <span id="conTitle">Operator Console · 2D ISA-101 + 3D Digital Twin</span>
            <span class="chip cyan" id="con2dOnlyChip" style="display:${is2dOnlyDeployment ? 'inline-flex' : 'none'};">2D-ONLY DEPLOYMENT</span>
            <span class="chip vision eng-only" id="conBackendChip">Three.js 0.180.0 PBR</span>
            <span class="chip warn" id="conStaleBanner" style="display:none;">DEGRADED · STALE</span>
          </div>
          <div class="view-sub" id="conSub">Synchronized 2D IEC 60617 Single-Line Diagram &amp; 3D PBR Digital Twin (Offline, 0 CDN)</div>
        </div>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <div class="seg-group" id="conModeSeg">
            <button class="seg-btn" data-cmode="2d">2D SLD</button>
            <button class="seg-btn" data-cmode="3d">3D Twin</button>
            <button class="seg-btn" data-cmode="split">Split 2D + 3D</button>
          </div>
          <div class="seg-group" id="conSldLayoutSeg" title="2D SLD Coordinate Source">
            <button class="seg-btn active" data-sld-layout="auto" id="conLayoutAuto">Layout: Auto</button>
            <button class="seg-btn" data-sld-layout="cad" id="conLayoutCad">CAD</button>
          </div>
          <button class="btn sm" id="conLayerCallouts">Callouts: ON</button>
          <button class="btn sm" id="conLayerFlow">Flow: ON</button>
          <button class="btn sm primary" id="conPopoutBtn" title="Open 3D Twin on Second Monitor">↗ Popout</button>
        </div>
      </div>

      <div class="twin-stage mode-${state.consoleMode}" id="twinStage">
        <div class="twin-2d-wrap" id="twin2dWrap"></div>
        <div class="twin-3d-wrap">
          <div class="twin-3d-hud">
            <div class="seg-group" id="twinOverlaySeg">
              <button class="seg-btn active" data-overlay="isa101">ISA-101</button>
              <button class="seg-btn" data-overlay="thermal">Thermal</button>
              <button class="seg-btn" data-overlay="power">Power</button>
              <button class="seg-btn" data-overlay="xray">X-Ray</button>
            </div>
            <div class="seg-group" id="twinPresetSeg">
              <button class="seg-btn active" data-preset="iso">Iso</button>
              <button class="seg-btn" data-preset="top">Top</button>
              <button class="seg-btn" data-preset="chiller">Chiller</button>
              <button class="seg-btn" data-preset="switchgear">Bus/TX</button>
              <button class="seg-btn" data-preset="solar">Solar</button>
            </div>
            <div class="seg-group" id="twinToolsSeg" style="align-items:center;">
              <select id="twinFloorSel" class="tb-select" title="Multi-Floor Filter" aria-label="Floor Filter"
                style="height:21px;line-height:19px;font-size:9.3px;padding:0 16px 0 5px;max-width:74px;min-width:56px;border:none;border-right:1px solid var(--border-hairline);background-color:var(--bg-input);border-radius:0;">
                <option value="all">All</option>
                <option value="ground">Ground</option>
                <option value="mezz">Mezz</option>
                <option value="roof">Roof</option>
              </select>
              <select id="twinGizmoSel" class="tb-select" title="3D Transform Gizmo" aria-label="Gizmo Mode"
                style="height:21px;line-height:19px;font-size:9.3px;padding:0 16px 0 5px;max-width:94px;min-width:72px;border:none;border-right:1px solid var(--border-hairline);background-color:var(--bg-input);border-radius:0;">
                <option value="off">Gizmo: Off</option>
                <option value="translate">Gizmo: Move</option>
                <option value="rotate">Gizmo: Rot</option>
                <option value="scale">Gizmo: Scale</option>
              </select>
              <button class="seg-btn" id="twinGlbBtn" title="Import local .glb / .gltf 3D equipment">+ .glb</button>
              <button class="seg-btn" id="twinSampleGlbBtn" title="Load built-in Sample GLB Asset">Sample</button>
              <input type="file" id="twinGlbInput" accept=".glb,.gltf" style="display:none;" />
            </div>
            <div class="seg-group" id="twinWalkSeg">
              <button class="seg-btn" id="twinEnterPlantBtn" title="Enter Inside 3D Plant (First-Person Walk with Obstacle Collision)">Enter Plant</button>
              <button class="seg-btn" id="twinWalkBtn" title="Toggle First-Person Walk Mode (WASD / Arrows / Q / E / Esc)">Walk</button>
            </div>
          </div>
          <div class="twin-3d-host" id="twin3dHost"></div>
          <div class="twin-3d-foot">
            <span class="chip" id="twin3dStat">Drag: Orbit · Wheel: Zoom · Click: Select</span>
            <span class="chip ok" id="twin3dOfflineChip">Offline 3D · 0 CDN</span>
          </div>
        </div>
      </div>

      <div class="panel" style="margin-top:8px;">
        <div class="panel-head">
          <span class="pane-title" id="conTableTitle">Live Conflated SSE Telemetry Table</span>
          <span class="chip cyan num" id="conTableSeq">seq #1000</span>
        </div>
        <div class="table-wrap">
          <table class="data-table compact con-table">
            <thead>
              <tr>
                <th id="conThAsset">Asset</th>
                <th id="conThModel">Equipment &amp; Bus</th>
                <th class="eng-only">point_uid</th>
                <th class="num-col" id="conThPower">Power (kW)</th>
                <th id="conThSec">Secondary</th>
                <th id="conThQual">Quality</th>
                <th class="num-col eng-only" id="conThSeq">Tag Seq</th>
              </tr>
            </thead>
            <tbody id="conTableBody"></tbody>
          </table>
        </div>
      </div>
    `;

    const getT3d = () => ctx?.twin3D || twin3D;

    pane.querySelectorAll('[data-cmode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const curProj = Array.isArray(state.builderProjects)
          ? state.builderProjects.find(p => p.id === state.activeProjectId)
          : null;
        const cur2dOnly = Boolean(curProj && (curProj.deploymentMode === '2d-only' || curProj.blueprint?.deploymentMode === '2d-only'));
        if (cur2dOnly && btn.dataset.cmode !== '2d') {
          state.consoleMode = '2d';
          const chip2d = pane.querySelector('#con2dOnlyChip');
          if (chip2d) chip2d.style.display = 'inline-flex';
          showToast('2D-ONLY DEPLOYMENT active — 3D Twin disabled for this project; safe 2D SLD fallback active.');
          return;
        }
        state.consoleMode = btn.dataset.cmode;
        savePref('consoleMode', state.consoleMode);
        patchConsole(pane, ctx);
        setTimeout(() => getT3d()?.resize?.(), 40);
      });
    });

    pane.querySelectorAll('[data-sld-layout]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.sldLayoutMode = btn.dataset.sldLayout;
        patchConsole(pane, ctx);
        showToast(state.sldLayoutMode === 'cad'
          ? t('con.cadOnToast', '2D SLD switched to CAD Authored Layout.', '2D SLD CAD অথর্ড লেআউটে পরিবর্তন করা হয়েছে।')
          : t('con.autoOnToast', '2D SLD switched to Auto IEC Layout.', '2D SLD অটো IEC লেআউটে পরিবর্তন করা হয়েছে।'));
      });
    });

    pane.querySelector('#conLayerCallouts').addEventListener('click', () => {
      state.cadLayers.callouts = !state.cadLayers.callouts;
      savePref('calloutPlates', state.cadLayers.callouts);
      patchConsole(pane, ctx);
      showToast(`Callouts ${state.cadLayers.callouts ? 'ENABLED' : 'HIDDEN'} across 2D SLD & 3D Twin.`);
    });

    pane.querySelector('#conLayerFlow').addEventListener('click', () => {
      state.cadLayers.flow = !state.cadLayers.flow;
      patchConsole(pane, ctx);
    });

    pane.querySelector('#conPopoutBtn').addEventListener('click', () => triggerPopout(ctx, '3d'));

    pane.querySelectorAll('[data-overlay]').forEach(btn => {
      btn.addEventListener('click', () => {
        getT3d()?.setOverlay?.(btn.dataset.overlay);
        pane.querySelectorAll('[data-overlay]').forEach(b => b.classList.toggle('active', b.dataset.overlay === state.twinOverlay));
      });
    });

    pane.querySelectorAll('[data-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        getT3d()?.setPreset?.(btn.dataset.preset);
        pane.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === state.twinPreset));
      });
    });

    pane.querySelector('#twinFloorSel')?.addEventListener('change', (e) => {
      const floor = e.target.value;
      state.twinFloor = floor;
      const t3d = getT3d();
      t3d?.setFloor?.(floor);
      logAudit('TWIN_FLOOR_FILTER', floor.toUpperCase(), `3D Twin multi-floor view set to ${floor}`);
      showToast(t('con.floorToast', `3D Twin Floor Filter → ${floor.toUpperCase()}`, `3D টুইন ফ্লোর ফিল্টার → ${floor.toUpperCase()}`));
    });

    pane.querySelector('#twinGizmoSel')?.addEventListener('change', (e) => {
      const mode = e.target.value;
      state.twinGizmoMode = mode;
      const t3d = getT3d();
      t3d?.setGizmoMode?.(mode);
      logAudit('TWIN_GIZMO_MODE', mode.toUpperCase(), `3D TransformControls gizmo mode → ${mode}`);
      showToast(t('con.gizmoToast', `3D Transform Gizmo → ${mode.toUpperCase()}`, `3D ট্রান্সফর্ম গিজমো → ${mode.toUpperCase()}`));
    });

    const glbInput = pane.querySelector('#twinGlbInput');
    pane.querySelector('#twinGlbBtn')?.addEventListener('click', () => glbInput?.click());
    glbInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        const t3d = getT3d();
        if (t3d?.importGlbBuffer) {
          const res = await t3d.importGlbBuffer(buf, file.name);
          if (res && res.ok === false) {
            showToast(t('con.glbInvalid', `GLB import failed: ${res.error || 'invalid file'}`, `GLB ইম্পোর্ট ব্যর্থ: ${res.error || 'অবৈধ ফাইল'}`));
          } else {
            logAudit('TWIN_GLB_IMPORT', file.name, `Loaded custom 3D model (${buf.byteLength} bytes)`);
            patchConsole(pane, ctx);
            showToast(t('con.glbLoaded', `Loaded 3D model: ${file.name}`, `3D মডেল লোড হয়েছে: ${file.name}`));
          }
        } else {
          showToast(t('con.glbReady', `Parsed ${file.name} (${buf.byteLength} B) — 3D GLTF loader standby.`, `${file.name} (${buf.byteLength} B) পঠিত হয়েছে — 3D GLTF লোডার স্ট্যান্ডবাই।`));
        }
      } catch (err) {
        showToast(`GLB import error: ${err?.message || 'invalid file'}`);
      } finally {
        e.target.value = '';
      }
    });

    pane.querySelector('#twinSampleGlbBtn')?.addEventListener('click', async () => {
      const t3d = getT3d();
      if (t3d?.importSampleGlb) {
        const res = await t3d.importSampleGlb();
        if (res && res.ok === false) {
          showToast(t('con.glbInvalid', `Sample GLB failed: ${res.error || 'error'}`, `নমুনা GLB ব্যর্থ: ${res.error || 'ত্রুটি'}`));
        } else {
          logAudit('TWIN_SAMPLE_GLB', res?.filename || 'sample-industrial-asset.glb', 'Loaded built-in sample GLB mesh into 3D Twin');
          patchConsole(pane, ctx);
          showToast(t('con.sampleGlbOk', 'Sample Industrial GLB loaded into 3D Digital Twin.', 'নমুনা ইন্ডাস্ট্রিয়াল GLB 3D টুইনে লোড হয়েছে।'));
        }
      } else {
        showToast(t('con.sampleGlbWait', 'Sample GLB hook queued (awaiting GLTFLoader module).', 'নমুনা GLB হুক প্রস্তুত (GLTFLoader মডিউল অপেক্ষমাণ)।'));
      }
    });

    const host3d = pane.querySelector('#twin3dHost');
    const syncWalkBtn = () => {
      const walking = Boolean(getT3d()?.isWalking?.());
      const walkBtn = pane.querySelector('#twinWalkBtn');
      if (walkBtn) {
        walkBtn.textContent = walking
          ? t('con.exitWalk', 'Exit Walk', 'ওয়াক বন্ধ')
          : t('con.walk', 'Walk', 'ওয়াক');
        walkBtn.classList.toggle('active', walking);
      }
    };

    pane.querySelector('#twinEnterPlantBtn')?.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      const res = getT3d()?.enterPlant?.();
      if (!res || res.ok === false) {
        showToast(t('con.walkFallback', '3D Plant Walkthrough requires WebGL 3D mode (unavailable in 2.5D fallback).', '3D প্ল্যান্ট ওয়াকথ্রু এর জন্য WebGL 3D মোড প্রয়োজন (2.5D ফলব্যাকে উপলব্ধ নয়)।'));
        return;
      }
      syncWalkBtn();
    });

    pane.querySelector('#twinWalkBtn')?.addEventListener('click', (e) => {
      e.currentTarget?.blur?.();
      const res = getT3d()?.toggleWalk?.();
      if (!res || res.ok === false) {
        showToast(t('con.walkFallback', '3D Plant Walkthrough requires WebGL 3D mode (unavailable in 2.5D fallback).', '3D প্ল্যান্ট ওয়াকথ্রু এর জন্য WebGL 3D মোড প্রয়োজন (2.5D ফলব্যাকে উপলব্ধ নয়)।'));
        return;
      }
      syncWalkBtn();
    });

    host3d?.addEventListener('twin3d-walk-change', syncWalkBtn);

    getT3d()?.mount?.(host3d, (assetId) => {
      state.selectedAsset = assetId;
      patchConsole(pane, ctx);
      ctx.renderInspector();
    });
  }

  patchConsole(pane, ctx);
}

export function patchConsole(pane, ctx) {
  if (!pane || pane.dataset.mounted !== '1') return;
  const activeProj = Array.isArray(state.builderProjects)
    ? state.builderProjects.find(p => p.id === state.activeProjectId)
    : null;
  const is2dOnlyDeployment = Boolean(activeProj && (activeProj.deploymentMode === '2d-only' || activeProj.blueprint?.deploymentMode === '2d-only'));
  if (is2dOnlyDeployment) {
    if (state.consoleMode !== '2d') {
      state._consoleModeBefore2dOnly = state.consoleMode || 'split';
      state.consoleMode = '2d';
      state._forced2dOnly = true;
    }
  } else if (state._forced2dOnly) {
    state.consoleMode = state._consoleModeBefore2dOnly || 'split';
    state._forced2dOnly = false;
  }
  const chip2d = pane.querySelector('#con2dOnlyChip');
  if (chip2d) chip2d.style.display = is2dOnlyDeployment ? 'inline-flex' : 'none';
  pane.querySelectorAll('#conModeSeg [data-cmode]').forEach(b => {
    b.classList.toggle('active', b.dataset.cmode === state.consoleMode);
    if (b.dataset.cmode === 'split' || b.dataset.cmode === '3d') {
      b.disabled = is2dOnlyDeployment;
      b.title = is2dOnlyDeployment ? '2D-Only Deployment Profile' : '';
    }
  });

  const snap = getEffectiveSnapshot();
  const stage = pane.querySelector('#twinStage');
  stage.className = `twin-stage mode-${state.consoleMode}`;

  const setTxt = (sel, val) => { const el = pane.querySelector(sel); if (el) el.textContent = val; };
  setTxt('#conTitle', tr(state.lang, 'con.title'));
  setTxt('#conSub', tr(state.lang, 'sub.console'));
  setTxt('#conTableTitle', tr(state.lang, 'con.tableTitle'));
  setTxt('#twin3dStat', tr(state.lang, 'con.hint3d'));
  setTxt('#twin3dOfflineChip', tr(state.lang, 'con.offline3d'));
  setTxt('#conPopoutBtn', t('con.popout', '↗ Popout', '↗ পপআউট'));
  setTxt('#conLayoutAuto', t('con.layoutAuto', 'Layout: Auto', 'লেআউট: অটো'));
  setTxt('#conLayoutCad', t('con.layoutCad', 'CAD', 'CAD'));
  setTxt('#conThAsset', tr(state.lang, 'tbl.asset'));
  setTxt('#conThModel', `${tr(state.lang, 'tbl.model')} & ${tr(state.lang, 'tbl.bus')}`);
  setTxt('#conThPower', tr(state.lang, 'tbl.load'));
  setTxt('#conThSec', t('con.secondary', 'Secondary', 'সেকেন্ডারি'));
  setTxt('#conThQual', tr(state.lang, 'tbl.quality'));
  setTxt('#conThSeq', tr(state.lang, 'insp.tagSeq'));
  setTxt('#twinSampleGlbBtn', t('con.sampleGlb', 'Sample', 'নমুনা'));
  setTxt('#twinEnterPlantBtn', t('con.enterPlant', 'Enter Plant', 'প্ল্যান্টে প্রবেশ'));
  const walkBtnEl = pane.querySelector('#twinWalkBtn');
  if (walkBtnEl) {
    const walking = Boolean((ctx?.twin3D || twin3D)?.isWalking?.());
    walkBtnEl.textContent = walking
      ? t('con.exitWalk', 'Exit Walk', 'ওয়াক বন্ধ')
      : t('con.walk', 'Walk', 'ওয়াক');
    walkBtnEl.classList.toggle('active', walking);
  }

  const floorSel = pane.querySelector('#twinFloorSel');
  if (floorSel) {
    const rawFloor = String(state.twinFloor || 'all').toLowerCase();
    const normFloor = rawFloor === 'mezzanine' ? 'mezz' : rawFloor === 'rooftop' ? 'roof' : rawFloor;
    floorSel.value = ['all', 'ground', 'mezz', 'roof'].includes(normFloor) ? normFloor : 'all';
    const fLabels = state.lang === 'bn'
      ? { all: 'সব ফ্লোর', ground: 'গ্রাউন্ড', mezz: 'মেজানিন', roof: 'ছাদ' }
      : { all: 'All', ground: 'Ground', mezz: 'Mezz', roof: 'Roof' };
    for (const opt of floorSel.options) if (fLabels[opt.value]) opt.textContent = fLabels[opt.value];
  }
  const gizmoSel = pane.querySelector('#twinGizmoSel');
  if (gizmoSel) {
    gizmoSel.value = state.twinGizmoMode || 'off';
    const gLabels = state.lang === 'bn'
      ? { off: 'গিজমো: বন্ধ', translate: 'গিজমো: সরান', rotate: 'গিজমো: ঘোরান', scale: 'গিজমো: স্কেল' }
      : { off: 'Gizmo: Off', translate: 'Gizmo: Move', rotate: 'Gizmo: Rot', scale: 'Gizmo: Scale' };
    for (const opt of gizmoSel.options) if (gLabels[opt.value]) opt.textContent = gLabels[opt.value];
  }

  pane.querySelectorAll('[data-cmode]').forEach(b => {
    b.classList.toggle('active', b.dataset.cmode === state.consoleMode);
    if (b.dataset.cmode === '2d') b.textContent = tr(state.lang, 'con.mode2d');
    else if (b.dataset.cmode === '3d') b.textContent = tr(state.lang, 'con.mode3d');
    else if (b.dataset.cmode === 'split') b.textContent = tr(state.lang, 'con.modeSplit');
  });
  pane.querySelectorAll('[data-sld-layout]').forEach(b => {
    b.classList.toggle('active', b.dataset.sldLayout === (state.sldLayoutMode || 'auto'));
  });
  pane.querySelectorAll('[data-overlay]').forEach(b => {
    b.textContent = tr(state.lang, `con.ov.${b.dataset.overlay}`);
    b.classList.toggle('active', b.dataset.overlay === state.twinOverlay);
  });
  pane.querySelectorAll('[data-preset]').forEach(b => {
    b.textContent = tr(state.lang, `con.pr.${b.dataset.preset}`);
    b.classList.toggle('active', b.dataset.preset === state.twinPreset);
  });

  const calBtn = pane.querySelector('#conLayerCallouts');
  calBtn.textContent = `${tr(state.lang, 'con.callouts')}: ${state.cadLayers.callouts ? 'ON' : 'OFF'}`;
  calBtn.classList.toggle('primary', state.cadLayers.callouts);
  const flBtn = pane.querySelector('#conLayerFlow');
  flBtn.textContent = `${tr(state.lang, 'con.flow')}: ${state.cadLayers.flow ? 'ON' : 'OFF'}`;
  setTxt('#conBackendChip', state.twinBackend);

  const staleBanner = pane.querySelector('#conStaleBanner');
  staleBanner.style.display = (snap.connectionDegraded || snap.collectorBrownout) ? 'inline-flex' : 'none';

  // IN-PLACE 2D SLD PATCHING (NEVER wipe wrap2d.innerHTML on 1 Hz ticks -> zero .flow-dash jitter!)
  const wrap2d = pane.querySelector('#twin2dWrap');
  const assetKey = Object.keys(snap.assets).join(',');
  const cadCoordsSig = state.sldLayoutMode === 'cad' ? JSON.stringify(state.authoredSldCoords?.[state.activeSite] || state.projectLock?.authoredSldCoords?.[state.activeSite] || state.cadNodes?.map(n => [n.id, n.x, n.y]) || '') : '';
  const sldKey = `${state.activeSite}:${state.consoleMode}:${state.sldLayoutMode || 'auto'}:${state.role}:${state.lang}:${state.rev}:${state.cadLayers.callouts}:${state.cadLayers.bus}:${assetKey}:${cadCoordsSig}`;
  if (wrap2d.dataset.sldKey !== sldKey) {
    wrap2d.dataset.sldKey = sldKey;
    wrap2d.innerHTML = buildSldSvg(snap);
    wrap2d.querySelectorAll('[data-sld-asset]').forEach(g => {
      g.addEventListener('click', () => {
        const id = g.dataset.sldAsset;
        state.selectedAsset = id;
        (ctx?.twin3D || twin3D)?.flyToAsset?.(id);
        patchConsole(pane, ctx);
        ctx.renderInspector();
      });
    });
  }
  patchSldInPlace(wrap2d, snap);

  // Update persistent 3D Twin
  const t3d = ctx?.twin3D || twin3D;
  if (state.consoleMode === '2d' || state.activeView !== 'console') {
    t3d?.pause?.();
  } else {
    t3d?.resume?.();
    t3d?.update?.(snap);
  }

  // IN-PLACE TELEMETRY TABLE PATCHING (Zero tbody innerHTML nuke on 1 Hz ticks!)
  setTxt('#conTableSeq', `seq #${snap.seq} · ${state.dvrMode === 'replay' ? 'REPLAY' : 'LIVE'}`);
  const tbody = pane.querySelector('#conTableBody');
  const tblKey = `${state.activeSite}:${state.role}:${state.lang}:${assetKey}`;
  if (tbody.dataset.tblKey !== tblKey) {
    tbody.dataset.tblKey = tblKey;
    tbody.innerHTML = Object.entries(snap.assets).map(([id, a]) => {
      const allowed = isAssetAllowed(id);
      return `<tr id="con-row-${escHtml(id)}" class="${!allowed ? 'masked-row' : ''}" data-row-asset="${escHtml(id)}">
        <td class="num asset-id-cell"><strong>${escHtml(id)}</strong></td>
        <td>${allowed ? escHtml(a.name) : escHtml(t('ov.restricted', 'Restricted Device', 'সীমিত ডিভাইস'))}<span class="con-bus-sub num">${allowed ? ' · ' + escHtml(a.bus) : ' · ACL Masked'}</span></td>
        <td class="num eng-only" style="color:var(--flow-cyan);font-size:10px;white-space:nowrap;" title="${allowed ? escHtml(a.uid) : 'MASKED'}">${allowed ? escHtml(fmtShortUid(a.uid)) : '••••••••'}</td>
        <td class="num num-col" style="white-space:nowrap;">
          <div class="kw-cell">
            <span class="micro-bar-track"><span class="micro-bar-fill" id="con-bar-${escHtml(id)}"></span></span>
            <strong id="con-kw-${escHtml(id)}">—</strong>
          </div>
        </td>
        <td class="num" id="con-sec-${escHtml(id)}" style="white-space:nowrap;">—</td>
        <td style="white-space:nowrap;"><span class="chip" id="con-q-${escHtml(id)}">—</span></td>
        <td class="num num-col eng-only" id="con-seq-${escHtml(id)}" style="white-space:nowrap;">—</td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('[data-row-asset]').forEach(row => {
      row.addEventListener('click', () => {
        const id = row.dataset.rowAsset;
        state.selectedAsset = id;
        t3d?.flyToAsset?.(id);
        patchConsole(pane, ctx);
        ctx.renderInspector();
      });
    });
  }

  // Patch dynamic cell contents in-place
  Object.entries(snap.assets).forEach(([id, a]) => {
    const allowed = isAssetAllowed(id);
    const q = getEffectiveQuality(id, snap);
    const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
    const row = tbody.querySelector(`#con-row-${CSS.escape(id)}`);
    if (row) row.classList.toggle('selected', state.selectedAsset === id);

    const kwEl = tbody.querySelector(`#con-kw-${CSS.escape(id)}`);
    if (kwEl) kwEl.textContent = allowed ? a.kw.toFixed(1) : 'MASKED';

    const barEl = tbody.querySelector(`#con-bar-${CSS.escape(id)}`);
    if (barEl) {
      const pct = allowed ? Math.min(100, Math.round((Math.abs(a.kw) / (a.ratedKw || 250)) * 100)) : 0;
      barEl.style.width = `${pct}%`;
      barEl.style.background = hasCrit ? 'var(--alarm-crit)' : a.kind === 'solar' ? 'var(--status-ok)' : pct >= 85 ? 'var(--status-warn)' : 'var(--flow-cyan)';
    }

    const secEl = tbody.querySelector(`#con-sec-${CSS.escape(id)}`);
    if (secEl) {
      const sec = !allowed ? '—'
        : isBessAsset(id, a) ? formatBessMetric(a)
        : a.temp !== undefined ? (a.cop !== undefined && a.cop !== null ? `${a.temp.toFixed(1)} °C / COP ${a.cop}` : `${a.temp.toFixed(1)} °C`)
        : a.flow !== undefined ? `${a.flow.toFixed(1)} m³/h`
        : a.pf !== undefined ? `PF ${a.pf.toFixed(2)} · ${a.volt}V`
        : a.irrad !== undefined ? `${a.irrad} W/m²`
        : a.amps !== undefined ? `${Number(a.amps).toFixed(3)} A${a.amps < 0 ? ' (Ph-A signed)' : ''}`
        : a.primaryVal !== undefined ? `${a.primaryVal} ${a.primaryUnit || ''}`.trim()
        : `${a.loadPct ?? 0}% Load`;
      secEl.textContent = sec;
    }

    const qEl = tbody.querySelector(`#con-q-${CSS.escape(id)}`);
    if (qEl) {
      qEl.className = `chip ${!allowed ? '' : hasCrit ? 'crit' : q === 'GOOD' ? 'ok' : 'warn'}`;
      qEl.textContent = !allowed ? 'ACL' : hasCrit ? `CRIT · ${q}` : q;
    }

    const seqEl = tbody.querySelector(`#con-seq-${CSS.escape(id)}`);
    if (seqEl) seqEl.textContent = allowed ? `#${a.tagSeq}` : '—';
  });
}

// ==================== VIEW 3: ISA-18.2 ALARMS, RULE CRUD, SEMANTIC RCA DAG & PERSISTENT SOPs ====================
function formatCountdown(untilMs) {
  if (!untilMs) return '';
  const rem = Math.max(0, Math.ceil((untilMs - Date.now()) / 1000));
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function normalizeAlarmRule(r) {
  const priority = r.priority || (String(r.id).includes('CHL') || String(r.id).includes('INC') ? 'P1' : 'P2');
  const dwellSec = r.dwellSec ?? (() => {
    const m = String(r.expr || '').match(/dwell\s+(\d+)\s*s/i);
    return m ? Number(m[1]) : 10;
  })();
  const deadband = r.deadband ?? 0.5;
  const condition = r.condition || String(r.expr || '').replace(/\s*\(dwell[^)]*\)/i, '').trim() || 'Power > 450 kW';
  return { ...r, priority, dwellSec, deadband, condition };
}

function priorityChipClass(p) {
  if (p === 'P1') return 'crit';
  if (p === 'P2') return 'warn';
  if (p === 'P3') return 'cyan';
  return '';
}

function buildAlarmRowsHtml(snap) {
  const visibleAlarms = snap.alarms.filter(a => isAssetAllowed(a.asset));
  const filtered = visibleAlarms.filter(a => state.alarmFilter === 'ALL' || a.status === state.alarmFilter);
  const isReplay = state.dvrMode === 'replay';

  if (!filtered.length) {
    return `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:16px;">${escHtml(t('alm.noRows', `No alarms in filter "${state.alarmFilter}". Trigger FAT Chiller Overtemp or Replay Chiller Cascade to test live ISA-18.2 + Causal RCA.`, `"${state.alarmFilter}" ফিল্টারে কোনো অ্যালার্ম নেই। লাইভ ISA-18.2 ও RCA দেখতে FAT চিলার ওভারটেম্প বা রিপ্লে চালু করুন।`))}</td></tr>`;
  }

  return filtered.map(a => {
    const effQ = getEffectiveQuality(a.asset, snap);
    const isUnack = a.status === 'ACTIVE' && a.ackState !== 'ACK';
    const statusBadge = a.status === 'ACTIVE'
      ? (isUnack ? '<span class="chip crit unack-flash">ACTIVE-UNACK</span>' : '<span class="chip ack-steady">ACTIVE-ACK</span>')
      : a.status === 'ACK'
      ? '<span class="chip ack-steady">ACTIVE-ACK</span>'
      : a.status === 'SHELVED'
      ? `<span class="chip warn">SHELVED <span id="alm-cd-${escHtml(a.id)}">${a.shelvedUntilMs ? formatCountdown(a.shelvedUntilMs) : ''}</span></span>`
      : '<span class="chip ok">RETIRED</span>';

    const noteLine = a.ackComment ? `<div style="font-size:9.5px;color:var(--text-muted);">Ack: ${escHtml(a.ackComment)}</div>`
      : a.shelveComment ? `<div style="font-size:9.5px;color:var(--status-warn);">Shelve: ${escHtml(a.shelveComment)}</div>` : '';

    const roDis = state.role === 'viewer' || isReplay;
    const roTip = isReplay ? 'title="Replay Mode — Read Only"' : state.role === 'viewer' ? 'title="Viewer Role — Read Only"' : '';

    let actHtml = '—';
    if (a.status === 'ACTIVE') {
      actHtml = `<button class="btn sm ok" data-open-alm="ack" data-alm-id="${escHtml(a.id)}" ${roDis ? `disabled ${roTip}` : ''}>${escHtml(tr(state.lang, 'act.ack'))}</button> <button class="btn sm warn" data-open-alm="shelve" data-alm-id="${escHtml(a.id)}" ${roDis ? `disabled ${roTip}` : ''}>${escHtml(tr(state.lang, 'act.shelve'))}</button>`;
    } else if (a.status === 'SHELVED') {
      actHtml = `<button class="btn sm primary" data-unshelve="${escHtml(a.id)}" ${roDis ? `disabled ${roTip}` : ''}>${escHtml(tr(state.lang, 'act.unshelve'))}</button>`;
    }

    return `<tr data-alm-row="${escHtml(a.id)}">
      <td class="num" style="white-space:nowrap;">${escHtml(a.id)}</td>
      <td class="num asset-id-cell"><strong>${escHtml(a.asset)}</strong></td>
      <td>${escHtml(a.rule)}${noteLine}</td>
      <td class="num" style="white-space:nowrap;"><span id="alm-val-${escHtml(a.id)}">${escHtml(a.val)}</span> <span id="alm-q-${escHtml(a.id)}" class="chip ${effQ === 'GOOD' ? 'ok' : 'warn'}">${escHtml(effQ)}</span></td>
      <td style="white-space:nowrap;">${statusBadge}</td>
      <td style="white-space:nowrap;">${actHtml}</td>
    </tr>`;
  }).join('');
}

export function renderAlarms(pane, ctx) {
  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const siteSops = state.sops.filter(s => !s.site || s.site === state.activeSite);
  const allAssetIds = Object.keys(snap.assets);
  const roRule = state.role === 'viewer';
  const ed = state.alarmRuleEditor || null;

  const rcaW = 204;
  const rcaH = 52;
  const nodeMap = Object.fromEntries(bp.rcaDag.map(n => [n.id, n]));
  const edgesSvg = bp.rcaEdges.map(([fromId, toId]) => {
    const a = nodeMap[fromId], b = nodeMap[toId];
    if (!a || !b) return '';
    return `<line x1="${a.x + rcaW}" y1="${a.y + rcaH / 2}" x2="${b.x - 2}" y2="${b.y + rcaH / 2}" stroke="var(--flow-cyan)" stroke-width="1.6" stroke-dasharray="5 3" marker-end="url(#rcaArrow)" />`;
  }).join('');

  const nodesSvg = bp.rcaDag.map(n => {
    const allowed = isAssetAllowed(n.asset);
    return `
      <g class="sld-node rca-node" role="button" tabindex="0" aria-label="Fly 3D camera to ${escHtml(n.asset)}: ${escHtml(n.label)}" data-rca-node="${escHtml(n.id)}" data-rca-asset="${escHtml(n.asset)}">
        <rect id="rca-box-${escHtml(n.id)}" x="${n.x}" y="${n.y}" width="${rcaW}" height="${rcaH}" rx="3" fill="var(--bg-elevated)" stroke="var(--border-strong)" stroke-width="1.3" />
        <text x="${n.x + 10}" y="${n.y + 20}" font-size="11" font-weight="700" fill="var(--text-primary)">${escHtml(n.label)}</text>
        <text id="rca-sub-${escHtml(n.id)}" x="${n.x + 10}" y="${n.y + 38}" font-family="var(--font-mono)" font-size="9.5" fill="var(--flow-cyan)">${escHtml(n.asset)} · ${allowed ? escHtml(n.sub) : 'ACL MASKED'}</text>
      </g>`;
  }).join('');

  const ruleFormHtml = ed ? `
    <form id="almRuleForm" style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:8px;margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong style="font-size:11px;color:var(--flow-cyan);">${escHtml(ed.mode === 'edit' ? t('alm.editRule', `Edit Rule · ${ed.id}`, `নিয়ম সম্পাদনা · ${ed.id}`) : t('alm.newRuleTitle', 'New ISA-18.2 Alarm Rule', 'নতুন ISA-18.2 অ্যালার্ম নিয়ম'))}</strong>
        <button type="button" class="btn sm" id="almRuleCancel">${escHtml(tr(state.lang, 'almMod.cancel'))}</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px;margin-bottom:5px;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('alm.ruleId', 'Rule ID', 'রুল আইডি'))}</label>
          <input class="input num" id="ruleFormId" value="${escHtml(ed.id)}" ${ed.mode === 'edit' ? 'readonly' : ''} style="padding:3px 6px;font-size:11px;" />
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('alm.rulePrio', 'ISA-18.2 Priority', 'ISA-18.2 অগ্রাধিকার'))}</label>
          <select class="tb-select" id="ruleFormPrio" style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;">
            ${['P1', 'P2', 'P3', 'P4'].map(p => {
              const pLbl = p === 'P1' ? t('alm.p1', 'Emergency', 'জরুরি') : p === 'P2' ? t('alm.p2', 'High', 'উচ্চ') : p === 'P3' ? t('alm.p3', 'Medium', 'মাঝারি') : t('alm.p4', 'Advisory', 'পরামর্শ');
              return `<option value="${p}" ${ed.priority === p ? 'selected' : ''}>${p} · ${escHtml(pLbl)}</option>`;
            }).join('')}
          </select>
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(tr(state.lang, 'tbl.asset'))}</label>
          <select class="tb-select" id="ruleFormAsset" style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;">
            ${(ed.asset && !allAssetIds.includes(ed.asset) ? [ed.asset, ...allAssetIds] : allAssetIds).map(aid => `<option value="${escHtml(aid)}" ${ed.asset === aid ? 'selected' : ''}>${escHtml(aid)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div style="margin-bottom:5px;">
        <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('alm.ruleCond', 'Threshold / Condition Expression', 'থ্রেশহোল্ড / শর্ত'))}</label>
        <input class="input num" id="ruleFormCond" value="${escHtml(ed.condition)}" placeholder="e.g. Supply Temp > 12.0 °C" style="padding:3px 6px;font-size:11px;" />
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:5px;align-items:end;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('alm.ruleDeadband', 'Deadband / Hyst.', 'ডেডব্যান্ড / হিস্টেরেসিস'))}</label>
          <input class="input num" id="ruleFormDeadband" type="number" step="0.1" min="0" value="${escHtml(ed.deadband)}" style="padding:3px 6px;font-size:11px;" />
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('alm.ruleDwell', 'Dwell (s)', 'ডুয়েল (সেকেন্ড)'))}</label>
          <input class="input num" id="ruleFormDwell" type="number" step="1" min="0" max="600" value="${escHtml(ed.dwellSec)}" style="padding:3px 6px;font-size:11px;" />
        </div>
        <button type="submit" class="btn sm ok">${escHtml(tr(state.lang, 'act.save'))}</button>
      </div>
    </form>` : '';

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>${escHtml(tr(state.lang, 'alm.title'))}</span>
          <span class="chip ok" id="almHeadCount">0 ACTIVE</span>
          <span class="chip" id="almHiddenChip" style="display:none;">0 ACL HIDDEN</span>
        </div>
        <div class="view-sub">${escHtml(tr(state.lang, 'sub.alarms'))}<span class="eng-only"> · <code>tag_seq</code> dwell guard · <code>stale_ui_mismatch == 0</code></span></div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="btn sm warn" id="almLoadCascade">${escHtml(tr(state.lang, 'alm.replayBtn'))}</button>
        <button class="btn sm primary" id="almAskRca">${escHtml(tr(state.lang, 'alm.askRcaBtn'))}</button>
        <button class="btn sm" id="almPopoutBtn" title="Open Alarms Monitor on Second Screen">${escHtml(t('alm.popout', '↗ Popout Alarms', '↗ অ্যালার্ম পপআউট'))}</button>
      </div>
    </div>

    <div class="grid-4">
      <div class="kpi-card" id="almKpiStandingCard"><div class="kpi-label"><span>${escHtml(tr(state.lang, 'alm.kpiStanding'))}</span><span class="chip">EEMUA 191</span></div><div class="kpi-value num" id="almKpiStanding">0</div><div class="kpi-meta">${escHtml(t('alm.standingTarget', 'Target: < 10 standing', 'লক্ষ্য: ১০টির কম সক্রিয়'))}</div></div>
      <div class="kpi-card"><div class="kpi-label"><span>${escHtml(tr(state.lang, 'alm.kpiRate'))}</span><span class="chip ok">PASS</span></div><div class="kpi-value num" id="almKpiRate">0.4/hr</div><div class="kpi-meta">${escHtml(t('alm.rateBench', 'ISA-18.2 Benchmark ≤ 6/hr', 'ISA-18.2 মানদণ্ড ≤ ৬/ঘণ্টা'))}</div></div>
      <div class="kpi-card"><div class="kpi-label"><span>${escHtml(tr(state.lang, 'alm.kpiShelved'))}</span><span class="chip warn">${escHtml(t('alm.auditLogged', 'Audit Logged', 'অডিট লগড'))}</span></div><div class="kpi-value num" id="almKpiShelved">0</div><div class="kpi-meta">${escHtml(t('alm.autoExpire', 'Timed auto-expire', 'সময় শেষে স্বয়ংক্রিয় রিসেট'))}</div></div>
      <div class="kpi-card"><div class="kpi-label"><span>${escHtml(tr(state.lang, 'alm.kpiDwell'))}</span><span class="chip ${state.tagSeqGapActive ? 'warn' : 'ok'}">${state.tagSeqGapActive ? 'UNCERTAIN' : 'CONTINUOUS'}</span></div><div class="kpi-value num">${state.tagSeqGapActive ? 'GAP +4' : '0 Gaps'}</div><div class="kpi-meta">${escHtml(t('alm.monoCheck', 'Per-tag monotonic check', 'প্রতি-ট্যাগ ক্রম যাচাই'))}</div></div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">${escHtml(tr(state.lang, 'alm.rcaTitle'))}</span>
        <span class="chip vision">${escHtml(t('alm.rcaBadge', '3D Fly-To Linked · Keyboard Accessible', '3D ক্যামেরা যুক্ত · কীবোর্ড সাপোর্ট'))}</span>
      </div>
      <div class="panel-body" style="padding:6px;">
        <svg viewBox="0 0 936 204" preserveAspectRatio="xMidYMid meet" style="width:100%;height:192px;background:var(--sld-bg);border:1px solid var(--border-hairline);display:block;">
          <defs>
            <marker id="rcaArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--flow-cyan)" />
            </marker>
          </defs>
          ${edgesSvg}
          ${nodesSvg}
        </svg>
      </div>
    </div>

    <div class="grid-2-1">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'alm.tableTitle'))}</span>
          <div class="seg-group">
            ${[
              ['ALL', t('alm.fAll', 'ALL', 'সব')],
              ['ACTIVE', t('alm.fActive', 'ACTIVE', 'সক্রিয়')],
              ['ACK', t('alm.fAck', 'ACK', 'অ্যাকনলেজড')],
              ['SHELVED', t('alm.fShelved', 'SHELVED', 'শেলভড')],
              ['RETIRED', t('alm.fRetired', 'RETIRED', 'রিটায়ার্ড')],
            ].map(([f, lbl]) => `<button class="seg-btn ${state.alarmFilter === f ? 'active' : ''}" data-afilt="${f}">${escHtml(lbl)}</button>`).join('')}
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>ID</th>
                <th>${escHtml(tr(state.lang, 'tbl.asset'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.rule'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.value'))} / ${escHtml(tr(state.lang, 'tbl.quality'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.status'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.action'))}</th>
              </tr>
            </thead>
            <tbody id="almTableBody"></tbody>
          </table>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px;">
        <div class="panel" style="margin:0;">
          <div class="panel-head"><span class="pane-title">${escHtml(tr(state.lang, 'alm.sopTitle'))}</span><span class="chip cyan">${escHtml(bp.id)}</span></div>
          <div class="panel-body" style="padding:6px;" id="almSopContainer">
            ${siteSops.map(sop => `
              <div style="margin-bottom:8px;border:1px solid var(--border-hairline);background:var(--bg-input);">
                <div style="padding:6px 8px;background:var(--bg-elevated);font-weight:700;font-size:11.5px;border-bottom:1px solid var(--border-hairline);">
                  ${escHtml(state.lang === 'bn' ? sop.titleBn : sop.title)}
                </div>
                ${sop.steps.map(st => {
                  const ckKey = `${sop.id}:${st.id}`;
                  const checked = !!state.sopChecked[ckKey];
                  const txt = state.lang === 'bn' && st.textBn ? st.textBn : st.text;
                  return `
                  <label class="sop-step ${checked ? 'done' : ''}" style="cursor:${roRule ? 'not-allowed' : 'pointer'};">
                    <input type="checkbox" ${checked ? 'checked' : ''} ${roRule ? 'disabled title="Viewer Role — Read Only"' : ''} data-sop="${escHtml(sop.id)}" data-step="${escHtml(st.id)}" />
                    <span>${escHtml(txt)}</span>
                  </label>`;
                }).join('')}
              </div>
            `).join('')}
          </div>
        </div>

        <div class="panel" style="margin:0;">
          <div class="panel-head">
            <span class="pane-title">${escHtml(tr(state.lang, 'alm.rulesTitle'))} (${state.alarmRules.length})</span>
            <button class="btn sm primary" id="almNewRuleBtn" ${roRule ? 'disabled title="Viewer Role — Read Only"' : ''}>${escHtml(t('alm.newRuleBtn', '+ New Rule', '+ নতুন নিয়ম'))}</button>
          </div>
          <div class="panel-body" style="padding:6px;">
            ${ruleFormHtml}
            ${state.alarmRules.map(raw => {
              const r = normalizeAlarmRule(raw);
              return `
              <div class="kv-item" style="align-items:flex-start;gap:6px;">
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                    <span class="chip ${priorityChipClass(r.priority)}" style="height:18px;font-size:9px;padding:0 5px;">${escHtml(r.priority)}</span>
                    <strong class="num">${escHtml(r.id)}</strong>
                    <span class="num" style="color:var(--flow-cyan);font-size:10.5px;">(${escHtml(r.asset)})</span>
                  </div>
                  <div style="font-size:10.5px;color:var(--text-secondary);margin-top:2px;">${escHtml(r.condition)}</div>
                  <div class="num" style="font-size:9.5px;color:var(--text-muted);margin-top:1px;">DB: ±${escHtml(r.deadband)} · Dwell: ${escHtml(r.dwellSec)}s</div>
                </div>
                <div style="display:flex;gap:3px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
                  <button class="btn sm ${r.enabled ? 'ok' : ''}" data-toggle-rule="${escHtml(r.id)}" ${roRule ? 'disabled' : ''}>${r.enabled ? 'ON' : 'OFF'}</button>
                  <button class="btn sm" data-edit-rule="${escHtml(r.id)}" ${roRule ? 'disabled' : ''}>${escHtml(t('act.edit', 'Edit', 'সম্পাদনা'))}</button>
                  <button class="btn sm crit" data-del-rule="${escHtml(r.id)}" ${roRule ? 'disabled' : ''}>${escHtml(tr(state.lang, 'act.delete'))}</button>
                </div>
              </div>`;
            }).join('') || `<div style="padding:10px;text-align:center;color:var(--text-muted);font-size:11px;">${escHtml(t('alm.noRules', 'No alarm rules configured. Click "+ New Rule" to author one.', 'কোনো অ্যালার্ম নিয়ম নেই। "+ নতুন নিয়ম" ক্লিক করে তৈরি করুন।'))}</div>`}
          </div>
        </div>
      </div>
    </div>
  `;

  pane.querySelector('#almLoadCascade')?.addEventListener('click', () => ctx.triggerCascadeReplay());
  pane.querySelector('#almAskRca')?.addEventListener('click', () => ctx.askCopilot('chiller keno gorom?'));
  pane.querySelector('#almPopoutBtn')?.addEventListener('click', () => triggerPopout(ctx, 'alarms'));

  const activateRca = (g) => {
    state.selectedRcaNode = g.dataset.rcaNode;
    const assetId = g.dataset.rcaAsset;
    ctx.flyTo3DAsset(assetId);
    showToast(`Causal RCA → Flying 3D Digital Twin camera to ${assetId}!`);
  };
  pane.querySelectorAll('[data-rca-node]').forEach(g => {
    g.addEventListener('click', () => activateRca(g));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateRca(g); }
    });
  });

  pane.querySelectorAll('[data-afilt]').forEach(b => {
    b.addEventListener('click', () => {
      state.alarmFilter = b.dataset.afilt;
      pane.querySelectorAll('[data-afilt]').forEach(x => x.classList.toggle('active', x.dataset.afilt === state.alarmFilter));
      patchAlarmsTick(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-sop]').forEach(cb => {
    cb.addEventListener('change', () => {
      if (roRule) { cb.checked = !cb.checked; return; }
      const ckKey = `${cb.dataset.sop}:${cb.dataset.step}`;
      state.sopChecked[ckKey] = cb.checked;
      cb.closest('.sop-step')?.classList.toggle('done', cb.checked);
      persistCollection('sop_checked', state.sopChecked);
      logAudit('SOP_STEP', cb.dataset.sop, `${cb.dataset.step} -> ${cb.checked ? 'DONE' : 'OPEN'}`);
    });
  });

  pane.querySelector('#almNewRuleBtn')?.addEventListener('click', () => {
    if (roRule) return;
    const existingIds = new Set(state.alarmRules.map(r => String(r.id).toUpperCase()));
    let nextNum = state.alarmRules.length + 1;
    while (existingIds.has(`R-USR-${String(nextNum).padStart(2, '0')}`)) nextNum += 1;
    state.alarmRuleEditor = {
      mode: 'new',
      id: `R-USR-${String(nextNum).padStart(2, '0')}`,
      priority: 'P2',
      asset: allAssetIds[0] || 'MTR-01',
      condition: 'Power Load > 420.0 kW',
      deadband: 2.0,
      dwellSec: 10,
    };
    renderAlarms(pane, ctx);
    setTimeout(() => pane.querySelector('#ruleFormCond')?.focus(), 20);
  });

  pane.querySelector('#almRuleCancel')?.addEventListener('click', () => {
    state.alarmRuleEditor = null;
    renderAlarms(pane, ctx);
  });

  pane.querySelector('#almRuleForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (roRule) return;
    const id = (pane.querySelector('#ruleFormId')?.value || '').trim().toUpperCase();
    const priority = pane.querySelector('#ruleFormPrio')?.value || 'P2';
    const asset = pane.querySelector('#ruleFormAsset')?.value || allAssetIds[0] || 'MTR-01';
    const condition = (pane.querySelector('#ruleFormCond')?.value || '').trim();
    const deadband = Math.max(0, Number(pane.querySelector('#ruleFormDeadband')?.value || 0));
    const dwellSec = Math.max(0, Math.round(Number(pane.querySelector('#ruleFormDwell')?.value || 10)));
    if (!id || !condition) {
      showToast(t('alm.ruleValErr', 'Rule ID and Threshold / Condition are required.', 'রুল আইডি ও শর্ত অবশ্যই পূরণ করতে হবে।'));
      return;
    }
    const expr = `${condition} (DB ±${deadband}, dwell ${dwellSec}s)`;
    const existingIdx = state.alarmRules.findIndex(x => x.id === id);
    const ruleObj = { id, priority, asset, condition, deadband, dwellSec, expr, enabled: true };
    if (ed?.mode === 'edit' && existingIdx >= 0) {
      ruleObj.enabled = state.alarmRules[existingIdx].enabled;
      state.alarmRules[existingIdx] = ruleObj;
      logAudit('ALARM_RULE_UPDATE', id, `[${priority}] ${asset}: ${expr}`);
    } else if (existingIdx >= 0) {
      showToast(t('alm.ruleDupErr', `Rule ID "${id}" already exists.`, `রুল আইডি "${id}" ইতিমধ্যে বিদ্যমান।`));
      return;
    } else {
      state.alarmRules.unshift(ruleObj);
      logAudit('ALARM_RULE_CREATE', id, `[${priority}] ${asset}: ${expr}`);
    }
    state.alarmRuleEditor = null;
    persistCollection('alarm_rules', state.alarmRules);
    showToast(`${tr(state.lang, 'toast.saved')} (${id} · ${priority})`);
    renderAlarms(pane, ctx);
  });

  pane.querySelectorAll('[data-edit-rule]').forEach(b => {
    b.addEventListener('click', () => {
      if (roRule) return;
      const raw = state.alarmRules.find(x => x.id === b.dataset.editRule);
      if (!raw) return;
      const r = normalizeAlarmRule(raw);
      state.alarmRuleEditor = { mode: 'edit', id: r.id, priority: r.priority, asset: r.asset, condition: r.condition, deadband: r.deadband, dwellSec: r.dwellSec };
      renderAlarms(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-del-rule]').forEach(b => {
    b.addEventListener('click', () => {
      if (roRule) return;
      const rid = b.dataset.delRule;
      const target = state.alarmRules.find(x => x.id === rid);
      if (!target) return;
      state.alarmRules = state.alarmRules.filter(x => x.id !== rid);
      if (state.alarmRuleEditor?.id === rid) state.alarmRuleEditor = null;
      persistCollection('alarm_rules', state.alarmRules);
      logAudit('ALARM_RULE_DELETE', rid, `Deleted alarm rule for ${target.asset}`);
      showToast(t('alm.ruleDeleted', `Deleted alarm rule ${rid}.`, `অ্যালার্ম নিয়ম ${rid} মুছে ফেলা হয়েছে।`));
      renderAlarms(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-toggle-rule]').forEach(b => {
    b.addEventListener('click', () => {
      if (roRule) return;
      const r = state.alarmRules.find(x => x.id === b.dataset.toggleRule);
      if (!r) return;
      r.enabled = !r.enabled;
      if (!r.enabled) {
        state.alarms.forEach(a => { if (a.asset === r.asset && a.status === 'ACTIVE') a.status = 'RETIRED'; });
        persistCollection('alarms', state.alarms);
        showToast(`Rule ${r.id} disabled — open alarms for ${r.asset} auto-retired cleanly.`);
      }
      persistCollection('alarm_rules', state.alarmRules);
      logAudit('ALARM_RULE_TOGGLE', r.id, `enabled=${r.enabled}`);
      notify('all');
    });
  });

  pane.querySelector('#almTableBody')?.addEventListener('click', (e) => {
    const openBtn = e.target.closest('[data-open-alm]');
    if (openBtn && !openBtn.disabled) {
      ctx.openAlarmModal(openBtn.dataset.almId, openBtn.dataset.openAlm);
      return;
    }
    const unsBtn = e.target.closest('[data-unshelve]');
    if (unsBtn && !unsBtn.disabled) {
      unshelveAlarm(unsBtn.dataset.unshelve);
      showToast(`Alarm ${unsBtn.dataset.unshelve} unshelved back to ACTIVE-UNACK.`);
    }
  });

  patchAlarmsTick(pane, ctx);
}

export function patchAlarmsTick(pane, ctx) {
  if (!pane) return;
  const tbody = pane.querySelector('#almTableBody');
  if (!tbody) return;
  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const visibleAlarms = snap.alarms.filter(a => isAssetAllowed(a.asset));
  const hiddenCount = snap.alarms.length - visibleAlarms.length;
  const activeCount = visibleAlarms.filter(a => a.status === 'ACTIVE').length;
  const shelvedCount = visibleAlarms.filter(a => a.status === 'SHELVED').length;

  const headChip = pane.querySelector('#almHeadCount');
  if (headChip) { headChip.className = `chip ${activeCount ? 'crit' : 'ok'}`; headChip.textContent = `${activeCount} ACTIVE`; }
  const hidChip = pane.querySelector('#almHiddenChip');
  if (hidChip) { hidChip.style.display = hiddenCount ? 'inline-flex' : 'none'; hidChip.textContent = `${hiddenCount} ACL HIDDEN`; }
  const kpiSt = pane.querySelector('#almKpiStanding');
  if (kpiSt) kpiSt.textContent = String(activeCount);
  pane.querySelector('#almKpiStandingCard')?.classList.toggle('crit', activeCount > 0);
  const kpiRt = pane.querySelector('#almKpiRate');
  if (kpiRt) kpiRt.textContent = `${Math.max(0.4, activeCount * 1.5).toFixed(1)}/hr`;
  const kpiSh = pane.querySelector('#almKpiShelved');
  if (kpiSh) kpiSh.textContent = String(shelvedCount);

  bp.rcaDag.forEach(n => {
    const allowed = isAssetAllowed(n.asset);
    const hasCrit = allowed && snap.alarms.some(al => al.asset === n.asset && al.status === 'ACTIVE');
    const isSel = state.selectedRcaNode === n.id;
    const box = pane.querySelector(`#rca-box-${CSS.escape(n.id)}`);
    if (box) {
      box.setAttribute('fill', hasCrit ? 'var(--alarm-crit-bg)' : 'var(--bg-elevated)');
      box.setAttribute('stroke', hasCrit ? 'var(--alarm-crit)' : isSel ? 'var(--flow-cyan)' : 'var(--border-strong)');
      box.setAttribute('stroke-width', isSel || hasCrit ? '2' : '1.2');
    }
    const sub = pane.querySelector(`#rca-sub-${CSS.escape(n.id)}`);
    if (sub) sub.setAttribute('fill', hasCrit ? 'var(--alarm-crit)' : 'var(--flow-cyan)');
  });

  const filtered = visibleAlarms.filter(a => state.alarmFilter === 'ALL' || a.status === state.alarmFilter);
  const sig = `${state.alarmFilter}|${state.role}|${state.dvrMode}|${state.lang}|` + filtered.map(a => `${a.id}:${a.status}:${a.ackState || ''}:${a.ackComment || ''}:${a.shelveComment || ''}`).join(',');
  if (tbody.dataset.almSig !== sig) {
    tbody.dataset.almSig = sig;
    tbody.innerHTML = buildAlarmRowsHtml(snap);
  } else {
    filtered.forEach(a => {
      const effQ = getEffectiveQuality(a.asset, snap);
      const vEl = tbody.querySelector(`#alm-val-${CSS.escape(a.id)}`);
      if (vEl) vEl.textContent = a.val;
      const qEl = tbody.querySelector(`#alm-q-${CSS.escape(a.id)}`);
      if (qEl) { qEl.className = `chip ${effQ === 'GOOD' ? 'ok' : 'warn'}`; qEl.textContent = effQ; }
      const cdEl = tbody.querySelector(`#alm-cd-${CSS.escape(a.id)}`);
      if (cdEl && a.shelvedUntilMs) cdEl.textContent = formatCountdown(a.shelvedUntilMs);
    });
  }
}

// ==================== VIEW 4: MULTI-Y HISTORIAN + BRUSH ZOOM + ANNOTATIONS + XY SCATTER + PNG/CSV ====================
const SERIES_COLORS = ['#22C3E6', '#E5A00D', '#10B981', '#8B9CF4', '#F472B6', '#FB923C', '#38BDF8'];
const RIGHT_SERIES_META = {
  temp: { key: 'temp', labelEn: 'Chiller °C', labelBn: 'চিলার °C', unit: '°C', min: 0, max: 20, color: '#F43F5E' },
  flow: { key: 'flow', labelEn: 'Pump m³/h', labelBn: 'পাম্প m³/h', unit: 'm³/h', min: 0, max: 60, color: '#A78BFA' },
  pf:   { key: 'pf',   labelEn: 'Grid PF',    labelBn: 'গ্রিড PF',    unit: 'PF',   min: 0.80, max: 1.00, color: '#34D399' },
};

const HIST_X_LEFT = 54;
const HIST_X_RIGHT = 724;
const HIST_PLOT_W = HIST_X_RIGHT - HIST_X_LEFT;
const HIST_Y_TOP = 24;
const HIST_Y_BOT = 172;
const HIST_PLOT_H = HIST_Y_BOT - HIST_Y_TOP;

function getResampledSeries(assetId, rangeKey, resKey) {
  const raw = getEffectiveSeries(assetId, 30);
  const base = raw.length ? raw : [100, 102, 101, 103];
  const targetPts = resKey === 'rollup_1h' ? 12 : resKey === 'rollup_15m' ? 18 : 28;
  const rangeAmp = rangeKey === '7d' ? 0.16 : rangeKey === '24h' ? 0.12 : rangeKey === '6h' ? 0.08 : rangeKey === '1h' ? 0.04 : 0.015;
  const seed = assetId.split('').reduce((a, c) => a + c.charCodeAt(0), 0);

  const out = [];
  for (let i = 0; i < targetPts; i++) {
    const srcIdx = Math.min(base.length - 1, Math.floor((i / Math.max(1, targetPts - 1)) * (base.length - 1)));
    const rawVal = base[srcIdx];
    const wave = Math.sin(i * 0.65 + seed) * rawVal * rangeAmp;
    out.push(Math.max(0, +(rawVal + wave).toFixed(1)));
  }
  return out;
}

function getRightAxisSeries(metricKey, snap, rangeKey, resKey) {
  const isPharma = state.activeSite === 'ctg-02';
  const chlId = snap.assets['CHL-P1'] ? 'CHL-P1' : (snap.assets['CHL-01'] ? 'CHL-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'chiller'));
  const pmpId = snap.assets['WFI-01'] ? 'WFI-01' : (snap.assets['MTR-04'] ? 'MTR-04' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'pump'));
  const incId = snap.assets['MTR-P1'] ? 'MTR-P1' : (snap.assets['MTR-01'] ? 'MTR-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'incomer'));

  const targetPts = resKey === 'rollup_1h' ? 12 : resKey === 'rollup_15m' ? 18 : 28;
  const amp = rangeKey === '7d' ? 1.5 : rangeKey === '24h' ? 1.2 : rangeKey === '6h' ? 0.9 : 0.6;
  const meta = RIGHT_SERIES_META[metricKey];

  let assetId = chlId;
  let baseVal = 7.4;
  if (metricKey === 'temp') {
    assetId = chlId;
    baseVal = snap.assets[chlId]?.temp ?? (isPharma ? 5.2 : 7.4);
  } else if (metricKey === 'flow') {
    assetId = pmpId;
    baseVal = snap.assets[pmpId]?.flow ?? (isPharma ? 28.5 : 44.0);
  } else if (metricKey === 'pf') {
    assetId = incId;
    baseVal = snap.assets[incId]?.pf ?? (isPharma ? 0.968 : 0.942);
  }
  if (!assetId || !isAssetAllowed(assetId)) return null;

  const pts = [];
  for (let i = 0; i < targetPts; i++) {
    const phase = i / Math.max(1, targetPts - 1);
    let v = baseVal;
    if (metricKey === 'temp') {
      const surge = snap.chillerOvertemp && i > targetPts * 0.55 ? 3.2 : 0;
      v = baseVal + Math.sin(i * 0.52) * 0.85 * amp + (phase - 0.5) * 0.5 + surge * 0.25;
      v = Math.max(meta.min + 1, Math.min(meta.max - 0.4, v));
      pts.push(+v.toFixed(1));
    } else if (metricKey === 'flow') {
      const dip = snap.rs485Fault && i > targetPts * 0.5 ? -14 : 0;
      v = baseVal + Math.cos(i * 0.48) * 2.4 * amp + dip * 0.4;
      v = Math.max(meta.min + 2, Math.min(meta.max - 1, v));
      pts.push(+v.toFixed(1));
    } else {
      v = baseVal + Math.sin(i * 0.41 + 1.2) * 0.014 * amp;
      v = Math.max(meta.min + 0.01, Math.min(meta.max - 0.002, v));
      pts.push(+v.toFixed(3));
    }
  }
  return { ...meta, id: `${assetId} (${meta.unit})`, assetId, pts };
}

function getXAxisLabels(rangeKey, zoom = null) {
  if (state.dvrMode === 'replay') return ['-60f', '-40f', '-20f', 'DVR'];
  const totalMin = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 }[rangeKey] || 60;
  const z0 = zoom ? zoom.startFrac : 0;
  const z1 = zoom ? zoom.endFrac : 1;
  const fmtOff = (frac) => {
    const rem = Math.round((1 - frac) * totalMin);
    if (rem <= 0) return 'NOW';
    if (rem >= 1440) return `-${(rem / 1440).toFixed(1).replace(/\.0$/, '')}d`;
    if (rem >= 60) return `-${(rem / 60).toFixed(1).replace(/\.0$/, '')}h`;
    return `-${rem}m`;
  };
  return [
    fmtOff(z0),
    fmtOff(z0 + (z1 - z0) * 0.333),
    fmtOff(z0 + (z1 - z0) * 0.666),
    fmtOff(z1),
  ];
}

function sliceByZoom(arr, zoom) {
  if (!zoom || arr.length < 4) return arr;
  const i0 = Math.max(0, Math.min(arr.length - 3, Math.floor(zoom.startFrac * (arr.length - 1))));
  const i1 = Math.max(i0 + 2, Math.min(arr.length - 1, Math.ceil(zoom.endFrac * (arr.length - 1))));
  return arr.slice(i0, i1 + 1);
}

function exportHistorianSvgPng(svgEl, siteId) {
  if (!svgEl) return;
  try {
    const cs = getComputedStyle(document.documentElement);
    const resolveVars = (str) => str.replace(/var\((--[a-zA-Z0-9-]+)\)/g, (_, name) => (cs.getPropertyValue(name).trim() || '#22C3E6').replace(/"/g, "'"));
    const clone = svgEl.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', '800');
    clone.setAttribute('height', '210');
    clone.querySelector('#histCrossLine')?.setAttribute('style', 'display:none;');
    const dots = clone.querySelector('#histCrossDots');
    if (dots) dots.innerHTML = '';
    const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bgRect.setAttribute('x', '0');
    bgRect.setAttribute('y', '0');
    bgRect.setAttribute('width', '800');
    bgRect.setAttribute('height', '210');
    bgRect.setAttribute('fill', cs.getPropertyValue('--sld-bg').trim() || '#0b0e12');
    clone.insertBefore(bgRect, clone.firstChild);

    const rawXml = new XMLSerializer().serializeToString(clone);
    const resolvedXml = resolveVars(rawXml);
    const svgBlob = new Blob([resolvedXml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1600;
      canvas.height = 420;
      const ctx2d = canvas.getContext('2d');
      ctx2d.scale(2, 2);
      ctx2d.drawImage(img, 0, 0, 800, 210);
      URL.revokeObjectURL(url);
      canvas.toBlob((pngBlob) => {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        if (pngBlob) {
          downloadFile(`ngx-historian-${siteId}-${ts}.png`, pngBlob, 'image/png');
          logAudit('HISTORIAN_EXPORT_PNG', siteId, `Exported multi-Y historian chart PNG (${pngBlob.size} B)`);
          showToast(t('hist.pngOk', `Exported Historian Chart PNG (${pngBlob.size} B).`, `হিস্টোরিয়ান চার্ট PNG এক্সপোর্ট হয়েছে (${pngBlob.size} B)।`));
        }
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      downloadFile(`ngx-historian-${siteId}-${ts}.svg`, resolvedXml, 'image/svg+xml;charset=utf-8');
      showToast('Exported vector SVG fallback.');
    };
    img.src = url;
  } catch (err) {
    showToast(`PNG export error: ${err?.message || 'failed'}`);
  }
}

function exportHistorianCsv(cache, siteId) {
  if (!cache) return;
  const allSeries = [
    ...cache.leftSeries.map(s => ({ col: `${s.id}_kW`, pts: s.pts })),
    ...cache.rightSeries.map(s => ({ col: `${s.assetId}_${s.unit.replace(/[^a-zA-Z0-9]/g, '')}`, pts: s.pts })),
  ];
  if (!allSeries.length) {
    showToast(t('hist.csvEmpty', 'Select at least one series to export CSV.', 'CSV এক্সপোর্টের জন্য অন্তত একটি সিরিজ বাছাই করুন।'));
    return;
  }
  const maxLen = Math.max(...allSeries.map(s => s.pts.length));
  const header = ['sample_idx', 'range', 'resolution', ...allSeries.map(s => s.col)].join(',');
  const rows = [];
  for (let i = 0; i < maxLen; i++) {
    rows.push([i + 1, state.trendTimeRange, state.trendResolution, ...allSeries.map(s => s.pts[i] ?? '')].join(','));
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dl = downloadFile(`ngx-historian-trend-${siteId}-${ts}.csv`, '\uFEFF' + [header, ...rows].join('\r\n'), 'text/csv;charset=utf-8');
  logAudit('HISTORIAN_EXPORT_CSV', siteId, `Exported ${maxLen} trend samples (${dl.size} B)`);
  showToast(t('hist.csvOk', `Exported Historian Trend CSV (${dl.filename}).`, `হিস্টোরিয়ান ট্রেন্ড CSV এক্সপোর্ট হয়েছে (${dl.filename})।`));
}

// Per-project server trend cache (range/zoom/samples)
const projectTrendUiState = {};

function renderServerTrendSvg(data) {
  if (!data || !Array.isArray(data.samples) || data.samples.length === 0) {
    return `<div class="ngx-empty-state" style="padding:18px;text-align:center;color:var(--text-muted);font-size:11px;">No server loopback trend samples yet for this window.</div>`;
  }
  const samples = data.samples;
  const w = 780, h = 156, padL = 48, padR = 16, padT = 18, padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const validVals = samples.filter(s => !s.gap && Number.isFinite(Number(s.kw ?? s.value))).map(s => Number(s.kw ?? s.value));
  const maxV = Math.max(10, ...(validVals.length ? validVals : [100])) * 1.15;
  const minV = 0;

  const toX = (i) => padL + (samples.length <= 1 ? 0 : (i / (samples.length - 1)) * plotW);
  const toY = (v) => padT + plotH - ((Math.max(minV, Math.min(maxV, v)) - minV) / Math.max(1, maxV - minV)) * plotH;

  // Build broken polyline segments around gaps
  const segs = [];
  let curSeg = [];
  const gapMarkers = [];
  samples.forEach((s, i) => {
    const isGap = Boolean(s.gap || s.quality === 'BAD' || s.quality === 'STALE');
    const val = Number(s.kw ?? s.value);
    if (isGap || !Number.isFinite(val)) {
      if (curSeg.length > 0) { segs.push(curSeg); curSeg = []; }
      gapMarkers.push({ i, x: toX(i), tsIso: s.tsIso || '', quality: s.quality || 'BAD' });
    } else {
      curSeg.push(`${curSeg.length === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(val).toFixed(1)}`);
    }
  });
  if (curSeg.length > 0) segs.push(curSeg);

  const firstTs = samples[0]?.tsIso ? String(samples[0].tsIso).slice(11, 19) : 'Start';
  const midTs = samples[Math.floor(samples.length / 2)]?.tsIso ? String(samples[Math.floor(samples.length / 2)].tsIso).slice(11, 19) : '';
  const lastTs = samples[samples.length - 1]?.tsIso ? String(samples[samples.length - 1].tsIso).slice(11, 19) : 'Now';

  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:152px;background:var(--sld-bg);border:1px solid var(--border-hairline);display:block;">
      ${[0, 0.5, 1].map(f => {
        const y = padT + f * plotH;
        const val = ((1 - f) * maxV).toFixed(0);
        return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--sld-grid)" stroke-width="1"/>
          <text x="${padL - 6}" y="${y + 3}" text-anchor="end" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">${val}</text>`;
      }).join('')}
      ${gapMarkers.map(g => `
        <g>
          <title>Comm Gap (${escHtml(g.quality)}) @ ${escHtml(g.tsIso)}</title>
          <rect x="${(g.x - 4).toFixed(1)}" y="${padT}" width="8" height="${plotH}" fill="var(--alarm-crit)" fill-opacity="0.18"/>
          <line x1="${g.x.toFixed(1)}" y1="${padT}" x2="${g.x.toFixed(1)}" y2="${padT + plotH}" stroke="var(--alarm-crit)" stroke-width="1.2" stroke-dasharray="3 2"/>
          <text x="${g.x.toFixed(1)}" y="${padT + 10}" text-anchor="middle" font-family="var(--font-mono)" font-size="7.5" font-weight="700" fill="var(--alarm-crit)">GAP</text>
        </g>`).join('')}
      ${segs.map(seg => `<path d="${seg.join(' ')}" fill="none" stroke="var(--flow-cyan)" stroke-width="2"/>`).join('')}
      <text x="${padL}" y="${h - 6}" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">${escHtml(firstTs)}</text>
      <text x="${padL + plotW / 2}" y="${h - 6}" text-anchor="middle" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">${escHtml(midTs)}</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" font-family="var(--font-mono)" font-size="8.5" fill="var(--flow-cyan)">${escHtml(lastTs)}</text>
    </svg>`;
}

export function renderHistorian(pane, ctx) {
  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const activeProj = getActiveClientProject?.() || null;
  const projectId = state.activeProjectId || activeProj?.id || bp.id;
  const isViewer = state.role === 'viewer';
  const isPharma = bp.id === 'ctg-02';
  const chlId = (snap.assets['CHL-P1'] && !isBessAsset('CHL-P1', snap.assets['CHL-P1']))
    ? 'CHL-P1'
    : (snap.assets['CHL-01'] && !isBessAsset('CHL-01', snap.assets['CHL-01']))
      ? 'CHL-01'
      : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'chiller' && !isBessAsset(k, snap.assets[k])) || Object.keys(snap.assets)[0] || 'CHL-01';
  const chlIsBess = isBessAsset(chlId, snap.assets[chlId]);
  const pmpId = snap.assets['WFI-01'] ? 'WFI-01' : (snap.assets['MTR-04'] ? 'MTR-04' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'pump') || 'MTR-04');
  const incId = snap.assets['MTR-P1'] ? 'MTR-P1' : (snap.assets['MTR-01'] ? 'MTR-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'incomer') || 'MTR-01');
  const allIds = Object.keys(snap.assets);

  if (!projectTrendUiState[projectId]) {
    projectTrendUiState[projectId] = {
      range: activeProj?.workspaceState?.trendRange || state.trendTimeRange || '1h',
      fromMs: null,
      toMs: null,
      data: null,
      loading: false,
      error: null,
    };
  }
  const srvTrend = projectTrendUiState[projectId];
  const srvCsvUrl = `/api/v1/trends?projectId=${encodeURIComponent(projectId)}&range=${encodeURIComponent(srvTrend.range)}&format=csv${srvTrend.fromMs ? `&from=${encodeURIComponent(srvTrend.fromMs)}` : ''}${srvTrend.toMs ? `&to=${encodeURIComponent(srvTrend.toMs)}` : ''}`;

  if (!state.trendSelectedAssets || !state.trendSelectedAssets.some(id => snap.assets[id])) {
    state.trendSelectedAssets = isPharma ? ['MTR-P1', 'CHL-P1', 'PV-P1'] : Object.keys(snap.assets).slice(0, 3);
  }
  if (!Array.isArray(state.trendRightSeries)) {
    state.trendRightSeries = ['temp', 'flow'];
  }
  if (!state.histScatterMetric) state.histScatterMetric = 'temp';

  const zoomKey = state.trendZoom ? `${state.trendZoom.startFrac.toFixed(2)}-${state.trendZoom.endFrac.toFixed(2)}` : 'full';
  const srvSig = `${projectId}:${srvTrend.range}:${srvTrend.fromMs || 0}:${srvTrend.toMs || 0}:${srvTrend.loading ? 1 : 0}:${srvTrend.data?.count ?? 'none'}:${srvTrend.data?.gaps?.length ?? 0}:${srvTrend.error || ''}`;
  const key = `${state.activeSite}:${state.role}:${state.lang}:${state.trendResolution}:${state.trendTimeRange}:${state.trendSelectedAssets.join(',')}:${state.trendRightSeries.join(',')}:${zoomKey}:${state.histScatterMetric}:${state.pdmWorkOrders.length}:${state.rolloverEvents.length}:${srvSig}`;

  if (pane.dataset.histKey !== key) {
    pane.dataset.histKey = key;
    const chlAllowed = isAssetAllowed(chlId);
    const incAllowed = isAssetAllowed(incId);
    const pmpAllowed = isAssetAllowed(pmpId);

    pane.innerHTML = `
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>${escHtml(tr(state.lang, 'hist.title'))}</span>
            <span class="chip ok">asyncpg Binary COPY · 0 Dupes</span>
            <span class="chip vision">Multi-Y · Brush · XY Scatter</span>
          </div>
          <div class="view-sub">${escHtml(tr(state.lang, 'sub.historian'))} · BPDB/REB ৳${BD_TARIFF.peakRateBdt}/৳${BD_TARIFF.offPeakRateBdt} · ${escHtml(bp.esgUnit)}</div>
        </div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
          <div class="seg-group" id="histRangeSeg">
            ${['15m','1h','6h','24h','7d'].map(rng => `<button class="seg-btn ${state.trendTimeRange === rng ? 'active' : ''}" data-trange="${rng}">${rng}</button>`).join('')}
          </div>
          <div class="seg-group" id="histResSeg">
            ${['rollup_1m','rollup_15m','rollup_1h'].map(r => `<button class="seg-btn ${state.trendResolution === r ? 'active' : ''}" data-res="${r}">${r}</button>`).join('')}
          </div>
          <button class="btn sm" id="histPopoutBtn" title="Open Trends on Second Screen">${escHtml(t('hist.popout', '↗ Popout Trends', '↗ ট্রেন্ড পপআউট'))}</button>
        </div>
      </div>

      <!-- Project-Scoped Server Historian Trend Panel (Loopback + Gap Markers + Real CSV) -->
      <div class="panel" id="histServerTrendPanel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pane-title">Project-Scoped Server Historian Trends · ${escHtml(activeProj?.name || bp.name)}</span>
            <span class="chip cyan num">${escHtml(projectId)}</span>
            <span class="chip ${srvTrend.data?.gaps?.length ? 'crit' : 'ok'}">${srvTrend.data ? `${srvTrend.data.count} Samples · ${srvTrend.data.gaps?.length || 0} Gaps` : (srvTrend.loading ? 'LOADING…' : 'SIMULATED LOOPBACK')}</span>
            ${srvTrend.fromMs ? `<span class="chip warn">ZOOMED</span>` : ''}
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
            <div class="seg-group" id="histSrvRangeSeg">
              ${['15m', '1h', '6h', '24h'].map(r => `<button type="button" class="seg-btn ${srvTrend.range === r ? 'active' : ''}" data-srv-range="${r}">${r}</button>`).join('')}
            </div>
            <button type="button" class="btn sm" id="histSrvZoomIn" ${!srvTrend.data?.samples?.length ? 'disabled' : ''}>Zoom In</button>
            <button type="button" class="btn sm" id="histSrvZoomReset" ${!srvTrend.fromMs ? 'disabled' : ''}>Zoom Reset</button>
            <button type="button" class="btn sm" id="histSrvRefresh">Refresh</button>
            <a class="btn sm primary" id="histSrvCsvLink" href="${escHtml(srvCsvUrl)}" target="_blank" rel="noopener">⬇ Download Trend CSV</a>
          </div>
        </div>
        <div class="panel-body" style="padding:8px;">
          ${srvTrend.error
            ? `<div class="ngx-error-banner">Server Trends Unavailable: ${escHtml(srvTrend.error)}</div>`
            : srvTrend.loading && !srvTrend.data
              ? `<div class="ngx-loading-state">Loading project-scoped trend samples from <code>/api/v1/trends</code>…</div>`
              : renderServerTrendSvg(srvTrend.data)}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pane-title">${escHtml(tr(state.lang, 'hist.trendTitle'))} (${escHtml(state.trendTimeRange)} · ${escHtml(state.trendResolution)})</span>
            ${state.trendZoom ? `<span class="chip cyan num">ZOOM ${Math.round(state.trendZoom.startFrac * 100)}%–${Math.round(state.trendZoom.endFrac * 100)}%</span><button class="btn sm warn" id="histResetZoom">${escHtml(t('hist.resetZoom', 'Reset Zoom', 'জুম রিসেট'))}</button>` : `<span class="chip" style="font-size:9px;">${escHtml(t('hist.brushHint', 'Drag chart to zoom', 'জুম করতে ড্র্যাগ করুন'))}</span>`}
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <button class="btn sm" id="histExportPng">${escHtml(t('hist.pngBtn', '⬇ Chart PNG', '⬇ চার্ট PNG'))}</button>
            <button class="btn sm" id="histExportCsv">${escHtml(t('hist.csvBtn', '⬇ Trend CSV', '⬇ ট্রেন্ড CSV'))}</button>
          </div>
        </div>
        <div style="padding:5px 8px;border-bottom:1px solid var(--border-hairline);background:var(--bg-input);display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <span class="num" style="font-size:9.5px;color:var(--text-muted);font-weight:700;">L-Y (kW):</span>
            ${allIds.map((id, idx) => {
              const allowed = isAssetAllowed(id);
              const on = state.trendSelectedAssets.includes(id);
              const col = SERIES_COLORS[idx % SERIES_COLORS.length];
              return `<button class="btn sm ${on ? 'primary' : ''}" data-ttag="${escHtml(id)}" ${!allowed ? 'disabled title="ACL Masked"' : ''} style="${on && allowed ? `border-color:${col};color:${col};` : ''}">━ ${escHtml(id)}${allowed ? '' : ' (ACL)'}</button>`;
            }).join('')}
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <span class="num" style="font-size:9.5px;color:var(--text-muted);font-weight:700;">R-Y (Eng):</span>
            ${Object.values(RIGHT_SERIES_META).map(m => {
              const allowed = m.key === 'temp' ? chlAllowed : m.key === 'flow' ? pmpAllowed : incAllowed;
              const on = state.trendRightSeries.includes(m.key);
              const lbl = state.lang === 'bn' ? m.labelBn : m.labelEn;
              return `<button class="btn sm ${on ? 'primary' : ''}" data-rtag="${m.key}" ${!allowed ? 'disabled title="ACL Masked"' : ''} style="${on && allowed ? `border-color:${m.color};color:${m.color};` : ''}">┄ ${escHtml(lbl)}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="panel-body" style="padding:6px;position:relative;user-select:none;" id="histChartWrap">
          <svg id="histTrendSvg" viewBox="0 0 800 210" style="width:100%;height:208px;background:var(--sld-bg);border:1px solid var(--border-hairline);display:block;cursor:crosshair;">
            <g id="histGridLayer"></g>
            <g id="histAnnotLayer"></g>
            <g id="histPathsLayer"></g>
            <rect id="histBrushRect" x="0" y="${HIST_Y_TOP}" width="0" height="${HIST_PLOT_H}" fill="var(--flow-cyan)" fill-opacity="0.18" stroke="var(--flow-cyan)" stroke-width="1" style="display:none;pointer-events:none;"/>
            <line id="histCrossLine" x1="0" y1="${HIST_Y_TOP}" x2="0" y2="${HIST_Y_BOT}" stroke="var(--flow-cyan)" stroke-width="1" stroke-dasharray="3 3" style="display:none;pointer-events:none;"/>
            <g id="histCrossDots" style="pointer-events:none;"></g>
          </svg>
          <div id="histHoverTip" class="hist-tooltip" style="display:none;"></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">${escHtml(t('hist.scatterTitle', `XY Scatter Correlation · ${incId} kW vs ${chlId}`, `XY স্ক্যাটার সম্পর্ক · ${incId} kW বনাম ${chlId}`))}</span>
            <div style="display:flex;gap:5px;align-items:center;">
              <span class="chip cyan num" id="histScatterR">r = —</span>
              <div class="seg-group" id="histScatterSeg">
                <button class="seg-btn ${state.histScatterMetric === 'temp' ? 'active' : ''}" data-sc-met="temp">°C</button>
                <button class="seg-btn ${state.histScatterMetric === 'cop' ? 'active' : ''}" data-sc-met="cop">COP</button>
              </div>
            </div>
          </div>
          <div class="panel-body" style="padding:6px;">
            ${incAllowed && chlAllowed
              ? `<svg id="histScatterSvg" viewBox="0 0 460 176" style="width:100%;height:172px;background:var(--sld-bg);border:1px solid var(--border-hairline);display:block;"></svg>`
              : `<div style="padding:36px 12px;text-align:center;background:var(--bg-input);border:1px solid var(--border-hairline);color:var(--text-muted);font-size:11.5px;">🔒 ${escHtml(t('hist.scatterAcl', `XY Correlation requires ACL access to ${incId} and ${chlId}.`, `XY স্ক্যাটার দেখতে ${incId} এবং ${chlId}-এর ACL অনুমতি প্রয়োজন।`))}</div>`}
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">${escHtml(tr(state.lang, 'hist.bdtTitle'))}</span>
            <span class="chip" id="histPfChip">—</span>
          </div>
          <div class="panel-body">
            <div class="kv-table">
              <div class="kv-item"><span class="k">${escHtml(t('hist.peakRate', 'REB/BPDB Peak Rate (17:00–23:00)', 'REB/BPDB পিক রেট (১৭:০০–২৩:০০)'))}</span><span class="v num">৳${BD_TARIFF.peakRateBdt.toFixed(2)} / kWh</span></div>
              <div class="kv-item"><span class="k">${escHtml(t('hist.offPeakRate', 'Off-Peak Rate (23:00–17:00)', 'অফ-পিক রেট (২৩:০০–১৭:০০)'))}</span><span class="v num">৳${BD_TARIFF.offPeakRateBdt.toFixed(2)} / kWh</span></div>
              <div class="kv-item"><span class="k">${escHtml(t('hist.mdProj', 'Projected 15-Min Max Demand', 'পূর্বাভাসিত ১৫-মি সর্বোচ্চ ডিমান্ড'))}</span><span class="v num" id="histMdVal">—</span></div>
              <div class="kv-item"><span class="k">${escHtml(t('hist.dailyBill', 'Daily Peak + Off-Peak Est. Bill', 'দৈনিক আনুমানিক বিদ্যুৎ বিল'))}</span><span class="v num" id="histBillVal">—</span></div>
              <div class="kv-item"><span class="k">${escHtml(t('hist.solarSave', 'Rooftop Solar Daily Savings', 'রুফটপ সোলার দৈনিক সাশ্রয়'))}</span><span class="v num" id="histSolSave" style="color:var(--status-ok);">—</span></div>
              <div class="kv-item"><span class="k">${escHtml(bp.esgLabel || 'Scope 2 Intensity')}</span><span class="v num" id="histEsgVal">—</span></div>
              <div class="kv-item"><span class="k">${escHtml(t('hist.recon', 'Pilot Energy Reconciliation', 'পাইলট এনার্জি রিকনসিলিয়েশন'))}</span><span class="v num"><span class="chip ok">±${state.reconciliationPct}% (GO ≤ 2%)</span></span></div>
            </div>
            <div style="font-size:11px;color:var(--text-muted);">${escHtml(t('hist.originNote', "Origin Gate: Billing reconciliation strictly filters origin_mode = 'LIVE' in production.", "অরিজিন গেট: প্রোডাকশন বিলিং রিকনসিলিয়েশন কেবল origin_mode = 'LIVE' গ্রহণ করে।"))}</div>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">${escHtml(tr(state.lang, 'hist.pdmTitle'))} · ${escHtml(chlId)} ${escHtml(t('hist.vibFft', 'Vibration FFT & RUL', 'কম্পন FFT ও RUL'))}</span>
            <button class="btn sm warn" id="pdmStageWo" ${(!chlAllowed || isViewer) ? `disabled title="${isViewer ? 'Viewer Role — Read Only' : 'ACL Restricted'}"` : ''}>${escHtml(t('hist.stageWo', 'Stage CMMS Work Order (HITL)', 'CMMS ওয়ার্ক অর্ডার ড্রাফট (HITL)'))}</button>
          </div>
          <div class="panel-body">
            ${chlAllowed ? `
              <div style="font-size:11px;color:var(--text-secondary);margin-bottom:6px;" id="histPdmHeader">—</div>
              <svg id="histFftSvg" viewBox="0 0 480 120" style="width:100%;height:114px;background:var(--sld-bg);border:1px solid var(--border-hairline);margin-bottom:8px;display:block;"></svg>
            ` : `<div style="padding:26px 12px;text-align:center;background:var(--bg-input);border:1px solid var(--border-hairline);color:var(--text-muted);font-size:11.5px;margin-bottom:8px;">🔒 ${escHtml(chlId)} Vibration FFT &amp; Bearing RUL masked by ${escHtml(state.role.toUpperCase())} Device ACL.</div>`}
            <div style="font-size:10.5px;font-weight:700;color:var(--text-muted);margin-bottom:4px;">${escHtml(t('hist.woHead', 'CMMS WORK ORDER QUEUE (HUMAN-IN-THE-LOOP)', 'CMMS ওয়ার্ক অর্ডার কিউ (হিউম্যান অনুমোদন)'))}</div>
            ${(() => {
              const vis = state.pdmWorkOrders.filter(wo => isAssetAllowed(wo.asset)).slice(0, 3);
              return vis.length ? vis.map(wo => `
                <div class="kv-item"><span class="k num"><strong>${escHtml(wo.id)}</strong> · ${escHtml(wo.asset)}</span><span class="v">${escHtml(wo.issue.slice(0, 38))} <span class="chip warn">${escHtml(wo.status)}</span></span></div>
              `).join('') : `<div style="font-size:11px;color:var(--text-muted);padding:4px 0;">${escHtml(t('hist.noWo', 'No permitted CMMS work orders for current RBAC role.', 'বর্তমান RBAC রোলের জন্য কোনো অনুমোদিত CMMS ওয়ার্ক অর্ডার নেই।'))}</div>`;
            })()}
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><span class="pane-title">${escHtml(tr(state.lang, 'hist.rolloverTitle'))}</span><span class="chip ok">${escHtml(t('hist.wrapOk', 'Wrapped Delta Verified', 'রোলওভার ডেল্টা যাচাইকৃত'))}</span></div>
          <div class="table-wrap"><table class="data-table compact">
            <thead>
              <tr>
                <th>${escHtml(tr(state.lang, 'tbl.time'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.asset'))}</th>
                <th>${escHtml(t('hist.wrapEvent', 'Wrap Event', 'রোলওভার ঘটনা'))}</th>
                <th>${escHtml(t('hist.delta', 'Delta', 'ডেল্টা'))}</th>
                <th>${escHtml(tr(state.lang, 'tbl.quality'))}</th>
              </tr>
            </thead>
            <tbody>
              ${(() => {
                const vis = state.rolloverEvents.filter(e => isAssetAllowed(e.asset));
                return vis.length ? vis.map(e => `<tr><td class="num">${escHtml(e.time)}</td><td class="num"><strong>${escHtml(e.asset)}</strong></td><td>${escHtml(e.type)}</td><td class="num" style="color:var(--status-ok);">${escHtml(e.delta)}</td><td><span class="chip ok">${escHtml(e.quality)}</span></td></tr>`).join('') : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:10px;">${escHtml(t('hist.noWrap', 'No permitted rollover events.', 'কোনো অনুমোদিত রোলওভার ঘটনা নেই।'))}</td></tr>`;
              })()}
            </tbody>
          </table></div>
        </div>
      </div>
    `;

    const loadServerTrends = async () => {
      srvTrend.loading = true;
      srvTrend.error = null;
      const res = await fetchProjectTrends(projectId, {
        range: srvTrend.range,
        from: srvTrend.fromMs || undefined,
        to: srvTrend.toMs || undefined,
        tz: 'Asia/Dhaka',
      });
      srvTrend.loading = false;
      if (res?.ok) {
        srvTrend.data = res;
        srvTrend.error = null;
      } else {
        srvTrend.error = res?.error || 'Backend unreachable — project trends unavailable.';
      }
      if (pane.isConnected && state.activeView === 'historian') {
        renderHistorian(pane, ctx);
      }
    };

    if (!srvTrend.data && !srvTrend.loading && !srvTrend.error) {
      loadServerTrends();
    }

    pane.querySelectorAll('[data-srv-range]').forEach(b => {
      b.addEventListener('click', () => {
        srvTrend.range = b.dataset.srvRange;
        srvTrend.fromMs = null;
        srvTrend.toMs = null;
        state.trendTimeRange = b.dataset.srvRange;
        if (!isViewer) updateActiveProjectWorkspaceState?.({ trendRange: srvTrend.range });
        loadServerTrends();
      });
    });
    pane.querySelector('#histSrvRefresh')?.addEventListener('click', () => loadServerTrends());
    pane.querySelector('#histSrvZoomIn')?.addEventListener('click', () => {
      const samples = srvTrend.data?.samples || [];
      if (samples.length < 4) return;
      const i0 = Math.floor(samples.length * 0.25);
      const i1 = Math.ceil(samples.length * 0.75);
      const fMs = Number(samples[i0]?.tsMs);
      const tMs = Number(samples[Math.min(samples.length - 1, i1)]?.tsMs);
      if (Number.isFinite(fMs) && Number.isFinite(tMs) && tMs > fMs) {
        srvTrend.fromMs = fMs;
        srvTrend.toMs = tMs;
        loadServerTrends();
      }
    });
    pane.querySelector('#histSrvZoomReset')?.addEventListener('click', () => {
      srvTrend.fromMs = null;
      srvTrend.toMs = null;
      loadServerTrends();
    });

    pane.querySelector('#histPopoutBtn')?.addEventListener('click', () => triggerPopout(ctx, 'trends'));
    pane.querySelector('#histResetZoom')?.addEventListener('click', () => {
      state.trendZoom = null;
      renderHistorian(pane, ctx);
    });
    pane.querySelector('#histExportPng')?.addEventListener('click', () => exportHistorianSvgPng(pane.querySelector('#histTrendSvg'), bp.id));
    pane.querySelector('#histExportCsv')?.addEventListener('click', () => exportHistorianCsv(pane._histSeriesCache, bp.id));

    pane.querySelectorAll('[data-trange]').forEach(b => {
      b.addEventListener('click', () => {
        state.trendTimeRange = b.dataset.trange;
        state.trendZoom = null;
        if (['15m', '1h', '6h', '24h'].includes(b.dataset.trange)) {
          srvTrend.range = b.dataset.trange;
          srvTrend.fromMs = null;
          srvTrend.toMs = null;
          if (!isViewer) updateActiveProjectWorkspaceState?.({ trendRange: b.dataset.trange });
          loadServerTrends();
          return;
        }
        renderHistorian(pane, ctx);
      });
    });
    pane.querySelectorAll('[data-res]').forEach(b => {
      b.addEventListener('click', () => { state.trendResolution = b.dataset.res; renderHistorian(pane, ctx); });
    });
    pane.querySelectorAll('[data-ttag]').forEach(b => {
      b.addEventListener('click', () => {
        const id = b.dataset.ttag;
        if (state.trendSelectedAssets.includes(id)) {
          state.trendSelectedAssets = state.trendSelectedAssets.filter(x => x !== id);
        } else {
          state.trendSelectedAssets = [...state.trendSelectedAssets, id];
        }
        renderHistorian(pane, ctx);
      });
    });
    pane.querySelectorAll('[data-rtag]').forEach(b => {
      b.addEventListener('click', () => {
        const rk = b.dataset.rtag;
        if (state.trendRightSeries.includes(rk)) {
          state.trendRightSeries = state.trendRightSeries.filter(x => x !== rk);
        } else {
          state.trendRightSeries = [...state.trendRightSeries, rk];
        }
        renderHistorian(pane, ctx);
      });
    });
    pane.querySelectorAll('[data-sc-met]').forEach(b => {
      b.addEventListener('click', () => {
        state.histScatterMetric = b.dataset.scMet;
        renderHistorian(pane, ctx);
      });
    });
    pane.querySelector('#pdmStageWo')?.addEventListener('click', () => {
      if (isViewer) return;
      const s = getEffectiveSnapshot();
      const vib = s.assets[chlId]?.vibMmS || 4.6;
      const id = 'WO-' + Math.floor(420 + Math.random() * 500);
      state.pdmWorkOrders.unshift({ id, asset: chlId, issue: `Inspect ${chlId} bearing (140 Hz BPFO ${vib} mm/s)`, status: 'DRAFT (HITL)', createdBy: state.role.toUpperCase() });
      persistCollection('pdm_work_orders', state.pdmWorkOrders);
      logAudit('CMMS_WO_DRAFT', id, `Staged PdM work order for ${chlId} (Zero PLC write)`);
      showToast(`Staged CMMS Work Order ${id} for ${chlId} — pending maintenance lead sign-off.`);
      renderHistorian(pane, ctx);
    });

    const svg = pane.querySelector('#histTrendSvg');
    const tip = pane.querySelector('#histHoverTip');
    const crossLine = pane.querySelector('#histCrossLine');
    const crossDots = pane.querySelector('#histCrossDots');
    const brushRect = pane.querySelector('#histBrushRect');

    let draggingBrush = false;
    let brushStartSvgX = 0;

    const clientToSvgX = (clientX) => {
      const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
      if (ctm && ctm.a) {
        const raw = (clientX - ctm.e) / ctm.a;
        return Math.max(HIST_X_LEFT, Math.min(HIST_X_RIGHT, raw));
      }
      const rect = svg.getBoundingClientRect();
      const raw = ((clientX - rect.left) / Math.max(1, rect.width)) * 800;
      return Math.max(HIST_X_LEFT, Math.min(HIST_X_RIGHT, raw));
    };

    const updateHover = (clientX) => {
      const cache = pane._histSeriesCache;
      if (!svg || !cache || (!cache.leftSeries.length && !cache.rightSeries.length)) return;
      const rect = svg.getBoundingClientRect();
      const clampedX = clientToSvgX(clientX);
      const frac = (clampedX - HIST_X_LEFT) / HIST_PLOT_W;

      crossLine.style.display = 'block';
      crossLine.setAttribute('x1', clampedX.toFixed(1));
      crossLine.setAttribute('x2', clampedX.toFixed(1));

      const rows = [];
      const dots = [];
      cache.leftSeries.forEach(s => {
        const idx = Math.min(s.pts.length - 1, Math.max(0, Math.round(frac * (s.pts.length - 1))));
        const val = s.pts[idx];
        const py = HIST_Y_BOT - (Math.min(cache.yMax, val) / Math.max(1, cache.yMax)) * HIST_PLOT_H;
        dots.push(`<circle cx="${clampedX.toFixed(1)}" cy="${py.toFixed(1)}" r="3.4" fill="${s.color}" stroke="var(--bg-canvas)" stroke-width="1.2"/>`);
        rows.push(`<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:${s.color};font-weight:700;">${escHtml(s.id)}</span><span class="num">${val.toFixed(1)} kW</span></div>`);
      });
      cache.rightSeries.forEach(s => {
        const idx = Math.min(s.pts.length - 1, Math.max(0, Math.round(frac * (s.pts.length - 1))));
        const val = s.pts[idx];
        const norm = (val - s.min) / Math.max(1e-6, s.max - s.min);
        const py = HIST_Y_BOT - Math.max(0, Math.min(1, norm)) * HIST_PLOT_H;
        dots.push(`<rect x="${(clampedX - 3).toFixed(1)}" y="${(py - 3).toFixed(1)}" width="6" height="6" fill="${s.color}" stroke="var(--bg-canvas)" stroke-width="1.1"/>`);
        const dec = s.key === 'pf' ? 3 : 1;
        rows.push(`<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:${s.color};font-weight:700;">${escHtml(s.assetId)}</span><span class="num">${val.toFixed(dec)} ${escHtml(s.unit)}</span></div>`);
      });
      crossDots.innerHTML = dots.join('');

      const xLbls = getXAxisLabels(state.trendTimeRange, state.trendZoom);
      const tPos = frac > 0.88 ? xLbls[3] : frac > 0.52 ? xLbls[2] : frac > 0.2 ? xLbls[1] : xLbls[0];
      tip.innerHTML = `<div class="num" style="font-size:9.5px;color:var(--text-muted);margin-bottom:3px;">${escHtml(state.trendResolution)} · ${escHtml(tPos)}</div>${rows.join('')}`;
      tip.style.display = 'block';
      const tipW = tip.offsetWidth || 168;
      const tipLeft = Math.min(Math.max(10, rect.width - tipW - 8), Math.max(10, (clientX - rect.left) + 12));
      tip.style.left = `${tipLeft}px`;
      tip.style.top = '12px';
    };

    pane._histUpdateHover = updateHover;

    svg?.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      draggingBrush = true;
      brushStartSvgX = clientToSvgX(e.clientX);
      if (brushRect) {
        brushRect.setAttribute('x', brushStartSvgX.toFixed(1));
        brushRect.setAttribute('width', '0');
        brushRect.style.display = 'block';
      }
    });

    svg?.addEventListener('mousemove', (e) => {
      pane._histHoverClientX = e.clientX;
      if (draggingBrush && brushRect) {
        const curX = clientToSvgX(e.clientX);
        const x0 = Math.min(brushStartSvgX, curX);
        const w = Math.abs(curX - brushStartSvgX);
        brushRect.setAttribute('x', x0.toFixed(1));
        brushRect.setAttribute('width', w.toFixed(1));
        return;
      }
      updateHover(e.clientX);
    });

    const finishBrush = (clientX) => {
      if (!draggingBrush) return;
      draggingBrush = false;
      if (brushRect) brushRect.style.display = 'none';
      const endX = clientToSvgX(clientX);
      const dist = Math.abs(endX - brushStartSvgX);
      if (dist >= 16) {
        const curZ0 = state.trendZoom ? state.trendZoom.startFrac : 0;
        const curZ1 = state.trendZoom ? state.trendZoom.endFrac : 1;
        const f0 = (Math.min(brushStartSvgX, endX) - HIST_X_LEFT) / HIST_PLOT_W;
        const f1 = (Math.max(brushStartSvgX, endX) - HIST_X_LEFT) / HIST_PLOT_W;
        const next0 = Math.max(0, Math.min(0.92, curZ0 + f0 * (curZ1 - curZ0)));
        const next1 = Math.max(next0 + 0.08, Math.min(1, curZ0 + f1 * (curZ1 - curZ0)));
        state.trendZoom = { startFrac: next0, endFrac: next1 };
        renderHistorian(pane, ctx);
      }
    };

    svg?.addEventListener('mouseup', (e) => finishBrush(e.clientX));
    svg?.addEventListener('mouseleave', (e) => {
      if (draggingBrush) finishBrush(e.clientX);
      pane._histHoverClientX = null;
      if (crossLine) crossLine.style.display = 'none';
      if (crossDots) crossDots.innerHTML = '';
      if (tip) tip.style.display = 'none';
    });
  }

  patchHistorianTick(pane);
}

export function patchHistorianTick(pane) {
  if (!pane || !pane.dataset.histKey) return;
  const snap = getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const isPharma = bp.id === 'ctg-02';
  const incId = snap.assets['MTR-P1'] ? 'MTR-P1' : (snap.assets['MTR-01'] ? 'MTR-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'incomer') || 'MTR-01');
  const chlId = (snap.assets['CHL-P1'] && !isBessAsset('CHL-P1', snap.assets['CHL-P1']))
    ? 'CHL-P1'
    : (snap.assets['CHL-01'] && !isBessAsset('CHL-01', snap.assets['CHL-01']))
      ? 'CHL-01'
      : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'chiller' && !isBessAsset(k, snap.assets[k])) || Object.keys(snap.assets)[0] || 'CHL-01';
  const solId = snap.assets['PV-P1'] ? 'PV-P1' : (snap.assets['PV-01'] ? 'PV-01' : Object.keys(snap.assets).find(k => snap.assets[k].kind === 'solar'));
  const allIds = Object.keys(snap.assets);
  const zoom = state.trendZoom || null;

  const leftSeries = [];
  allIds.forEach((id, idx) => {
    if (!state.trendSelectedAssets.includes(id) || !isAssetAllowed(id)) return;
    const fullPts = getResampledSeries(id, state.trendTimeRange, state.trendResolution);
    leftSeries.push({
      id,
      color: SERIES_COLORS[idx % SERIES_COLORS.length],
      dashed: snap.assets[id]?.kind === 'solar',
      pts: sliceByZoom(fullPts, zoom),
    });
  });

  const rightSeries = [];
  (state.trendRightSeries || []).forEach(rk => {
    const rs = getRightAxisSeries(rk, snap, state.trendTimeRange, state.trendResolution);
    if (rs) {
      rightSeries.push({ ...rs, pts: sliceByZoom(rs.pts, zoom) });
    }
  });

  const rawMax = leftSeries.reduce((m, s) => Math.max(m, ...s.pts), 100);
  const yMax = Math.max(100, Math.ceil((rawMax * 1.18) / 50) * 50);
  pane._histSeriesCache = { leftSeries, rightSeries, yMax };

  const xLbls = getXAxisLabels(state.trendTimeRange, zoom);
  const primaryRight = rightSeries[0] || null;

  const gridLayer = pane.querySelector('#histGridLayer');
  if (gridLayer) {
    gridLayer.innerHTML = `
      <text x="${HIST_X_LEFT - 4}" y="14" text-anchor="end" font-family="var(--font-mono)" font-size="8.5" font-weight="700" fill="var(--flow-cyan)">kW (L)</text>
      ${rightSeries.map((rs, idx) => `<text x="${HIST_X_RIGHT - 6 - idx * 88}" y="14" text-anchor="end" font-family="var(--font-mono)" font-size="8.2" font-weight="700" fill="${rs.color}">┄ ${escHtml(rs.assetId)} ${escHtml(rs.unit)}</text>`).join('')}
      ${primaryRight ? `<text x="${HIST_X_RIGHT + 4}" y="14" text-anchor="start" font-family="var(--font-mono)" font-size="8.5" font-weight="700" fill="${primaryRight.color}">${escHtml(primaryRight.unit)} (R)</text>` : ''}
      ${[0, 0.25, 0.5, 0.75, 1].map(f => {
        const y = HIST_Y_TOP + f * HIST_PLOT_H;
        const kwTick = Math.round((1 - f) * yMax);
        const rVal = primaryRight
          ? (primaryRight.max - f * (primaryRight.max - primaryRight.min)).toFixed(primaryRight.key === 'pf' ? 2 : 0)
          : '';
        return `
          <line x1="${HIST_X_LEFT}" y1="${y}" x2="${HIST_X_RIGHT}" y2="${y}" stroke="var(--sld-grid)" stroke-width="1"/>
          <line x1="${HIST_X_LEFT - 4}" y1="${y}" x2="${HIST_X_LEFT}" y2="${y}" stroke="var(--border-strong)" stroke-width="1.2"/>
          <text x="${HIST_X_LEFT - 7}" y="${y + 3}" text-anchor="end" font-family="var(--font-mono)" font-size="9" fill="var(--text-secondary)">${kwTick}</text>
          ${primaryRight ? `<line x1="${HIST_X_RIGHT}" y1="${y}" x2="${HIST_X_RIGHT + 4}" y2="${y}" stroke="${primaryRight.color}" stroke-width="1.2"/>
          <text x="${HIST_X_RIGHT + 7}" y="${y + 3}" font-family="var(--font-mono)" font-size="9" fill="${primaryRight.color}">${rVal} ${escHtml(primaryRight.unit)}</text>` : ''}`;
      }).join('')}
      <line x1="${HIST_X_LEFT}" y1="${HIST_Y_TOP}" x2="${HIST_X_LEFT}" y2="${HIST_Y_BOT}" stroke="var(--border-subtle)" stroke-width="1"/>
      <line x1="${HIST_X_RIGHT}" y1="${HIST_Y_TOP}" x2="${HIST_X_RIGHT}" y2="${HIST_Y_BOT}" stroke="var(--border-subtle)" stroke-width="1"/>
      <text x="${HIST_X_LEFT}" y="196" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-muted)">${escHtml(xLbls[0])}</text>
      <text x="${HIST_X_LEFT + HIST_PLOT_W * 0.333}" y="196" text-anchor="middle" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-muted)">${escHtml(xLbls[1])}</text>
      <text x="${HIST_X_LEFT + HIST_PLOT_W * 0.666}" y="196" text-anchor="middle" font-family="var(--font-mono)" font-size="9.5" fill="var(--text-muted)">${escHtml(xLbls[2])}</text>
      <text x="${HIST_X_RIGHT}" y="196" text-anchor="end" font-family="var(--font-mono)" font-size="9.5" fill="var(--flow-cyan)">${escHtml(xLbls[3])}</text>
    `;
  }

  const annotLayer = pane.querySelector('#histAnnotLayer');
  if (annotLayer) {
    const z0 = zoom ? zoom.startFrac : 0;
    const z1 = zoom ? zoom.endFrac : 1;
    const markers = [];
    const visibleAlarms = snap.alarms.filter(a => isAssetAllowed(a.asset)).slice(0, 6);
    visibleAlarms.forEach((a, idx) => {
      const frac = Math.max(0.08, Math.min(0.95, 0.88 - idx * 0.14));
      markers.push({
        frac,
        label: `${a.asset} ${a.status}`,
        detail: `${a.id}: ${a.rule} (${a.val})`,
        crit: a.status === 'ACTIVE',
      });
    });
    if (markers.length === 0) {
      markers.push({ frac: 0.62, label: 'kWh Wrap', detail: '32-bit rollover wrapped cleanly (+14.82 kWh)', crit: false });
    }
    annotLayer.innerHTML = markers
      .filter(m => m.frac >= z0 && m.frac <= z1)
      .map(m => {
        const rel = (m.frac - z0) / Math.max(0.01, z1 - z0);
        const x = +(HIST_X_LEFT + rel * HIST_PLOT_W).toFixed(1);
        const col = m.crit ? 'var(--alarm-crit)' : 'var(--status-warn)';
        return `<g>
          <title>${escHtml(m.detail)}</title>
          <line x1="${x}" y1="${HIST_Y_TOP}" x2="${x}" y2="${HIST_Y_BOT}" stroke="${col}" stroke-width="1.2" stroke-dasharray="3 2" opacity="0.85"/>
          <polygon points="${x - 4},${HIST_Y_TOP - 1} ${x + 4},${HIST_Y_TOP - 1} ${x},${HIST_Y_TOP + 5}" fill="${col}"/>
          <rect x="${Math.min(HIST_X_RIGHT - 64, Math.max(HIST_X_LEFT + 2, x - 28))}" y="5" width="56" height="12" rx="2" fill="var(--bg-panel)" stroke="${col}" stroke-width="0.8"/>
          <text x="${Math.min(HIST_X_RIGHT - 36, Math.max(HIST_X_LEFT + 30, x))}" y="13.5" text-anchor="middle" font-family="var(--font-mono)" font-size="7.6" font-weight="700" fill="${col}">${escHtml(m.label.slice(0, 11))}</text>
        </g>`;
      }).join('');
  }

  const mkLeftPath = (arr) => arr.length < 2 ? '' : arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (arr.length - 1)) * HIST_PLOT_W + HIST_X_LEFT).toFixed(1)},${(HIST_Y_BOT - (Math.min(yMax, v) / yMax) * HIST_PLOT_H).toFixed(1)}`).join(' ');
  const mkRightPath = (s) => s.pts.length < 2 ? '' : s.pts.map((v, i) => {
    const norm = Math.max(0, Math.min(1, (v - s.min) / Math.max(1e-6, s.max - s.min)));
    return `${i === 0 ? 'M' : 'L'}${((i / (s.pts.length - 1)) * HIST_PLOT_W + HIST_X_LEFT).toFixed(1)},${(HIST_Y_BOT - norm * HIST_PLOT_H).toFixed(1)}`;
  }).join(' ');

  const pathsLayer = pane.querySelector('#histPathsLayer');
  if (pathsLayer) {
    const leftHtml = leftSeries.map(s => `<path d="${mkLeftPath(s.pts)}" fill="none" stroke="${s.color}" stroke-width="1.9" ${s.dashed ? 'stroke-dasharray="5 3"' : ''}/>`).join('');
    const rightHtml = rightSeries.map(s => `<path d="${mkRightPath(s)}" fill="none" stroke="${s.color}" stroke-width="1.7" stroke-dasharray="6 3" opacity="0.92"/>`).join('');
    pathsLayer.innerHTML = (leftHtml || rightHtml)
      ? leftHtml + rightHtml
      : `<text x="389" y="98" text-anchor="middle" font-family="var(--font-mono)" font-size="11" fill="var(--text-muted)">${escHtml(t('hist.emptyPlot', 'Select one or more permitted tags above to plot', 'চার্ট দেখতে উপরে এক বা একাধিক ট্যাগ নির্বাচন করুন'))}</text>`;
  }
  if (pane._histHoverClientX != null && pane._histUpdateHover) pane._histUpdateHover(pane._histHoverClientX);

  const scatterSvg = pane.querySelector('#histScatterSvg');
  if (scatterSvg && isAssetAllowed(incId) && isAssetAllowed(chlId)) {
    const incPts = getResampledSeries(incId, state.trendTimeRange, 'rollup_1m');
    const chlAsset = snap.assets[chlId] || {};
    const isCop = state.histScatterMetric === 'cop';
    const baseTemp = chlAsset.temp ?? 7.4;
    const baseCop = chlAsset.cop ?? 4.3;
    const avgInc = incPts.reduce((a, b) => a + b, 0) / Math.max(1, incPts.length);

    const pairs = incPts.map((kw, i) => {
      const d = (kw - avgInc) / Math.max(1, avgInc);
      const jitter = Math.sin(i * 1.9) * (isCop ? 0.08 : 0.28);
      const y = isCop
        ? Math.max(1.8, Math.min(5.5, +(baseCop - d * 2.4 + jitter).toFixed(2)))
        : Math.max(3.5, Math.min(17.5, +(baseTemp + d * 11.5 + jitter).toFixed(2)));
      return { x: kw, y };
    });

    const minX = Math.min(...pairs.map(p => p.x)) * 0.96;
    const maxX = Math.max(...pairs.map(p => p.x)) * 1.04;
    const minY = isCop ? Math.max(1.5, Math.min(...pairs.map(p => p.y)) - 0.3) : Math.max(2, Math.min(...pairs.map(p => p.y)) - 1.0);
    const maxY = isCop ? Math.min(6.0, Math.max(...pairs.map(p => p.y)) + 0.3) : Math.min(19, Math.max(...pairs.map(p => p.y)) + 1.0);

    const mx = pairs.reduce((s, p) => s + p.x, 0) / pairs.length;
    const my = pairs.reduce((s, p) => s + p.y, 0) / pairs.length;
    let num = 0, dx2 = 0, dy2 = 0;
    pairs.forEach(p => {
      const dx = p.x - mx;
      const dy = p.y - my;
      num += dx * dy;
      dx2 += dx * dx;
      dy2 += dy * dy;
    });
    const r = (dx2 > 0 && dy2 > 0) ? (num / Math.sqrt(dx2 * dy2)) : 0;
    const slope = dx2 > 0 ? num / dx2 : 0;
    const intercept = my - slope * mx;

    const rEl = pane.querySelector('#histScatterR');
    if (rEl) rEl.textContent = `r = ${r >= 0 ? '+' : ''}${r.toFixed(2)}`;

    const px = (x) => 46 + ((x - minX) / Math.max(1e-6, maxX - minX)) * 394;
    const py = (y) => 146 - ((y - minY) / Math.max(1e-6, maxY - minY)) * 124;
    const y1Reg = Math.max(minY, Math.min(maxY, slope * minX + intercept));
    const y2Reg = Math.max(minY, Math.min(maxY, slope * maxX + intercept));
    const yUnit = isCop ? 'COP' : '°C';

    scatterSvg.innerHTML = `
      ${[0, 0.5, 1].map(f => {
        const yPos = 22 + f * 124;
        const yVal = (maxY - f * (maxY - minY)).toFixed(1);
        return `<line x1="46" y1="${yPos}" x2="440" y2="${yPos}" stroke="var(--sld-grid)" stroke-width="1"/>
          <text x="41" y="${yPos + 3}" text-anchor="end" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">${yVal}${yUnit}</text>`;
      }).join('')}
      <line x1="46" y1="146" x2="440" y2="146" stroke="var(--border-strong)" stroke-width="1"/>
      <line x1="46" y1="22" x2="46" y2="146" stroke="var(--border-strong)" stroke-width="1"/>
      <line x1="${px(minX).toFixed(1)}" y1="${py(y1Reg).toFixed(1)}" x2="${px(maxX).toFixed(1)}" y2="${py(y2Reg).toFixed(1)}" stroke="var(--status-warn)" stroke-width="1.5" stroke-dasharray="5 3"/>
      ${pairs.map((p, idx) => {
        const isLast = idx === pairs.length - 1;
        return `<circle cx="${px(p.x).toFixed(1)}" cy="${py(p.y).toFixed(1)}" r="${isLast ? 4.2 : 2.9}" fill="${isLast ? 'var(--status-ok)' : 'var(--flow-cyan)'}" fill-opacity="${isLast ? 1 : 0.78}" stroke="var(--bg-canvas)" stroke-width="0.8"><title>${incId}: ${p.x.toFixed(1)} kW | ${chlId}: ${p.y} ${yUnit}</title></circle>`;
      }).join('')}
      <text x="46" y="164" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">${minX.toFixed(0)} kW</text>
      <text x="243" y="164" text-anchor="middle" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-secondary)">${escHtml(incId)} Load (kW) →</text>
      <text x="440" y="164" text-anchor="end" font-family="var(--font-mono)" font-size="8.5" fill="var(--text-muted)">${maxX.toFixed(0)} kW</text>
    `;
  }

  const incAllowed = isAssetAllowed(incId);
  const solAllowed = solId ? isAssetAllowed(solId) : false;
  const incNow = incAllowed ? (snap.assets[incId]?.kw || 0) : 0;
  const solNow = solAllowed ? Math.abs(snap.assets[solId]?.kw || 0) : 0;
  const pfNow = incAllowed ? (snap.assets[incId]?.pf || 0.95) : null;
  const netKw = Math.max(0, incNow - solNow);
  const peakCostDay = Math.round((bp.kwh24h * 0.25) * BD_TARIFF.peakRateBdt);
  const offPeakCostDay = Math.round((bp.kwh24h * 0.75) * BD_TARIFF.offPeakRateBdt);
  const solarSaveDay = Math.round((snap.assets[solId]?.kwh || 1100) * BD_TARIFF.peakRateBdt);
  const esgDenom = bp.esgDenom || BD_TARIFF.yarnKgPerDay;
  const co2Intensity = +(((bp.kwh24h - (snap.assets[solId]?.kwh || 0)) * BD_TARIFF.gridCo2KgPerKwh) / esgDenom).toFixed(isPharma ? 1 : 3);

  const pfChip = pane.querySelector('#histPfChip');
  if (pfChip) {
    pfChip.className = `chip ${!incAllowed ? '' : pfNow < BD_TARIFF.pfPenaltyThreshold ? 'warn' : 'ok'}`;
    pfChip.textContent = !incAllowed ? 'ACL MASKED' : `PF ${pfNow.toFixed(3)} ${pfNow < BD_TARIFF.pfPenaltyThreshold ? '(PENALTY RISK)' : '(OK)'}`;
  }
  const setHtml = (id, v) => { const el = pane.querySelector('#' + id); if (el) el.innerHTML = v; };
  setHtml('histMdVal', incAllowed ? `<strong>${(netKw * 1.04).toFixed(1)} kW</strong> / ${bp.contractedMdKw} kW Limit` : 'ACL MASKED');
  setHtml('histBillVal', incAllowed ? `৳${(peakCostDay + offPeakCostDay).toLocaleString()}` : 'ACL MASKED');
  setHtml('histSolSave', solAllowed ? `-৳${solarSaveDay.toLocaleString()} / day` : 'ACL MASKED');
  setHtml('histEsgVal', incAllowed && solAllowed ? `<strong>${co2Intensity} ${escHtml(bp.esgUnit)}</strong>` : 'ACL MASKED');

  const fftSvg = pane.querySelector('#histFftSvg');
  if (fftSvg && isAssetAllowed(chlId)) {
    const chlObj = snap.assets[chlId] || {};
    const chlVib = chlObj.vibMmS || 4.6;
    const secondaryPdM = isBessAsset(chlId, chlObj)
      ? `BESS: <strong class="num">${escHtml(formatBessMetric(chlObj))}</strong>`
      : chlObj.cop != null
        ? `COP: <strong class="num">${chlObj.cop}</strong>`
        : `Load: <strong class="num">${(chlObj.kw || 0).toFixed(1)} kW</strong>`;
    setHtml('histPdmHeader', `IFM VVB001 Spectral Velocity (mm/s RMS) — <strong>140 Hz BPFO Peak (${chlVib} mm/s)</strong> · RUL: <strong class="num" style="color:var(--status-warn);">${chlObj.rulDays || 42}d</strong> · ${secondaryPdM}`);
    const fftBars = Array.from({ length: 24 }, (_, i) => {
      const hz = (i + 1) * 10;
      let amp = 0.4 + ((i * 7) % 5) * 0.14;
      if (hz === 50) amp = 2.4;
      if (hz === 100) amp = 1.6;
      if (hz === 140) amp = chlVib;
      return { hz, amp: Math.min(6, +amp.toFixed(2)) };
    });
    const isoY = +(98 - (4.5 / 6) * 84).toFixed(1);
    fftSvg.innerHTML = `
      <line x1="8" y1="${isoY}" x2="472" y2="${isoY}" stroke="var(--alarm-crit)" stroke-width="1.2" stroke-dasharray="5 3" opacity="0.85"/>
      <text x="468" y="${isoY - 4}" text-anchor="end" font-family="var(--font-mono)" font-size="8.5" font-weight="700" fill="var(--alarm-crit)">ISO 10816 LIMIT · 4.5 mm/s</text>
      ${fftBars.map((b, i) => {
        const bh = (b.amp / 6) * 84;
        const isFault = b.hz === 140;
        return `<rect x="${12 + i * 19}" y="${98 - bh}" width="13" height="${bh}" fill="${isFault ? 'var(--alarm-crit)' : b.hz === 50 ? 'var(--flow-cyan)' : 'var(--equip-stroke)'}"/>
                ${i % 4 === 0 || isFault ? `<text x="${18 + i * 19}" y="112" text-anchor="middle" font-family="var(--font-mono)" font-size="8" fill="${isFault ? 'var(--alarm-crit)' : 'var(--text-muted)'}">${b.hz}Hz</text>` : ''}`;
      }).join('')}
    `;
  }
}

// ==================== VIEW 5: REAL OPENXML .XLSX / BANGLA PRINT-PDF, 409 BILLING GATE & SCHEDULE CRUD ====================
const RRULE_PRESETS = [
  { val: 'FREQ=DAILY;BYHOUR=07;BYMINUTE=00',          label: 'Daily 07:00',              labelBn: 'দৈনিক ০৭:০০' },
  { val: 'FREQ=DAILY;BYHOUR=23;BYMINUTE=00',          label: 'Daily 23:00 (Post-Peak)',  labelBn: 'দৈনিক ২৩:০০ (পিক শেষে)' },
  { val: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=08',            label: 'Weekly Sunday 08:00',      labelBn: 'সাপ্তাহিক রবিবার ০৮:০০' },
  { val: 'FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=18',      label: 'Mon/Wed/Fri 18:00',        labelBn: 'সোম/বুধ/শুক্র ১৮:০০' },
  { val: 'FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=06',       label: 'Monthly 1st 06:00',        labelBn: 'মাসিক ১ তারিখ ০৬:০০' },
];

const IANA_TIMEZONES = ['Asia/Dhaka', 'UTC', 'Asia/Kolkata', 'Europe/Berlin'];

function generateReportBlobFallback(fmt, bp, snap) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const allowedEntries = Object.entries(snap.assets).filter(([id]) => isAssetAllowed(id));
  const activeAlarms = snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset));

  if (fmt === 'CSV') {
    const header = 'site_id,revision,asset_id,name,model,point_uid,kw,rated_kw,quality,tag_seq,origin_mode';
    const rows = allowedEntries.map(([id, a]) =>
      `${bp.id},${state.rev},${id},"${a.name}","${a.model}",${a.uid},${a.kw.toFixed(2)},${a.ratedKw || 200},${getEffectiveQuality(id, snap)},${a.tagSeq},SIMULATED`
    );
    return downloadFile(`ngx-scada-${bp.id}-${ts}.csv`, '\uFEFF' + [header, ...rows].join('\r\n'), 'text/csv;charset=utf-8');
  }
  if (fmt === 'JSON') {
    const payload = JSON.stringify({
      schema: 'ngx.report.v1', generatedAt: ts, site: bp.id, rev: state.rev, mode: 'SIM ONLY · READ_ONLY',
      completeness: snap.completeness ?? state.completeness, reconciliationPct: state.reconciliationPct,
      assets: Object.fromEntries(allowedEntries), activeAlarms,
    }, null, 2);
    return downloadFile(`ngx-scada-${bp.id}-${ts}.json`, payload, 'application/json;charset=utf-8');
  }
  const html = `<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>NGX SCADA বাংলা রিপোর্ট — ${escHtml(bp.name)}</title>
    <style>body{font-family:'Nirmala UI','Noto Sans Bengali','Segoe UI',sans-serif;background:#fff;color:#111827;padding:24px;}table{border-collapse:collapse;width:100%;margin-top:12px;}th,td{border:1px solid #cbd5e1;padding:6px 8px;font-size:12px;text-align:left;}th{background:#f1f5f9;}.wm{color:#b45309;font-weight:700;}</style>
    </head><body><h1>NGX-3 SCADA · ${escHtml(bp.name)}</h1>
    <p class="wm">SIMULATED PREVIEW (origin_mode=SIMULATED · READ_ONLY)</p>
    <table><thead><tr><th>অ্যাসেট</th><th>যন্ত্রপাতি</th><th>পাওয়ার (kW)</th><th>কোয়ালিটি</th></tr></thead><tbody>
    ${allowedEntries.map(([id, a]) => `<tr><td>${escHtml(id)}</td><td>${escHtml(a.name)}</td><td>${a.kw.toFixed(1)}</td><td>${escHtml(getEffectiveQuality(id, snap))}</td></tr>`).join('')}
    </tbody></table></body></html>`;
  return downloadFile(`ngx-scada-bangla-${bp.id}-${ts}.html`, html, 'text/html;charset=utf-8');
}

function recordProjectReportReceipt(receipt) {
  const proj = getActiveClientProject?.();
  if (!proj) return;
  const cur = Array.isArray(proj.workspaceState?.reportReceipts) ? proj.workspaceState.reportReceipts : [];
  const next = [{ ...receipt, projectId: proj.id, ts: new Date().toISOString() }, ...cur].slice(0, 12);
  updateActiveProjectWorkspaceState?.({ reportReceipts: next });
}

function syncProjectSchedules() {
  const proj = getActiveClientProject?.();
  if (!proj) return;
  updateActiveProjectWorkspaceState?.({ schedules: structuredClone(state.schedules || []) });
}

async function runBackendExport(fmtKey, bp, snap, pane, ctx) {
  if (state.projectSwitchPending) {
    showToast('Project switch in progress — wait for commit before exporting.');
    return;
  }
  const billing = !!state.reportBillingMode;
  const activeProj = getActiveClientProject?.() || null;
  const projectId = state.activeProjectId || activeProj?.id || bp.id;
  const range = activeProj?.workspaceState?.trendRange || state.trendTimeRange || '1h';
  const endpointMap = {
    XLSX: 'xlsx',
    PDF_HTML: 'report.html',
    CSV: 'csv',
    JSON: 'json',
  };
  const ep = endpointMap[fmtKey] || 'xlsx';
  const url = getExportUrl(ep, { projectId, site: bp.id, billing, range, tz: 'Asia/Dhaka' });

  if (fmtKey === 'PDF_HTML') {
    state.pdfSlotsUsed = Math.min(2, state.pdfSlotsUsed + 1);
    setTimeout(() => {
      state.pdfSlotsUsed = Math.max(0, state.pdfSlotsUsed - 1);
      if (state.activeView === 'reports') renderReports(pane, ctx);
    }, 1800);
  }

  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (res.status === 409) {
      let errObj = {};
      try { errObj = await res.json(); } catch { /* ignore */ }
      state.reportBlockBanner = {
        status: 409,
        code: errObj.code || 'ORIGIN_MODE_BILLING_GATE',
        originMode: errObj.origin_mode || 'SIMULATED',
        message: errObj.error || 'Conflict (409): Utility billing export requires origin_mode=LIVE.',
        ts: new Date().toTimeString().slice(0, 8),
      };
      showToast(tr(state.lang, 'toast.billingBlocked'));
      renderReports(pane, ctx);
      return;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    state.reportBlockBanner = null;
    if (fmtKey === 'XLSX') {
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
      const fname = `ngx-scada-${projectId}-${state.rev}.xlsx`;
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      downloadFile(fname, blob, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      state.reportPreview = {
        fmt: 'XLSX (OpenXML)',
        filename: fname,
        size: buf.byteLength,
        text: `[${new Date().toTimeString().slice(0, 8)}] Real Binary OpenXML .xlsx (${buf.byteLength} B · Magic ${isZip ? 'PK\\x03\\x04 VERIFIED' : 'RAW'}) · Project ${projectId} (${state.rev}) · Range ${range} · Watermarked SIMULATED preview.`,
      };
      recordProjectReportReceipt({ format: 'XLSX', filename: fname, bytes: buf.byteLength, range, url });
      showToast(t('rep.xlsxOk', `Downloaded OpenXML .xlsx → ${fname} (${buf.byteLength} B)`, `OpenXML .xlsx ডাউনলোড হয়েছে → ${fname} (${buf.byteLength} B)`));
      renderReports(pane, ctx);
      return;
    }

    if (fmtKey === 'PDF_HTML') {
      const html = await res.text();
      const fname = `ngx-scada-bangla-${projectId}-${state.rev}.html`;
      const printWin = window.open('', '_blank', 'width=1020,height=780');
      if (printWin) {
        printWin.document.open();
        printWin.document.write(html);
        printWin.document.close();
      } else {
        downloadFile(fname, html, 'text/html;charset=utf-8');
      }
      state.reportPreview = {
        fmt: 'Bangla PDF (UTF-8 Print HTML)',
        filename: fname,
        size: html.length,
        text: `[${new Date().toTimeString().slice(0, 8)}] Opened UTF-8 Bangla Print-to-PDF HTML (${html.length} chars · Nirmala UI / Noto Sans Bengali) for ${activeProj?.name || bp.name} (${projectId} · ${range}).`,
      };
      recordProjectReportReceipt({ format: 'BANGLA_PRINT_HTML', filename: fname, bytes: html.length, range, url });
      showToast(t('rep.pdfOk', 'Opened UTF-8 Bangla Print-to-PDF HTML cleanly.', 'UTF-8 বাংলা প্রিন্ট-টু-PDF রিপোর্ট খোলা হয়েছে।'));
      renderReports(pane, ctx);
      return;
    }

    const txt = await res.text();
    const ext = fmtKey === 'CSV' ? 'csv' : 'json';
    const mime = fmtKey === 'CSV' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const fname = `ngx-scada-${projectId}-${state.rev}.${ext}`;
    downloadFile(fname, txt, mime);
    state.reportPreview = {
      fmt: fmtKey,
      filename: fname,
      size: txt.length,
      text: `[${new Date().toTimeString().slice(0, 8)}] Exported ${fmtKey} from local Node 24 server (${txt.length} B) for project ${projectId} (${range}).`,
    };
    recordProjectReportReceipt({ format: fmtKey, filename: fname, bytes: txt.length, range, url });
    showToast(`Downloaded ${fmtKey} → ${fname}`);
    renderReports(pane, ctx);
  } catch {
    if (billing) {
      state.reportBlockBanner = {
        status: 409,
        code: 'ORIGIN_MODE_BILLING_GATE',
        originMode: 'SIMULATED',
        message: 'Conflict (409): Utility billing export requires origin_mode=LIVE. Current workstation is SIMULATED (SIM ONLY · HW LOCKED).',
        ts: new Date().toTimeString().slice(0, 8),
      };
      showToast(tr(state.lang, 'toast.billingBlocked'));
      renderReports(pane, ctx);
      return;
    }
    state.reportBlockBanner = null;
    const dl = generateReportBlobFallback(fmtKey === 'PDF_HTML' ? 'HTML' : fmtKey, bp, snap);
    state.reportPreview = {
      fmt: `${fmtKey} (Offline Fallback)`,
      filename: dl.filename,
      size: dl.size,
      text: `[${new Date().toTimeString().slice(0, 8)}] Offline fallback download ${dl.filename} (${dl.size} B).`,
    };
    recordProjectReportReceipt({ format: `${fmtKey}_OFFLINE`, filename: dl.filename, bytes: dl.size, range, url });
    showToast(`Offline export → ${dl.filename}`);
    renderReports(pane, ctx);
  }
}

export function renderReports(pane, ctx) {
  const bp = getSiteBlueprint();
  const snap = getEffectiveSnapshot();
  const roUser = state.role === 'viewer';
  const ed = state.schedEditor || null;

  const blockBannerHtml = state.reportBlockBanner ? `
    <div id="repBillingBlockBanner" style="border:1px solid var(--alarm-crit-border);background:var(--alarm-crit-bg);color:var(--alarm-crit);padding:9px 12px;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
      <div>
        <strong class="num">[HTTP ${escHtml(state.reportBlockBanner.status)} · ${escHtml(state.reportBlockBanner.code)}]</strong>
        <span style="margin-left:6px;font-size:11.5px;">${escHtml(state.reportBlockBanner.message)}</span>
      </div>
      <button class="btn sm" id="repDismissBlock">${escHtml(t('rep.dismiss', 'Dismiss', 'বন্ধ'))}</button>
    </div>` : '';

  const schedFormHtml = ed ? `
    <form id="repSchedForm" style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:8px;margin:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong style="font-size:11px;color:var(--flow-cyan);">${escHtml(ed.mode === 'edit' ? t('rep.editSched', `Edit Schedule · ${ed.id}`, `শিডিউল সম্পাদনা · ${ed.id}`) : t('rep.newSched', 'New DST-Safe IANA Report Schedule', 'নতুন DST-নিরাপদ IANA রিপোর্ট শিডিউল'))}</strong>
        <button type="button" class="btn sm" id="repSchedCancel">${escHtml(tr(state.lang, 'almMod.cancel'))}</button>
      </div>
      <div style="display:grid;grid-template-columns:1.5fr 1fr;gap:6px;margin-bottom:6px;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('rep.schedName', 'Schedule Name', 'শিডিউলের নাম'))}</label>
          <input class="input" id="schedName" value="${escHtml(ed.name)}" placeholder="e.g. Shift Utility Reconciliation" style="padding:3px 6px;font-size:11px;" />
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('rep.schedFmt', 'Output Format', 'রিপোর্ট ফরম্যাট'))}</label>
          <select class="tb-select" id="schedFmt" style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;">
            ${['Bangla PDF + XLSX', 'XLSX (OpenXML)', 'Bangla PDF (Print)', 'CSV + HTML', 'JSON'].map(f => `<option value="${escHtml(f)}" ${ed.fmt === f ? 'selected' : ''}>${escHtml(f)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('rep.schedTz', 'IANA Timezone', 'IANA টাইমজোন'))}</label>
          <select class="tb-select" id="schedTz" style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;">
            ${IANA_TIMEZONES.map(tz => `<option value="${tz}" ${ed.tz === tz ? 'selected' : ''}>${tz}</option>`).join('')}
          </select>
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('rep.schedPreset', 'RRULE Recurrence Preset', 'RRULE পুনরাবৃত্তি প্রিসেট'))}</label>
          <select class="tb-select" id="schedRulePreset" style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;">
            ${RRULE_PRESETS.map(p => `<option value="${escHtml(p.val)}" ${ed.rule === p.val ? 'selected' : ''}>${escHtml(state.lang === 'bn' ? p.labelBn : p.label)}</option>`).join('')}
            <option value="custom" ${!RRULE_PRESETS.some(p => p.val === ed.rule) ? 'selected' : ''}>${escHtml(t('rep.customRrule', 'Custom RRULE', 'কাস্টম RRULE'))}</option>
          </select>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1.2fr 1fr auto;gap:6px;align-items:end;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">RRULE</label>
          <input class="input num" id="schedRule" value="${escHtml(ed.rule)}" style="padding:3px 6px;font-size:10.5px;" />
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;">${escHtml(t('rep.schedExc', 'Holiday Exceptions', 'ছুটির দিন ব্যতিক্রম'))}</label>
          <input class="input" id="schedExc" value="${escHtml(ed.exc)}" placeholder="e.g. 2027-03-26 (Independence Day)" style="padding:3px 6px;font-size:10.5px;" />
        </div>
        <button type="submit" class="btn sm ok">${escHtml(tr(state.lang, 'act.save'))}</button>
      </div>
    </form>` : '';

  pane.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>${escHtml(tr(state.lang, 'rep.title'))}</span>
          <span class="chip cyan">PDF Semaphore ${state.pdfSlotsUsed}/2</span>
          <span class="chip ${state.reportBillingMode ? 'warn' : 'ok'}">${escHtml(state.reportBillingMode ? t('rep.gateLive', 'BILLING GATE: LIVE REQ', 'বিলিং গেট: LIVE আবশ্যক') : t('rep.simWm', 'SIM PREVIEW WATERMARK', 'সিমুলেশন প্রিভিউ'))}</span>
        </div>
        <div class="view-sub">${escHtml(tr(state.lang, 'sub.reports'))}</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
        <label style="display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border:1px solid ${state.reportBillingMode ? 'var(--status-warn-border)' : 'var(--border-subtle)'};background:${state.reportBillingMode ? 'var(--status-warn-bg)' : 'var(--bg-input)'};font-size:10.5px;cursor:pointer;">
          <input type="checkbox" id="repBillingGate" ${state.reportBillingMode ? 'checked' : ''} />
          <span>${escHtml(t('rep.billingMode', 'Official Billing Mode (Requires LIVE)', 'অফিশিয়াল বিলিং মোড (LIVE আবশ্যক)'))}</span>
        </label>
        <button class="btn sm primary" data-gen-rep="XLSX">${escHtml(t('rep.btnXlsx', '⬇ XLSX (OpenXML)', '⬇ XLSX (OpenXML)'))}</button>
        <button class="btn sm ok" data-gen-rep="PDF_HTML">${escHtml(t('rep.btnPdf', '⬇ Bangla PDF (Print)', '⬇ বাংলা PDF (প্রিন্ট)'))}</button>
        <button class="btn sm" data-gen-rep="CSV">${escHtml(tr(state.lang, 'act.exportCsv'))}</button>
        <button class="btn sm" data-gen-rep="JSON">${escHtml(tr(state.lang, 'act.exportJson'))}</button>
      </div>
    </div>

    ${blockBannerHtml}

    ${state.reportPreview ? `
      <div class="panel" style="border-color:var(--flow-cyan-border);">
        <div class="panel-head"><span class="pane-title">${escHtml(t('rep.lastExport', 'Export Receipt', 'এক্সপোর্ট রিসিট'))} · ${escHtml(state.reportPreview.fmt)} (${escHtml(state.reportPreview.filename)})</span><span class="chip ok num">${state.reportPreview.size} B</span></div>
        <div class="panel-body num" style="font-size:11.5px;">${escHtml(state.reportPreview.text)}</div>
      </div>` : ''}

    ${(() => {
      const proj = getActiveClientProject?.();
      const recs = Array.isArray(proj?.workspaceState?.reportReceipts) ? proj.workspaceState.reportReceipts : [];
      if (!recs.length) return '';
      return `
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title">Project Export Receipts · ${escHtml(proj.name)}</span>
            <span class="chip cyan num">${recs.length} Saved</span>
          </div>
          <div class="panel-body" style="padding:6px;display:flex;flex-direction:column;gap:4px;">
            ${recs.slice(0, 6).map(r => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-family:var(--font-mono);font-size:10.5px;padding:4px 6px;background:var(--bg-elevated);border:1px solid var(--border-hairline);">
                <span><strong>${escHtml(r.format)}</strong> · ${escHtml(r.filename)} (${escHtml(r.range || '1h')})</span>
                <span style="color:var(--text-muted);">${r.bytes ? `${r.bytes} B · ` : ''}${escHtml(String(r.ts || '').slice(11, 19))}</span>
              </div>`).join('')}
          </div>
        </div>`;
    })()}

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(tr(state.lang, 'rep.handoverTitle'))}</span>
          <button class="btn sm primary" id="repAiHandover" ${roUser ? 'disabled title="Viewer Role — Read Only"' : ''}>${escHtml(t('rep.aiDraftHo', '✦ AI Auto-Draft Shift Handover', '✦ AI শিফট হ্যান্ডওভার ড্রাফট'))}</button>
        </div>
        <div class="panel-body">
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:8px;">
            ${state.handoverLogs.map(h => `
              <div style="border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                  <strong class="num" style="font-size:11px;color:var(--flow-cyan);">${escHtml(h.id)} · ${escHtml(h.shift)}</strong>
                  <span class="chip ${h.signed ? 'ok' : 'warn'}">${h.signed ? escHtml(tr(state.lang, 'shift.signed')) : 'DRAFT'}</span>
                </div>
                <div style="font-size:11.5px;margin-bottom:4px;">${escHtml(h.summary)}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;color:var(--text-muted);gap:6px;flex-wrap:wrap;">
                  <span>${escHtml(tr(state.lang, 'shift.outgoing'))}: ${escHtml(h.outgoing)} → ${escHtml(tr(state.lang, 'shift.incoming'))}: ${escHtml(h.incoming)}</span>
                  ${!h.signed ? `<button class="btn sm ok" data-sign-ho="${escHtml(h.id)}" ${roUser ? 'disabled' : ''}>${escHtml(tr(state.lang, 'shift.signBtn'))}</button>` : `<span class="num">${escHtml(h.ts)}</span>`}
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pane-title">${escHtml(tr(state.lang, 'rep.schedTitle'))} (${state.schedules.length})</span>
            <span class="chip warn">CONFIGURATION ONLY (LOCAL DEMO) · NO AUTOMATIC CRON EXECUTION WORKER</span>
          </div>
          <button class="btn sm primary" id="repAddSchedBtn" ${roUser ? 'disabled title="Viewer Role — Read Only"' : ''}>${escHtml(t('rep.addSched', '+ Add Schedule', '+ শিডিউল যোগ'))}</button>
        </div>
        <div style="padding:5px 8px;border-bottom:1px solid var(--border-hairline);background:var(--bg-input);font-size:10.5px;color:var(--text-secondary);">
          <strong>CONFIGURATION ONLY (LOCAL DEMO) · NO AUTOMATIC CRON EXECUTION WORKER:</strong> Schedule entries &amp; RRULE strings are saved as configuration only; no background cron worker runs automatically at due times. Click <strong>Run Now</strong> to trigger a manual export.
        </div>
        ${schedFormHtml}
        <div class="table-wrap"><table class="data-table compact">
          <thead>
            <tr>
              <th>${escHtml(t('rep.thSched', 'Schedule & TZ', 'শিডিউল ও টাইমজোন'))}</th>
              <th>${escHtml(t('rep.thFmt', 'Format', 'ফরম্যাট'))}</th>
              <th>${escHtml(t('rep.thRule', 'RRULE & Holidays', 'RRULE ও ছুটি'))}</th>
              <th>${escHtml(tr(state.lang, 'tbl.action'))}</th>
            </tr>
          </thead>
          <tbody>
            ${state.schedules.map(s => `<tr>
              <td>
                <strong>${escHtml(s.name)}</strong>
                <div class="num" style="font-size:10px;color:var(--text-muted);">${escHtml(s.id)} · <span class="chip cyan" style="height:16px;font-size:9px;padding:0 4px;">${escHtml(s.tz || 'Asia/Dhaka')}</span> · <span style="color:${s.active ? 'var(--status-ok)' : 'var(--status-warn)'};">${escHtml(s.active ? t('rep.active', 'ACTIVE', 'সক্রিয়') : t('rep.paused', 'PAUSED', 'বিরতিতে'))}</span></div>
              </td>
              <td style="font-size:10.5px;">${escHtml(s.fmt)}</td>
              <td class="num" style="font-size:9.8px;">
                <div>${escHtml(s.rule)}</div>
                <div style="color:var(--text-muted);">Exc: ${escHtml(s.exc || 'None')} · Last: ${escHtml(s.lastRun || '—')}</div>
              </td>
              <td style="white-space:nowrap;">
                <button class="btn sm" data-sched-edit="${escHtml(s.id)}" ${roUser ? 'disabled' : ''}>${escHtml(t('act.edit', 'Edit', 'সম্পাদনা'))}</button>
                <button class="btn sm ${s.active ? 'warn' : 'ok'}" data-sched-toggle="${escHtml(s.id)}" ${roUser ? 'disabled' : ''}>${s.active ? escHtml(tr(state.lang, 'act.pause')) : escHtml(tr(state.lang, 'act.resume'))}</button>
                <button class="btn sm primary" data-sched-run="${escHtml(s.id)}">${escHtml(t('rep.runNow', 'Run Now', 'এখনই চালান'))}</button>
                <button class="btn sm crit" data-sched-del="${escHtml(s.id)}" ${roUser ? 'disabled' : ''}>${escHtml(tr(state.lang, 'act.delete'))}</button>
              </td>
            </tr>`).join('') || `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:12px;">${escHtml(t('rep.noSched', 'No report schedules configured.', 'কোনো রিপোর্ট শিডিউল নেই।'))}</td></tr>`}
          </tbody>
        </table></div>
      </div>
    </div>
  `;

  pane.querySelector('#repBillingGate')?.addEventListener('change', (e) => {
    state.reportBillingMode = e.target.checked;
    if (!state.reportBillingMode) state.reportBlockBanner = null;
    renderReports(pane, ctx);
  });

  pane.querySelector('#repDismissBlock')?.addEventListener('click', () => {
    state.reportBlockBanner = null;
    renderReports(pane, ctx);
  });

  pane.querySelectorAll('[data-gen-rep]').forEach(btn => {
    btn.addEventListener('click', () => {
      runBackendExport(btn.dataset.genRep, bp, snap, pane, ctx);
    });
  });

  pane.querySelector('#repAddSchedBtn')?.addEventListener('click', () => {
    if (roUser) return;
    const nextNum = state.schedules.length + 1;
    state.schedEditor = {
      mode: 'new',
      id: `SCH-${String(nextNum).padStart(2, '0')}`,
      name: '',
      fmt: 'Bangla PDF + XLSX',
      tz: 'Asia/Dhaka',
      rule: RRULE_PRESETS[0].val,
      exc: '2027-03-26 (Independence Day)',
    };
    renderReports(pane, ctx);
    setTimeout(() => pane.querySelector('#schedName')?.focus(), 20);
  });

  pane.querySelector('#repSchedCancel')?.addEventListener('click', () => {
    state.schedEditor = null;
    renderReports(pane, ctx);
  });

  pane.querySelector('#schedRulePreset')?.addEventListener('change', (e) => {
    if (e.target.value !== 'custom') {
      const ruleInp = pane.querySelector('#schedRule');
      if (ruleInp) ruleInp.value = e.target.value;
    }
  });

  pane.querySelector('#repSchedForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (roUser) return;
    const name = (pane.querySelector('#schedName')?.value || '').trim();
    const fmt = pane.querySelector('#schedFmt')?.value || 'Bangla PDF + XLSX';
    const tz = pane.querySelector('#schedTz')?.value || 'Asia/Dhaka';
    const rule = (pane.querySelector('#schedRule')?.value || '').trim() || RRULE_PRESETS[0].val;
    const exc = (pane.querySelector('#schedExc')?.value || '').trim() || 'None';
    if (!name) {
      showToast(t('rep.schedNameReq', 'Enter a schedule name first.', 'অনুগ্রহ করে শিডিউলের নাম লিখুন।'));
      return;
    }
    if (ed?.mode === 'edit') {
      const target = state.schedules.find(x => x.id === ed.id);
      if (target) {
        Object.assign(target, { name, fmt, tz, rule, exc });
        logAudit('SCHEDULE_UPDATE', target.id, `${name} (${tz} · ${rule})`);
      }
    } else {
      const usedIds = new Set(state.schedules.map(s => String(s.id).toUpperCase()));
      let n = state.schedules.length + 1;
      while (usedIds.has(`SCH-${String(n).padStart(2, '0')}`)) n += 1;
      const id = `SCH-${String(n).padStart(2, '0')}`;
      state.schedules.unshift({ id, name, fmt, tz, rule, exc, active: true, lastRun: 'Pending' });
      logAudit('SCHEDULE_CREATE', id, `${name} (${tz} · ${rule})`);
    }
    state.schedEditor = null;
    persistCollection('report_schedules', state.schedules);
    syncProjectSchedules();
    showToast(tr(state.lang, 'toast.saved'));
    renderReports(pane, ctx);
  });

  pane.querySelectorAll('[data-sched-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (roUser) return;
      const sc = state.schedules.find(x => x.id === btn.dataset.schedEdit);
      if (!sc) return;
      state.schedEditor = { mode: 'edit', id: sc.id, name: sc.name, fmt: sc.fmt, tz: sc.tz || 'Asia/Dhaka', rule: sc.rule, exc: sc.exc || 'None' };
      renderReports(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-sched-del]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (roUser) return;
      const id = btn.dataset.schedDel;
      state.schedules = state.schedules.filter(x => x.id !== id);
      if (state.schedEditor?.id === id) state.schedEditor = null;
      persistCollection('report_schedules', state.schedules);
      syncProjectSchedules();
      logAudit('SCHEDULE_DELETE', id, 'Deleted report schedule');
      showToast(t('rep.schedDel', `Deleted schedule ${id}.`, `শিডিউল ${id} মুছে ফেলা হয়েছে।`));
      renderReports(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-sched-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (roUser) return;
      const sc = state.schedules.find(x => x.id === btn.dataset.schedToggle);
      if (!sc) return;
      sc.active = !sc.active;
      persistCollection('report_schedules', state.schedules);
      syncProjectSchedules();
      logAudit('SCHEDULE_TOGGLE', sc.id, `${sc.name} -> ${sc.active ? 'ACTIVE' : 'PAUSED'}`);
      showToast(`Schedule ${sc.id} ${sc.active ? 'RESUMED' : 'PAUSED'}.`);
      renderReports(pane, ctx);
    });
  });

  pane.querySelectorAll('[data-sched-run]').forEach(btn => {
    btn.addEventListener('click', () => {
      const sc = state.schedules.find(x => x.id === btn.dataset.schedRun);
      if (!sc) return;
      if (!roUser) {
        sc.lastRun = new Date().toTimeString().slice(0, 8);
        persistCollection('report_schedules', state.schedules);
        syncProjectSchedules();
      }
      const fmtKey = sc.fmt.includes('CSV') ? 'CSV' : sc.fmt.includes('JSON') ? 'JSON' : sc.fmt.includes('XLSX') ? 'XLSX' : 'PDF_HTML';
      logAudit('SCHEDULE_RUN_NOW', sc.id, `Executed ${sc.name} (${fmtKey})`);
      runBackendExport(fmtKey, bp, snap, pane, ctx);
    });
  });

  pane.querySelector('#repAiHandover')?.addEventListener('click', () => {
    if (roUser) return;
    const activeA = snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset)).length;
    const sopDone = Object.values(state.sopChecked).filter(Boolean).length;
    const id = 'SH-' + new Date().toISOString().slice(0, 10) + '-' + Math.floor(10 + Math.random() * 89);
    state.handoverLogs.unshift({
      id,
      shift: 'Evening Peak Shift (15:00–23:00)',
      outgoing: `${state.role.toUpperCase()} (Auto-AI Draft)`,
      incoming: 'Night Shift Lead',
      summary: `${bp.name}: Completeness ${(snap.completeness ?? state.completeness).toFixed(2)}%, WAL backlog ${snap.walBacklog ?? state.walBacklog}, active alarms ${activeA}, ${sopDone} SOP steps completed, BDT Peak MD tracked within contract. Zero PLC writes executed.`,
      signed: false,
      ts: new Date().toTimeString().slice(0, 8),
    });
    persistCollection('handover_logs', state.handoverLogs);
    logAudit('AI_SHIFT_HANDOVER_DRAFT', id, 'Synthesized shift handover entry');
    showToast(`AI synthesized Shift Handover ${id} — review and click Sign Handover.`);
    renderReports(pane, ctx);
  });

  pane.querySelectorAll('[data-sign-ho]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (roUser) return;
      const h = state.handoverLogs.find(x => x.id === btn.dataset.signHo);
      if (h) {
        h.signed = true;
        persistCollection('handover_logs', state.handoverLogs);
        logAudit('SHIFT_HANDOVER_SIGN', h.id, 'Signed outgoing/incoming handover');
        renderReports(pane, ctx);
      }
    });
  });
}
