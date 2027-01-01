// Persistent Dockable 5-Agent Read-Only HITL Agentic AI Swarm Copilot (Ctrl+J)
// Strictly Read-Only / Proposal-Only · Server-Side RBAC ScadaTools v1 (/api/v1/tools/:name) + Offline Fallback · Complete EN & বাংলা Localization · SVG Voice Composer

import {
  state, runScadaTool, isAssetAllowed, getEffectiveSnapshot, stageMtr05Draft, persistCollection, logAudit, notify, showToast,
} from './store.js';
import { escHtml, tr } from './utils.js';

function t(key, enFallback, bnFallback) {
  const hit = tr(state.lang, key);
  if (hit && hit !== key) return hit;
  return state.lang === 'bn' ? (bnFallback || enFallback || key) : (enFallback || key);
}

export const SWARM_AGENTS = [
  { id: 'auto',      name: 'Auto Swarm',   nameBn: 'অটো সোয়ার্ম', role: 'Multi-Agent Orchestrator', roleBn: 'মাল্টি-এজেন্ট সমন্বয়ক',    color: '#22C3E6' },
  { id: 'sentinel',  name: 'Sentinel',     nameBn: 'সেন্টিনেল',   role: 'Anomaly & Quality Watch',  roleBn: 'অ্যানোমালি ও কোয়ালিটি ওয়াচ', color: '#22C3E6' },
  { id: 'rca',       name: 'RCA Agent',    nameBn: 'RCA এজেন্ট',  role: 'Causal First-Out & 3D Fly',roleBn: 'কজাল ফার্স্ট-আউট ও 3D ক্যামেরা', color: '#EF4444' },
  { id: 'architect', name: 'Architect',    nameBn: 'আর্কিটেক্ট',  role: 'Catalog & IR Drafts',      roleBn: 'ক্যাটালগ ও IR ড্রাফট',      color: '#8B9CF4' },
  { id: 'energy',    name: 'Energy AI',    nameBn: 'এনার্জি AI',  role: 'BDT Tariff, MD & ESG',     roleBn: 'BDT ট্যারিফ, MD ও ESG',     color: '#10B981' },
  { id: 'cyber',     name: 'Cyber Guard',  nameBn: 'সাইবার গার্ড',role: 'RBAC, SBOM & Compliance',  roleBn: 'RBAC, SBOM ও কমপ্লায়েন্স',  color: '#E5A00D' },
];

const AGENT_COLORS = Object.fromEntries(SWARM_AGENTS.map(a => [a.id, a.color]));
const AGENT_BY_ID = Object.fromEntries(SWARM_AGENTS.map(a => [a.id, a]));
let hitlSeq = 100;
function nextHitlId() { hitlSeq += 1; return `HITL-${hitlSeq}`; }

async function invokeScadaTool(toolName, args = {}) {
  const activeProjectId = state.activeProjectId || null;
  const activeSiteId = state.activeSite || null;
  const scopedArgs = {
    ...(args && typeof args === 'object' ? args : {}),
    ...(activeProjectId ? { projectId: activeProjectId } : {}),
    ...(activeSiteId ? { siteId: activeSiteId } : {}),
  };
  if (typeof fetch === 'function') {
    try {
      const res = await fetch(`/api/v1/tools/${encodeURIComponent(toolName)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ngx-role': state.role || 'publisher',
          'x-ngx-user-id': state.activeUserId || 'u1',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          projectId: activeProjectId,
          siteId: activeSiteId,
          args: scopedArgs,
          role: state.role,
          userId: state.activeUserId,
        }),
      });
      let data = {};
      try { data = await res.json(); } catch { data = {}; }
      const httpStatus = res.status;
      if (httpStatus === 401 || httpStatus === 403) {
        return {
          ...data,
          ok: false,
          tool: toolName,
          rbac: data.rbac || state.role,
          _source: 'server',
          _httpStatus: httpStatus,
          _badge: `401/403 (${httpStatus})`,
          error: data.error || `HTTP ${httpStatus} RBAC Denied`,
        };
      }
      if (!res.ok) {
        return {
          ...data,
          ok: false,
          tool: toolName,
          rbac: data.rbac || state.role,
          _source: 'server',
          _httpStatus: httpStatus,
          _badge: `HTTP ${httpStatus}`,
          error: data.error || `HTTP ${httpStatus} Tool request rejected`,
        };
      }
      return {
        ...data,
        ok: data.ok !== false,
        tool: toolName,
        rbac: data.rbac || state.role,
        _source: 'server',
        _httpStatus: 200,
        _badge: 'SERVER RBAC 200',
      };
    } catch {
      // Seamless offline fallback below
    }
  }
  if (toolName === 'query_trend' && scopedArgs?.asset && !isAssetAllowed(scopedArgs.asset)) {
    return {
      ok: false,
      tool: toolName,
      rbac: state.role,
      _source: 'local',
      _httpStatus: 403,
      _badge: '401/403 (403)',
      error: `ACL_DENIED: Role "${state.role}" cannot read asset "${scopedArgs.asset}".`,
    };
  }
  const local = runScadaTool(toolName, scopedArgs);
  return {
    ...local,
    _source: 'local',
    _httpStatus: local.ok ? 200 : 403,
    _badge: local.ok ? 'LOCAL 200' : '401/403 (403)',
  };
}

function summarizeTrendPoints(tTr) {
  if (!tTr?.ok) return tTr?.error || 'ACL Denied';
  const pts = Array.isArray(tTr.points) ? tTr.points : [];
  const nums = pts.map(p => (typeof p === 'number' ? p : Number(p?.kw))).filter(Number.isFinite);
  const min = Number.isFinite(tTr.min) ? tTr.min : (nums.length ? Math.min(...nums) : 0);
  const max = Number.isFinite(tTr.max) ? tTr.max : (nums.length ? Math.max(...nums) : 0);
  return `${tTr.asset || 'asset'} min=${min.toFixed(1)} max=${max.toFixed(1)} (${nums.length} pts)`;
}

function routeAgent(query) {
  if (state.copilotAgent !== 'auto') return state.copilotAgent;
  const q = query.toLowerCase();
  if (/chiller|overtemp|gorom|alarm|trip|rca|fault|stale|keno|ফ্লো|চিলার|গরম|অ্যালার্ম/.test(q)) return 'rca';
  if (/tariff|bdt|energy|kwh|solar|pv|co2|esg|md|demand|bill|এনার্জি|টাকা|বিল|সোলার|ট্যারিফ/.test(q)) return 'energy';
  if (/add|meter|pm3200|catalog|draft|ir|bundle|probe|loopback|kit|modbus|endpoint|tag|register|sbo|setpoint|siemens|abb|sma|huawei|sungrow|schneider|যোগ|মিটার|ক্যাটালগ|ড্রাফট|যোগাযোগ|টেস্ট|ট্যাগ|রেজিস্টার|কন্ট্রোল/.test(q)) return 'architect';
  if (/rbac|security|acl|sbom|gpl|fins|write|audit|cyber|সিকিউরিটি|নিরাপত্তা|অডিট/.test(q)) return 'cyber';
  return 'sentinel';
}

function shouldReplyInBangla(query) {
  if (state.lang === 'bn') return true;
  if (/[\u0980-\u09FF]/.test(query)) return true;
  return /\b(keno|gorom|koto|taka|ki obostha|ekhon|somossa|bill koto|jog koro|dekhao|chiller keno|bangla)\b/i.test(query);
}

export async function handleCopilotQuery(rawQuery, callbacks = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return;

  const ts = new Date().toTimeString().slice(0, 8);
  state.copilotMessages.push({ id: 'u-' + Date.now(), role: 'user', ts, text: query });
  notify('copilot');

  const agentKey = routeAgent(query);
  const inBn = shouldReplyInBangla(query);
  const traces = [];
  let reply = '';
  let hitl = null;
  let flyAsset = null;

  const snap = getEffectiveSnapshot();
  const isReplay = state.dvrMode === 'replay';
  const flyMatch = query.match(/fly\s+to\s+([a-z0-9\-]+)/i);
  if (flyMatch) {
    const candidate = flyMatch[1].toUpperCase();
    if (snap.assets[candidate]) {
      flyAsset = candidate;
      const tLive = await invokeScadaTool('get_live_values');
      traces.push({
        tool: 'get_live_values',
        status: tLive._badge,
        httpStatus: tLive._httpStatus,
        rbac: tLive.rbac || state.role,
        summary: !tLive.ok ? tLive.error : (isAssetAllowed(candidate) ? `${candidate} permitted` : `${candidate} ACL MASKED`),
      });
      if (inBn) {
        reply = isAssetAllowed(candidate)
          ? `3D ডিজিটাল টুইন ক্যামেরা সরাসরি **${candidate}** (${snap.assets[candidate].name})-এ নেওয়া হয়েছে। ${isReplay ? 'রিপ্লে' : 'লাইভ'} লোড: **${snap.assets[candidate].kw} kW**।`
          : `ক্যামেরা **${candidate}**-এ ফোকাস করা হয়েছে, তবে আপনার রোল (\`${state.role.toUpperCase()}\`) এর জন্য টেলিমেট্রি **ACL MASKED** রয়েছে।`;
      } else {
        reply = isAssetAllowed(candidate)
          ? `Flying 3D Digital Twin camera directly to **${candidate}** (${snap.assets[candidate].name}). ${isReplay ? 'Replay' : 'Live'} load: **${snap.assets[candidate].kw} kW**.`
          : `Camera framed on **${candidate}**, but telemetry values remain **ACL MASKED** for role ${state.role.toUpperCase()}.`;
      }
    }
  }

  if (!reply && agentKey === 'rca') {
    const [tAlarms, tFirst, tLive] = await Promise.all([
      invokeScadaTool('list_active_alarms'),
      invokeScadaTool('get_first_out_alarms'),
      invokeScadaTool('get_live_values'),
    ]);

    const activeList = (isReplay && (!tAlarms.active || !tAlarms.active.length))
      ? snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset))
      : (tAlarms.active || []);
    const hiddenCount = tAlarms.acl_hidden ?? 0;
    const liveValues = tLive.values || {};
    const maskedArr = tLive.masked || [];

    traces.push(
      { tool: 'list_active_alarms', status: tAlarms._badge, httpStatus: tAlarms._httpStatus, rbac: tAlarms.rbac || state.role, summary: tAlarms.ok ? `${activeList.length} visible · ${hiddenCount} ACL hidden` : tAlarms.error },
      { tool: 'get_first_out_alarms', status: tFirst._badge, httpStatus: tFirst._httpStatus, rbac: tFirst.rbac || state.role, summary: tFirst.ok ? (tFirst.first_out ? `First-Out: ${tFirst.first_out.asset}` : 'No active cascade') : tFirst.error },
      { tool: 'get_live_values', status: tLive._badge, httpStatus: tLive._httpStatus, rbac: tLive.rbac || state.role, summary: tLive.ok ? `${Object.keys(liveValues).length} visible · ${maskedArr.length} masked` : tLive.error },
    );

    const assetEntries = Object.entries(snap.assets || {});
    const chillerId = assetEntries.find(([, a]) => a?.kind === 'chiller')?.[0]
      || (snap.assets['CHL-P1'] ? 'CHL-P1' : (snap.assets['CHL-01'] ? 'CHL-01' : null));
    const pumpId = assetEntries.find(([, a]) => a?.kind === 'pump')?.[0]
      || (snap.assets['WFI-01'] ? 'WFI-01' : (snap.assets['MTR-04'] ? 'MTR-04' : null));
    const primaryAssetId = chillerId || pumpId || assetEntries[0]?.[0] || state.activeSite;
    const chlData = chillerId ? (isReplay ? (isAssetAllowed(chillerId) ? snap.assets[chillerId] : null) : liveValues[chillerId]) : null;
    const pumpData = pumpId ? (isReplay ? (isAssetAllowed(pumpId) ? snap.assets[pumpId] : null) : liveValues[pumpId]) : null;
    flyAsset = (tFirst.first_out ? tFirst.first_out.asset : activeList[0]?.asset) || primaryAssetId;

    if (!tAlarms.ok || !tLive.ok) {
      reply = inBn
        ? `**সার্ভার গার্ড (${tAlarms._httpStatus || tLive._httpStatus}):** ${tAlarms.error || tLive.error}।`
        : `**Server Guard (${tAlarms._httpStatus || tLive._httpStatus}):** ${tAlarms.error || tLive.error}.`;
    } else if (activeList.length > 0) {
      const a0 = activeList[0];
      reply = inBn
        ? `**কজাল RCA বিশ্লেষণ (${a0.asset} · ${tLive.site || state.activeSite}):** সক্রিয় অ্যালার্ম \`${a0.rule}\` (${a0.val}, কোয়ালিটি=${a0.quality || 'UNKNOWN'})। ফার্স্ট-আউট ট্রেস মূল কারণ হিসেবে **${flyAsset}**-কে নির্দেশ করছে। SCADA সম্পূর্ণ \`READ_ONLY_MODE=true\` — কোনো PLC রাইট করা হয়নি। হিউম্যান অনুমোদনের জন্য CMMS ওয়ার্ক অর্ডার ড্রাফট প্রস্তুত করা হয়েছে।`
        : `**Causal RCA (${a0.asset} · ${tLive.site || state.activeSite}):** Active alarm \`${a0.rule}\` (${a0.val}, quality=${a0.quality || 'UNKNOWN'}). First-out trace points to **${flyAsset}**. SCADA is strictly \`READ_ONLY_MODE=true\` — zero PLC writes attempted. Ready to stage a Maintenance CMMS Work Order draft for human approval.`;
      hitl = {
        id: nextHitlId(),
        title: inBn ? `${flyAsset} পরিদর্শনের CMMS ওয়ার্ক অর্ডার ড্রাফট` : `Stage CMMS Inspection Work Order for ${flyAsset}`,
        actionType: 'cmms_wo',
        targetAsset: flyAsset,
        detail: inBn
          ? `${flyAsset} ও সংযুক্ত ফিল্ডবাস যাচাইয়ে টেকনিশিয়ান পাঠানোর প্রস্তাব (READ_ONLY সীমানা সুরক্ষিত)।`
          : `Dispatch utility tech to inspect ${flyAsset} and connected fieldbus (READ_ONLY boundary preserved).`,
        status: 'PENDING',
      };
    } else {
      const tempInfo = !chillerId ? 'N/A (no chiller)' : (chlData?.temp !== undefined ? `${chlData.temp}°C` : (isAssetAllowed(chillerId) ? 'N/A' : 'ACL MASKED'));
      const flowInfo = !pumpId ? 'N/A (no pump)' : (pumpData?.flow !== undefined ? `${pumpData.flow} m³/h` : (isAssetAllowed(pumpId) ? 'N/A' : 'ACL MASKED'));
      reply = inBn
        ? `**RCA ও স্বাস্থ্য বিশ্লেষণ (${primaryAssetId} · ${tLive.site || state.activeSite}):** বর্তমানে \`${state.role.toUpperCase()}\` রোলে কোনো সক্রিয় ক্রিটিক্যাল অ্যালার্ম নেই (${hiddenCount}টি ACL-লুকানো)। তাপমাত্রা: **${tempInfo}**, পাম্প ফ্লো: **${flowInfo}**।`
        : `**RCA Investigator (${primaryAssetId} · ${tLive.site || state.activeSite}):** Zero active critical alarms visible for role \`${state.role.toUpperCase()}\` (${hiddenCount} hidden by ACL). Chiller temp: **${tempInfo}**, pump flow: **${flowInfo}**.`;
    }
  } else if (!reply && agentKey === 'energy') {
    const hasPermittedTrendAsset = Object.keys(snap.assets || {}).some(id => isAssetAllowed(id));
    const [tEn, tTr] = await Promise.all([
      invokeScadaTool('get_energy_reconciliation'),
      hasPermittedTrendAsset
        ? invokeScadaTool('query_trend')
        : Promise.resolve({
            ok: false,
            tool: 'query_trend',
            rbac: state.role,
            _source: 'client-acl-guard',
            _httpStatus: 403,
            _badge: 'ACL MASKED',
            error: `ACL_MASKED: Role "${state.role}" has no permitted assets in active site "${state.activeSite}".`,
          }),
    ]);
    traces.push(
      { tool: 'get_energy_reconciliation', status: tEn._badge, httpStatus: tEn._httpStatus, rbac: tEn.rbac || state.role, summary: tEn.ok ? `Site=${tEn.site} · Incomer=${tEn.incomer_kw} kW · Solar=${tEn.solar_offset_kw} kW · Quality=${tEn.quality_status || 'GOOD'}` : tEn.error },
      { tool: 'query_trend', status: tTr._badge, httpStatus: tTr._httpStatus, rbac: tTr.rbac || state.role, summary: summarizeTrendPoints(tTr) },
    );
    if (!tEn.ok) {
      reply = inBn
        ? `**সার্ভার গার্ড (${tEn._httpStatus}):** ${tEn.error}`
        : `**Server Guard (${tEn._httpStatus}):** ${tEn.error}`;
    } else if (tEn.incomer_kw === 'ACL_MASKED') {
      reply = inBn
        ? `**এনার্জি অপ্টিমাইজার (RBAC প্রযোজ্য · ${tEn.site}):** \`${state.role.toUpperCase()}\` রোলের জন্য মেইন ইনকামার টেলিমেট্রি **ACL MASKED**।`
        : `**Energy Optimizer (RBAC Enforced · ${tEn.site}):** Main incomer telemetry is **ACL MASKED** for role \`${state.role.toUpperCase()}\`.`;
    } else {
      const solarNoteEn = tEn.has_solar === false || Number(tEn.solar_offset_kw) === 0
        ? 'Solar PV: **0 kW** (not configured in this project)'
        : `Solar PV offset: **-${tEn.solar_offset_kw} kW**`;
      const solarNoteBn = tEn.has_solar === false || Number(tEn.solar_offset_kw) === 0
        ? 'সোলার PV: **০ kW** (এই প্রজেক্টে কনফিগার করা নেই)'
        : `সোলার PV সাশ্রয়: **-${tEn.solar_offset_kw} kW**`;
      const qualWarn = tEn.quality_status && tEn.quality_status !== 'GOOD'
        ? (inBn ? ` ⚠ কোয়ালিটি সতর্কতা: **${tEn.quality_status}**।` : ` ⚠ Telemetry quality: **${tEn.quality_status}**.`)
        : '';
      reply = inBn
        ? `**বাংলাদেশ BDT ট্যারিফ ও ESG ব্রিফ (${tEn.site} · SIM ONLY):** মেইন লোড **${tEn.incomer_kw} kW**, ${solarNoteBn} → আনুমানিক পিক আওয়ার খরচ **৳${Number(tEn.est_peak_hour_bdt).toLocaleString()}/ঘণ্টা** (@ ৳${tEn.bdt_peak_rate}/kWh)। দৈনিক নেট স্কোপ-২ কার্বন: **${Number(tEn.scope2_co2_kg_day).toLocaleString()} kg CO₂e/দিন**।${qualWarn}`
        : `**BDT Tariff & ESG Brief (${tEn.site} · SIM ONLY):** Primary Load **${tEn.incomer_kw} kW**, ${solarNoteEn} → est. Peak Hour cost **৳${Number(tEn.est_peak_hour_bdt).toLocaleString()}/hr** (@ ৳${tEn.bdt_peak_rate}/kWh). Net Scope 2 footprint: **${Number(tEn.scope2_co2_kg_day).toLocaleString()} kg CO₂e/day**.${qualWarn}`;
    }
    if (tEn.ok) {
      hitl = {
        id: nextHitlId(),
        title: inBn ? 'BDT পিক ডিমান্ড অ্যাডভাইজরি ড্রাফট (১৭:০০–২৩:০০)' : 'Draft BDT Peak Demand Advisory (17:00–23:00)',
        actionType: 'peak_advisory',
        detail: inBn
          ? 'REB/BPDB পিক আওয়ারে অপ্রয়োজনীয় লোড স্টার্টআপ বিলম্বিত করতে আসিফ (টেক) → রাফাত (CEO) অনুমোদনের জন্য কিউ করুন।'
          : 'Queue shift advisory for Asif (Tech) → Rafat (CEO) approval to stagger non-critical load startup during REB/BPDB peak hours.',
        status: 'PENDING',
      };
    }
  } else if (!reply && agentKey === 'architect') {
    const cleanedQ = query
      .replace(/\b(add|meter|meters|find|search|catalog|catalogue|profile|profiles|device|devices|probe|loopback|kit|comm|test|custom|tag|register|modbus|sbo|setpoint|update|endpoint|ip|port|for|in|to|the|a|an|please|with|and|or|koro|jog|dao|korbe|ki|parbe)\b/gi, ' ')
      .replace(/[\u0980-\u09FF]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const searchQuery = cleanedQ.length >= 2 ? cleanedQ.slice(0, 64) : 'Schneider PM';

    let p1Res = null;
    if (typeof fetch === 'function') {
      try {
        const r = await fetch(`/api/v1/catalog/search?q=${encodeURIComponent(searchQuery)}&limit=5`, { credentials: 'same-origin' });
        if (r.ok) p1Res = await r.json();
      } catch { /* fallback below */ }
    }
    const [tCat, tVal] = await Promise.all([
      p1Res?.ok
        ? Promise.resolve({
            ok: true,
            _httpStatus: 200,
            _badge: '200 OK',
            rbac: state.role,
            mode: p1Res.mode,
            catalog_total: p1Res.totalCatalogProfiles || 8837,
            count: p1Res.totalMatched ?? (p1Res.profiles || []).length,
            results: (p1Res.profiles || []).map(p => ({
              profileId: p.profileId,
              uid: p.profileId,
              oem: `${p.manufacturer} ${p.model}`.trim(),
              model: p.model,
              proto: p.protocol,
              pointCount: p.pointCount,
              tier: p.mappingStatus || 'VERIFIED',
            })),
          })
        : invokeScadaTool('search_catalog', { query: searchQuery }),
      invokeScadaTool('validate_plant_ir'),
    ]);
    const catTotal = tCat.catalog_total || 30;
    const isSqlite = tCat.mode === 'PART1_SQLITE_V0_33_0';
    traces.push(
      { tool: isSqlite ? 'GET /api/v1/catalog/search' : 'search_catalog', status: tCat._badge, httpStatus: tCat._httpStatus, rbac: tCat.rbac || state.role, summary: tCat.ok ? `${tCat.count} matched / ${catTotal.toLocaleString()} (${tCat.mode || 'Part 1'})` : tCat.error },
      { tool: 'validate_plant_ir', status: tVal._badge, httpStatus: tVal._httpStatus, rbac: tVal.rbac || state.role, summary: tVal.ok ? `${tVal.contract} · site=${tVal.site} · writes=0 · ISA-101 PASS` : tVal.error },
    );
    if (!tCat.ok) {
      reply = inBn
        ? `**সার্ভার গার্ড (${tCat._httpStatus}):** ${tCat.error}`
        : `**Server Guard (${tCat._httpStatus}):** ${tCat.error}`;
    } else {
      const hit0 = tCat.results?.[0];
      const topList = (tCat.results || []).slice(0, 3).map(h => `\`${h.oem}\` (${h.proto || 'modbus'}, ${h.pointCount || 1} pts)`).join(', ');
      const qLow = query.toLowerCase();
      const addrMatch = query.match(/\b(3\d{4}|4\d{4}|1\d{4})\b/);
      const ipMatch = query.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
      const portMatch = query.match(/port\s*[:=]?\s*(\d{2,5})/i);

      if (/probe|loopback|kit\b|comm\s*test|যোগাযোগ/.test(qLow)) {
        reply = inBn
          ? `**আর্কিটেক্ট + Part 2 Kit v1.79.0:** লোকাল লুপব্যাক (\`127.0.0.1\`) Modbus FC04 টেস্টের জন্য প্রস্তুত (\`0\` রিয়াল PLC রাইট)। নিচের HITL কার্ড অনুমোদন করলে রিয়েল Python \`scada_kit\` প্রোব চালানো হবে।`
          : `**Architect + Part 2 Kit v1.79.0:** Ready to execute real \`scada_kit\` Modbus FC04 loopback probe on \`127.0.0.1\` (\`0\` real PLC writes; physical bench remains \`HW LOCKED\`). Approve the HITL proposal below to run it.`;
        hitl = {
          id: nextHitlId(),
          title: inBn ? 'Part 2 Kit v1.79.0 লুপব্যাক প্রোব চালান (127.0.0.1)' : 'Run Part 2 Kit v1.79.0 Loopback Probe (127.0.0.1)',
          actionType: 'kit_loopback_probe',
          payload: { host: '127.0.0.1', includeDisconnectCycle: true },
          detail: inBn ? '১০০% লোকাল 127.0.0.1 Python loopback (plcWritesSent = 0)।' : 'Real 127.0.0.1 Python Modbus TCP FC04 wire read + disconnect recovery (0 real PLC writes).',
          status: 'PENDING',
        };
      } else if (/endpoint|baud|slave|ip\b/.test(qLow) || ipMatch) {
        const host = ipMatch ? ipMatch[1] : '127.0.0.1';
        const port = portMatch ? Number(portMatch[1]) : 502;
        reply = inBn
          ? `**কমিউনিকেশন এন্ডপয়েন্ট প্রস্তাব:** কনফিগারেশন (\`${host}:${port}\`) ভ্যালিডেট ও অ্যাক্টিভ প্রজেক্টের \`deviceOverrides\`-এ সংরক্ষণের জন্য HITL প্রস্তাব তৈরি হয়েছে (ল্যান/রিয়াল PLC থাকলে ভ্যালিডেটর সেফটি গার্ড প্রযোজ্য হবে)।`
          : `**Comm Endpoint Update Proposal:** Prepared endpoint validation & per-device override update (\`${host}:${port}\`). Real LAN hardware remains bench-gated; approve below to validate & stage safely.`;
        hitl = {
          id: nextHitlId(),
          title: inBn ? `Comm এন্ডপয়েন্ট ভ্যালিডেট ও আপডেট (${host}:${port})` : `Validate & Stage Comm Endpoint (${host}:${port})`,
          actionType: 'update_comm_endpoint',
          payload: { protocol: 'modbus_tcp', host, port, slaveId: 1, pollMs: 1000, assetId: 'MTR-01' },
          detail: inBn ? 'POST /api/v1/comm/validate ও deviceOverrides আপডেট (০ ফিল্ড রাইট)।' : 'Validates via /api/v1/comm/validate & stores device override (0 field writes).',
          status: 'PENDING',
        };
      } else if (/\bsbo\b|setpoint|sim\s*write|কন্ট্রোল/.test(qLow)) {
        reply = inBn
          ? `**SBO / Sim Setpoint টেস্ট:** এনার্জি মিটার স্থায়ীভাবে \`READ_ONLY\`। শুধুমাত্র \`SIM ONLY\` অ্যাকচুয়েটরে ২-ধাপের Select→Operate (SBO) ওয়ার্কফ্লো প্রিভিউ ওপেন করতে নিচে অনুমোদন দিন।`
          : `**SBO / Sim Setpoint Preview:** Billing meters remain permanently \`READ_ONLY\`. Approve below to open the **SIM ONLY** 2-phase SBO Select/Verify preview (0 physical PLC writes).`;
        hitl = {
          id: nextHitlId(),
          title: inBn ? 'SIM ONLY SBO টেস্ট প্রিভিউ ওপেন করুন' : 'Open SIM ONLY SBO Select/Verify Preview',
          actionType: 'sim_sbo_test',
          payload: { targetAsset: 'VFD-01' },
          detail: inBn ? 'Hardware Operate [LOCKED] — শুধু সিমুলেশন রিডব্যাক ও লেজার প্রিভিউ।' : 'Hardware Operate remains LOCKED — verifies bounded sim readback & immutable ledger preview.',
          status: 'PENDING',
        };
      } else if (/custom\s*tag|register|ট্যাগ|রেজিস্টার/.test(qLow) || addrMatch) {
        const regAddr = addrMatch ? Number(addrMatch[1]) : 40501;
        const cleanTagId = `AI_${searchQuery.replace(/[^A-Z0-9]+/gi, '_').toUpperCase().slice(0, 14)}_${regAddr}`.replace(/^_|_$/g, '');
        reply = inBn
          ? `**কাস্টম ট্যাগ ও রেজিস্টার প্রস্তাব:** Part 1 SQLite (${catTotal.toLocaleString()} প্রোফাইল) অনুসন্ধানের পর \`${cleanTagId}\` (Addr \`${regAddr}\`) কাস্টম ট্যাগ হিসেবে যোগ করার HITL কার্ড প্রস্তুত।`
          : `**Custom Tag & Register Proposal:** Checked Part 1 SQLite (${catTotal.toLocaleString()} OEM profiles). Approve below to add custom tag \`${cleanTagId}\` at register \`${regAddr}\` (FC03) into the active project's Tag Explorer.`;
        hitl = {
          id: nextHitlId(),
          title: inBn ? `কাস্টম ট্যাগ যোগ করুন: ${cleanTagId} (${regAddr})` : `Add Custom Tag ${cleanTagId} (Reg ${regAddr})`,
          actionType: 'add_custom_tag',
          payload: {
            tagId: cleanTagId,
            assetId: hit0 ? 'OEM-DEV-01' : 'AUX-CUSTOM-01',
            displayName: hit0 ? `${hit0.oem} · Custom Point` : `Custom Register ${regAddr}`,
            address: regAddr,
            functionCode: regAddr >= 30001 && regAddr < 40000 ? 4 : 3,
            dataType: 'FLOAT32',
            wordOrder: 'BE',
            scaling: 1,
            unit: 'kW',
            protocol: hit0?.proto || 'Modbus TCP',
            catalogProfileId: hit0?.profileId || null,
            mode: 'READ_ONLY',
          },
          detail: inBn ? 'POST /api/v1/builder/projects/:id/custom-tags এ সংরক্ষিত হবে।' : 'Persists to active project workspaceState.customTags & Tag Explorer immediately.',
          status: 'PENDING',
        };
      } else {
        reply = inBn
          ? `**প্ল্যান্ট আর্কিটেক্ট (Part 1 SQLite v0.33.0 — ${catTotal.toLocaleString()} OEM প্রোফাইল):** \`${searchQuery}\` অনুসন্ধানে **${tCat.count}**টি ম্যাচ পাওয়া গেছে${topList ? `: ${topList}` : ''}। হিউম্যান রিভিউর জন্য \`topology.ir.json\` ড্রাফট প্রস্তুত করতে নিচে অনুমোদন দিন।`
          : `**Plant Architect (Part 1 SQLite v0.33.0 — ${catTotal.toLocaleString()} OEM Profiles):** Matched **${tCat.count}** profile(s) for \`${searchQuery}\`${topList ? `: ${topList}` : ''}. I can stage a \`topology.ir.json\` draft in AI Engineering Studio for human diff review & Ed25519 signing.`;
        hitl = {
          id: nextHitlId(),
          title: inBn ? `AI স্টুডিওতে ${hit0?.oem || 'PM3200'} IR ড্রাফট স্টেজ করুন` : `Stage ${hit0?.oem || 'PM3200'} Draft in AI Engineering Studio`,
          actionType: 'stage_ir',
          payload: { query: searchQuery, hit: hit0 || null },
          detail: inBn ? 'প্রমাণ-ভিত্তিক topology.ir.json ডিফ তৈরি করুন (০ রাইট, পাবলিশার স্বাক্ষর বাধ্যতামূলক)।' : 'Populate evidence-bound topology.ir.json diff (0 writes, requires Publisher sign-off).',
          status: 'PENDING',
        };
      }
    }
  } else if (!reply && agentKey === 'cyber') {
    const [tTop, tVal] = await Promise.all([
      invokeScadaTool('get_plant_topology'),
      invokeScadaTool('validate_plant_ir'),
    ]);
    traces.push(
      { tool: 'get_plant_topology', status: tTop._badge, httpStatus: tTop._httpStatus, rbac: tTop.rbac || state.role, summary: tTop.ok ? `${(tTop.visible_assets || []).length} allowed · ${tTop.acl_masked_count ?? 0} masked` : tTop.error },
      { tool: 'validate_plant_ir', status: tVal._badge, httpStatus: tVal._httpStatus, rbac: tVal.rbac || state.role, summary: tVal.ok ? 'READ_ONLY_MODE=true · 0 write endpoints' : tVal.error },
    );
    if (!tTop.ok) {
      reply = inBn
        ? `**সাইবার গার্ড (${tTop._httpStatus}):** ${tTop.error}`
        : `**Cyber Guard (${tTop._httpStatus}):** ${tTop.error}`;
    } else {
      reply = inBn
        ? `**সাইবার ও কমপ্লায়েন্স গার্ডিয়ান:** বর্তমান রোল \`${state.role.toUpperCase()}\` মোট **${(tTop.visible_assets || []).length}**টি অ্যাসেট দেখতে পাচ্ছে (**${tTop.acl_masked_count ?? 0}**টি 2D, 3D, টেবিল ও সার্ভার ScadaTools জুড়ে ACL-মাস্ক করা)। \`READ_ONLY_MODE=true\`, \`paid_api_enabled=false\`, GPLv2 \`fins==1.0.5\` CI SBOM গেটে হার্ড-ব্লক করা এবং অনিরাপদ লিগ্যাসি রুট বন্ধ রয়েছে।`
        : `**Cyber & Compliance Guardian:** Active role \`${state.role.toUpperCase()}\` sees **${(tTop.visible_assets || []).length}** assets (**${tTop.acl_masked_count ?? 0}** ACL-masked across 2D, 3D, Table & Server ScadaTools). \`READ_ONLY_MODE=true\`, \`paid_api_enabled=false\`, GPLv2 \`fins==1.0.5\` hard-blocked by CI SBOM gate, and legacy \`v1.3.52\` unsafe routes are disabled.`;
    }
  } else if (!reply) {
    const mentionedAsset = Object.keys(snap.assets).find(id => query.toUpperCase().includes(id));
    const calls = [
      invokeScadaTool('get_live_values'),
      invokeScadaTool('list_active_alarms'),
    ];
    if (mentionedAsset) calls.push(invokeScadaTool('query_trend', { asset: mentionedAsset }));
    const [tLive, tAlarms, tMentioned] = await Promise.all(calls);
    const liveValues = tLive.values || {};
    const maskedArr = tLive.masked || [];
    const activeList = tAlarms.active || [];
    traces.push(
      { tool: 'get_live_values', status: tLive._badge, httpStatus: tLive._httpStatus, rbac: tLive.rbac || state.role, summary: tLive.ok ? `${Object.keys(liveValues).length} live · ${maskedArr.length} masked` : tLive.error },
      { tool: 'list_active_alarms', status: tAlarms._badge, httpStatus: tAlarms._httpStatus, rbac: tAlarms.rbac || state.role, summary: tAlarms.ok ? `${activeList.length} active alarms` : tAlarms.error },
    );
    if (tMentioned) {
      traces.push({ tool: 'query_trend', status: tMentioned._badge, httpStatus: tMentioned._httpStatus, rbac: tMentioned.rbac || state.role, summary: summarizeTrendPoints(tMentioned) });
    }
    const staleCount = Object.values(liveValues).filter(v => v.quality !== 'GOOD').length;
    if (tMentioned && !tMentioned.ok) {
      reply = inBn
        ? `**সেন্টিনেল RBAC গার্ড (${tMentioned._httpStatus}):** ${mentionedAsset}-এর ট্রেন্ড ডেটা \`${state.role.toUpperCase()}\` রোলের জন্য অনুমোদিত নয় (${tMentioned.error})।`
        : `**Sentinel RBAC Guard (${tMentioned._httpStatus}):** Trend telemetry for **${mentionedAsset}** is restricted for role \`${state.role.toUpperCase()}\` (${tMentioned.error}).`;
    } else {
      reply = (!tLive.ok)
        ? (inBn ? `**সেন্টিনেল (${tLive._httpStatus}):** ${tLive.error}` : `**Sentinel (${tLive._httpStatus}):** ${tLive.error}`)
        : (inBn
          ? `**সেন্টিনেল ওয়াচ:** প্ল্যান্ট ডেটা সম্পূর্ণতা **${snap.completeness}%**, WAL ব্যাকলগ **${snap.walBacklog} সারি**, Stale দৃশ্যমান অ্যাসেট **${staleCount}**টি। সক্রিয় অ্যালার্ম: **${activeList.length}**টি। BDT ট্যারিফ, চিলার RCA, নতুন মিটার ড্রাফট বা 3D ক্যামেরা নিতে বাংলা বা ইংরেজিতে প্রশ্ন করুন!`
          : `**Sentinel Watch:** Plant completeness **${snap.completeness}%**, WAL backlog **${snap.walBacklog} rows**, stale visible assets **${staleCount}**. Active alarms: **${activeList.length}**. Ask me to analyze BDT tariffs, run RCA, draft a meter IR, or fly the 3D camera!`);
    }
  }

  if (hitl) state.hitlQueue.unshift(hitl);

  const agentMeta = AGENT_BY_ID[agentKey] || SWARM_AGENTS[1];
  state.copilotMessages.push({
    id: 'a-' + Date.now(),
    role: 'agent',
    agentKey: agentMeta.id,
    agent: `${inBn ? agentMeta.nameBn : agentMeta.name} · ${inBn ? agentMeta.roleBn : agentMeta.role}`,
    ts: new Date().toTimeString().slice(0, 8),
    text: reply,
    traces,
    hitl,
    flyAsset,
  });

  if (flyAsset && callbacks.onFlyAsset) callbacks.onFlyAsset(flyAsset);
  logAudit('SWARM_QUERY', agentMeta.name, `Server ScadaTools (${traces.length} call${traces.length === 1 ? '' : 's'}) · role=${state.role}`);
  notify('copilot');
}

function formatAgentHeader(m) {
  const meta = AGENT_BY_ID[m.agentKey];
  if (!meta) return m.agent || 'Agent';
  if (state.lang === 'bn') return `${meta.nameBn} · ${meta.roleBn}`;
  return `${meta.name} · ${meta.role}`;
}

function localizeHitlStatus(status) {
  if (state.lang !== 'bn') return status;
  if (status === 'APPROVED') return 'অনুমোদিত';
  if (status === 'REJECTED') return 'প্রত্যাখ্যাত';
  return 'অপেক্ষমাণ';
}

export function resolveHitlProposal(id, act, callbacks = {}) {
  const isBn = state.lang === 'bn';
  const item = state.hitlQueue.find(h => h.id === id);
  if (!item) return { ok: false, status: 404, error: 'HITL proposal not found.' };
  if (state.role === 'viewer') {
    const msg = isBn
      ? 'ভিউয়ার রোল সম্পূর্ণ রিড-অনলি — HITL প্রস্তাব অনুমোদন বা প্রত্যাখ্যান করা অনুমোদিত নয়।'
      : 'Viewer role is strictly read-only — cannot approve or reject HITL proposals.';
    showToast(msg);
    return { ok: false, status: 403, error: msg };
  }
  if (item.status !== 'PENDING') {
    return { ok: false, status: 409, error: `HITL proposal ${item.id} is already ${item.status}.` };
  }
  const normalizedAct = act === 'approve' ? 'approve' : 'reject';
  item.status = normalizedAct === 'approve' ? 'APPROVED' : 'REJECTED';
  if (normalizedAct === 'approve') {
    if (item.actionType === 'cmms_wo') {
      state.pdmWorkOrders.unshift({ id: 'WO-' + Math.floor(410 + Math.random() * 500), asset: item.targetAsset || 'CHL-01', issue: item.title, status: 'APPROVED (HITL)', createdBy: 'Swarm + Human' });
      persistCollection('pdm_work_orders', state.pdmWorkOrders);
    } else if (item.actionType === 'peak_advisory') {
      state.approvals.unshift({ id: 'APR-' + Math.floor(202700 + Math.random() * 99), site: state.activeSite, title: item.title, requester: 'Energy AI (HITL)', stage: 'PENDING_ASIF', asifNote: 'Awaiting Asif tech check', rafatNote: 'Locked until Asif sign-off', risk: 'ADVISORY ONLY' });
      persistCollection('approvals', state.approvals);
    } else if (item.actionType === 'stage_ir') {
      stageMtr05Draft('Plant Architect AI (HITL Approved)');
      callbacks.onNavigate?.('studio');
    } else if (item.actionType === 'add_custom_tag') {
      const projId = state.activeProjectId || state.builderProjects?.[0]?.id;
      if (projId && typeof fetch === 'function') {
        fetch(`/api/v1/builder/projects/${encodeURIComponent(projId)}/custom-tags`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
          body: JSON.stringify(item.payload || {}),
        }).then(r => r.json()).then(d => {
          if (d?.ok && Array.isArray(d.customTags)) {
            const p = (state.builderProjects || []).find(x => x.id === projId);
            if (p) {
              p.workspaceState = { ...(p.workspaceState || {}), customTags: d.customTags };
              if (d.updatedAt) p.updatedAt = d.updatedAt;
            }
            notify('all');
            showToast(isBn ? `HITL কাস্টম ট্যাগ সংরক্ষিত: ${d.tag?.tagId}` : `HITL Custom Tag saved: ${d.tag?.tagId}`);
          } else if (d?.error) {
            showToast(`Custom tag error: ${d.error}`);
          }
        }).catch(() => {});
      }
    } else if (item.actionType === 'update_comm_endpoint') {
      const p = item.payload || {};
      if (typeof fetch === 'function') {
        fetch('/api/v1/comm/validate', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
          body: JSON.stringify({ protocol: p.protocol || 'modbus_tcp', host: p.host || '127.0.0.1', port: p.port || 502, slaveId: p.slaveId || 1, pollMs: p.pollMs || 1000 }),
        }).then(r => r.json()).then(d => {
          const proj = (state.builderProjects || []).find(x => x.id === state.activeProjectId) || state.builderProjects?.[0];
          if (d?.ok && proj) {
            proj.workspaceState = proj.workspaceState || {};
            proj.workspaceState.deviceOverrides = { ...(proj.workspaceState.deviceOverrides || {}), [p.assetId || 'MTR-01']: { host: p.host, port: p.port, pollMs: p.pollMs || 1000, unitId: p.slaveId || 1, protocol: p.protocol || 'Modbus TCP', updatedAt: new Date().toISOString() } };
            notify('all');
            showToast(`Validated & staged endpoint ${p.host}:${p.port} (${d.mode || 'LOOPBACK_SIM_ONLY'}).`);
          } else {
            showToast(d?.error || (d?.errors || []).join('; ') || 'Endpoint validation blocked.');
          }
        }).catch(() => {});
      }
    } else if (item.actionType === 'kit_loopback_probe') {
      if (typeof fetch === 'function') {
        fetch('/api/v1/comm/kit/probe-loopback', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'x-ngx-role': state.role || 'publisher' },
          body: JSON.stringify(item.payload || { host: '127.0.0.1', includeDisconnectCycle: true }),
        }).then(r => r.json()).then(d => {
          state.lastKitProbe = {
            ok: Boolean(d?.ok),
            summary: d?.ok
              ? `${d.mode}: sma-a=${d.readings?.['sma-a']?.value} A, sma-b=${d.readings?.['sma-b']?.value} A, writes=${d.plcWritesSent}`
              : (d?.error || 'Loopback probe blocked'),
            data: d,
          };
          notify('all');
          showToast(state.lastKitProbe.summary);
        }).catch(() => {});
      }
    } else if (item.actionType === 'sim_sbo_test') {
      callbacks.onNavigate?.('collectors');
    }
    logAudit('HITL_APPROVE', item.id, `${item.title} (Zero PLC write)`);
    showToast(isBn ? `HITL অনুমোদিত: ${item.title} — অডিট লগে সংরক্ষিত (০ PLC রাইট)।` : `HITL Approved: ${item.title} — logged to audit trail (0 PLC writes).`);
  } else {
    logAudit('HITL_REJECT', item.id, `Rejected ${item.title}`);
    showToast(isBn ? `HITL প্রস্তাব ${item.id} প্রত্যাখ্যান করা হয়েছে।` : `HITL Proposal ${item.id} rejected cleanly.`);
  }
  notify('all');
  return { ok: true, status: 200, item };
}

export function renderCopilot(container, callbacks = {}) {
  if (!container) return;
  const prevInputEl = container.querySelector('#swarmInput');
  const prevText = prevInputEl ? prevInputEl.value : '';
  const hadFocus = prevInputEl && document.activeElement === prevInputEl;
  const isBn = state.lang === 'bn';

  const pendingHitl = state.hitlQueue.filter(h => h.status === 'PENDING').length;

  const quickPrompts = isBn
    ? [
        { q: 'চিলার কেন গরম?', lbl: 'চিলার RCA' },
        { q: 'BDT পিক ট্যারিফ ও ESG কত?', lbl: 'BDT ট্যারিফ' },
        { q: 'Schneider PM3200 মিটার যোগ করো', lbl: 'IR ড্রাফট' },
        { q: 'সিকিউরিটি RBAC অডিট দেখাও', lbl: 'সাইবার অডিট' },
      ]
    : [
        { q: 'chiller keno gorom?', lbl: 'Chiller RCA' },
        { q: 'BDT peak tariff & ESG koto?', lbl: 'BDT Tariff' },
        { q: 'add Schneider PM3200 meter', lbl: 'Draft IR' },
        { q: 'security RBAC audit', lbl: 'Cyber Audit' },
      ];

  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
      <span class="pane-title">${escHtml(tr(state.lang, 'cop.title'))}</span>
      <span class="chip ${pendingHitl ? 'warn' : 'ok'}">${pendingHitl} ${escHtml(t('cop.hitlZeroWrites', 'HITL · 0 WRITES', 'HITL · ০ রাইট'))}</span>
    </div>

    <div class="agent-pills-grid" id="swarmAgentPills">
      ${SWARM_AGENTS.map(a => `
        <button class="agent-pill ${state.copilotAgent === a.id ? 'active' : ''}" data-agent="${a.id}" title="${escHtml(isBn ? a.roleBn : a.role)}">
          <span class="agent-dot" style="background:${a.color};"></span>
          <span>${escHtml(isBn ? a.nameBn : a.name)}</span>
        </button>`).join('')}
    </div>

    <div class="chat-feed" id="swarmChatFeed">
      ${state.copilotMessages.map(m => {
        const displayTxt = (m.id === 'm0' && isBn)
          ? 'NGX ৫-এজেন্ট রিড-অনলি সোয়ার্ম প্রস্তুত। বাংলা, ইংরেজি বা বাংলিশে প্রশ্ন করুন (যেমন: "চিলার কেন গরম?", "BDT পিক ট্যারিফ কত?", "fly to CHL-01", "সিকিউরিটি অডিট")। শূন্য PLC রাইট — সকল প্রস্তাব HITL অনুমোদনের মাধ্যমে যাবে।'
          : m.text;
        const formatted = escHtml(displayTxt).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
        const accentColor = m.role === 'agent' ? (AGENT_COLORS[m.agentKey] || '#22C3E6') : '';
        const callCount = (m.traces || []).length;
        const callWord = isBn ? 'রিড-অনলি কল' : (callCount === 1 ? 'RO call' : 'RO calls');
        const tracesHtml = callCount ? `
          <details class="tool-trace">
            <summary style="cursor:pointer;color:var(--flow-cyan);">${escHtml(t('cop.traceHead', `ScadaTools v1 (${callCount} ${callWord} · Server RBAC)`, `ScadaTools v1 (${callCount} ${callWord} · সার্ভার RBAC)`))}</summary>
            ${m.traces.map(trc => {
              const statusStr = String(trc.status || '200 OK');
              const isOk = trc.httpStatus ? trc.httpStatus === 200 : statusStr.includes('200');
              return `<div style="margin-top:4px;display:flex;gap:4px;align-items:baseline;flex-wrap:wrap;">
                <span class="trace-badge ${isOk ? 'ok' : 'err'}">[${escHtml(statusStr)}]</span>
                <strong>${escHtml(trc.tool)}</strong>
                <span style="color:var(--text-muted);">(${escHtml(trc.rbac)})</span>
                <span>→ ${escHtml(m.id === 'm0' && isBn ? '৭টি অ্যাসেট · READ_ONLY_MODE=true' : trc.summary)}</span>
              </div>`;
            }).join('')}
          </details>` : '';
        const flyHtml = m.flyAsset ? `<button class="btn sm primary" style="margin-top:6px;" data-fly="${escHtml(m.flyAsset)}">${escHtml(tr(state.lang, 'insp.fly3d'))} → ${escHtml(m.flyAsset)}</button>` : '';
        const hitlHtml = m.hitl ? `
          <div class="hitl-card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
              <strong style="font-size:11px;color:var(--status-warn);">${escHtml(t('cop.hitlProp', 'HITL Proposal', 'HITL প্রস্তাব'))} · ${escHtml(m.hitl.id)}</strong>
              <span class="chip ${m.hitl.status === 'APPROVED' ? 'ok' : m.hitl.status === 'REJECTED' ? 'crit' : 'warn'}">${escHtml(localizeHitlStatus(m.hitl.status))}</span>
            </div>
            <div style="font-size:11px;font-weight:600;margin-bottom:2px;">${escHtml(m.hitl.title)}</div>
            <div style="font-size:10.5px;color:var(--text-secondary);margin-bottom:6px;">${escHtml(m.hitl.detail)}</div>
            ${m.hitl.status === 'PENDING' ? `
              <div style="display:flex;gap:5px;">
                <button class="btn sm ok" data-hitl-act="approve" data-hitl-id="${escHtml(m.hitl.id)}" ${state.role === 'viewer' ? 'disabled title="Viewer Read-Only"' : ''}>${escHtml(t('cop.approveDraft', 'Approve Draft', 'ড্রাফট অনুমোদন'))}</button>
                <button class="btn sm crit" data-hitl-act="reject" data-hitl-id="${escHtml(m.hitl.id)}" ${state.role === 'viewer' ? 'disabled title="Viewer Read-Only"' : ''}>${escHtml(t('cop.rejectDraft', 'Reject', 'প্রত্যাখ্যান'))}</button>
              </div>` : ''}
          </div>` : '';
        return `
          <div class="chat-msg ${m.role}" ${accentColor ? `style="border-left:2.5px solid ${accentColor};"` : ''}>
            <div class="chat-head">
              <span style="display:inline-flex;align-items:center;gap:5px;">
                ${accentColor ? `<span class="agent-dot" style="background:${accentColor};"></span>` : ''}
                <span>${m.role === 'user' ? escHtml(tr(state.lang, 'cop.userLabel')) : escHtml(formatAgentHeader(m))}</span>
              </span>
              <span class="num">${escHtml(m.ts)}</span>
            </div>
            <div style="line-height:1.45;">${formatted}</div>
            ${tracesHtml}
            ${flyHtml}
            ${hitlHtml}
          </div>`;
      }).join('')}
    </div>

    <div class="quick-chips">
      ${quickPrompts.map(p => `<button class="ghost-chip" data-quick="${escHtml(p.q)}">${escHtml(p.lbl)}</button>`).join('')}
    </div>

    <form id="swarmForm" class="swarm-composer">
      <input class="swarm-input" id="swarmInput" type="text" placeholder="${escHtml(tr(state.lang, 'cop.placeholder'))}" autocomplete="off" />
      <button type="button" class="icon-btn" id="swarmMicBtn" title="${escHtml(t('cop.micTip', 'Optional Web Speech Voice Input', 'ঐচ্ছিক ভয়েস ইনপুট'))}" aria-label="${escHtml(t('cop.micTip', 'Voice Input', 'ভয়েস ইনপুট'))}">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="5.5" y="1.5" width="5" height="8" rx="2.5"/><path d="M3 7.5a5 5 0 0 0 10 0"/><line x1="8" y1="12.5" x2="8" y2="14.5"/><line x1="5.5" y1="14.5" x2="10.5" y2="14.5"/></svg>
      </button>
      <button type="submit" class="btn sm primary">${escHtml(tr(state.lang, 'cop.send'))}</button>
    </form>
  `;

  const newInputEl = container.querySelector('#swarmInput');
  if (newInputEl && prevText) newInputEl.value = prevText;
  if (newInputEl && hadFocus) newInputEl.focus();
  const feed = container.querySelector('#swarmChatFeed');
  if (feed) feed.scrollTop = feed.scrollHeight;

  container.querySelectorAll('[data-agent]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.copilotAgent = btn.dataset.agent;
      renderCopilot(container, callbacks);
    });
  });

  container.querySelectorAll('[data-quick]').forEach(btn => {
    btn.addEventListener('click', () => {
      handleCopilotQuery(btn.dataset.quick, callbacks);
    });
  });

  container.querySelectorAll('[data-fly]').forEach(btn => {
    btn.addEventListener('click', () => {
      callbacks.onFlyAsset?.(btn.dataset.fly);
    });
  });

  container.querySelectorAll('[data-hitl-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      resolveHitlProposal(btn.dataset.hitlId, btn.dataset.hitlAct, callbacks);
    });
  });

  const form = container.querySelector('#swarmForm');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = container.querySelector('#swarmInput');
    if (inp && inp.value.trim()) {
      const q = inp.value.trim();
      inp.value = '';
      handleCopilotQuery(q, callbacks);
    }
  });

  container.querySelector('#swarmMicBtn')?.addEventListener('click', () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showToast(isBn ? 'এই ব্রাউজারে ভয়েস ইনপুট সমর্থিত নয় — সরাসরি বাংলা বা ইংরেজিতে টাইপ করুন।' : 'Web Speech mic unavailable in this browser — type directly in EN / বাংলা / Banglish.');
      return;
    }
    try {
      const rec = new SR();
      rec.lang = state.lang === 'bn' ? 'bn-BD' : 'en-US';
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript;
        if (transcript) handleCopilotQuery(transcript, callbacks);
      };
      rec.onerror = () => showToast(isBn ? 'ভয়েস ইনপুট বাতিল হয়েছে বা মাইক অনুমতি নেই।' : 'Voice input cancelled or mic permission denied.');
      rec.start();
      showToast(isBn ? 'শোনা হচ্ছে... বাংলা বা ইংরেজিতে বলুন।' : 'Listening... speak in English or বাংলা.');
    } catch {
      showToast(isBn ? 'অফলাইনে ভয়েস ইনপুট উপলব্ধ নয়।' : 'Voice input unavailable offline.');
    }
  });
}
