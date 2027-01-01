// Enterprise Ask AI — Pure Vanilla JS ISA-101 Workstation UI (`modules/ask-ai/ui.js`).
// Zero frameworks, zero external deps, zero browser-storage secrets, zero hardcoded colors.
// Strictly uses CSS custom properties from /css/tokens.css & classes from /css/workstation.css
// so Dark Graphite and Daylight Light themes render crisply in Builder and Standalone Runtime.

const mountedInstances = new WeakMap();

const QUICK_PROMPTS = Object.freeze([
  'Show active alarms',
  'Plant quality audit',
  'Summarize all devices',
  'List available tags',
]);

const CONFIG_ERROR_RE = /model|provider|api key|agent settings|not configured|NOT_CONFIGURED/i;
const KNOWLEDGE_PAGE_SIZE = 50;
const MAX_RAW_JSON_PREVIEW_CHARS = 200_000;

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTimestamp(value, emptyLabel = '—') {
  if (value === null || value === undefined || value === '') return emptyLabel;
  const num = Number(value);
  const d = Number.isFinite(num) && num > 0 ? new Date(num) : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  try {
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return d.toISOString();
  }
}

function fmtTimestampOrMissing(value) {
  return fmtTimestamp(value, '— (no timestamp)');
}

function fmtShortTime(value) {
  if (value === null || value === undefined || value === '') return '';
  const num = Number(value);
  const d = Number.isFinite(num) && num > 0 ? new Date(num) : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString(undefined, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return d.toISOString().slice(5, 16);
  }
}

function fmtVal(val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(4)));
  }
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  return String(val);
}

/**
 * Strictly XSS-safe inline formatting:
 * Extracts inline `code` spans into placeholders first, escapes 100% of remaining text,
 * applies **bold** (including across inline `code` spans), then restores escaped <code> tags.
 */
function formatSafeInline(rawLine) {
  const str = String(rawLine ?? '');
  const codeSlots = [];
  const withPlaceholders = str.replace(/`([^`\n]+)`/g, (_m, codeText) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${escHtml(codeText)}</code>`);
    return `\u0000CODE_${idx}\u0000`;
  });
  const escaped = escHtml(withPlaceholders);
  const bolded = escaped.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return bolded.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx) => codeSlots[Number(idx)] || '');
}

/**
 * Render AI assistant answers with clean headings, paragraphs, bullet/numbered lists,
 * inline code, bold text, and fenced code blocks — 100% XSS-safe (NEVER raw HTML).
 */
export function formatSafeAnswerHtml(rawText) {
  const normalized = String(rawText ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '<p class="askai-muted">—</p>';

  const segments = normalized.split(/(```[\s\S]*?```)/g);
  const out = [];

  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      const inner = seg.slice(3, -3).replace(/^[a-zA-Z0-9_-]*\n/, '');
      out.push(`<pre class="askai-code-block"><code>${escHtml(inner.trimEnd())}</code></pre>`);
      continue;
    }

    const lines = seg.split('\n');
    let listType = null; // 'ul' | 'ol' | null
    let paraLines = [];

    const flushPara = () => {
      if (paraLines.length > 0) {
        out.push(`<p>${paraLines.map((l) => formatSafeInline(l)).join('<br>')}</p>`);
        paraLines = [];
      }
    };

    const closeList = () => {
      if (listType) {
        out.push(`</${listType}>`);
        listType = null;
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        closeList();
        continue;
      }

      const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);

      if (headingMatch) {
        flushPara();
        closeList();
        out.push(`<div class="askai-answer-heading">${formatSafeInline(headingMatch[1])}</div>`);
      } else if (ulMatch) {
        flushPara();
        if (listType !== 'ul') {
          closeList();
          listType = 'ul';
          out.push('<ul class="askai-answer-list">');
        }
        out.push(`<li>${formatSafeInline(ulMatch[1])}</li>`);
      } else if (olMatch) {
        flushPara();
        if (listType !== 'ol') {
          closeList();
          listType = 'ol';
          out.push('<ol class="askai-answer-list">');
        }
        out.push(`<li>${formatSafeInline(olMatch[1])}</li>`);
      } else {
        closeList();
        paraLines.push(trimmed);
      }
    }

    flushPara();
    closeList();
  }

  return out.join('') || '<p class="askai-muted">—</p>';
}

function qualityChipClass(quality, isStale = false) {
  const q = String(quality || 'UNKNOWN').trim().toUpperCase();
  if (isStale === true || q === 'STALE' || q === 'BAD' || q === 'DISCONNECTED') return 'crit';
  if (q === 'UNCERTAIN') return 'warn';
  if (q === 'GOOD') return 'ok';
  return '';
}

function alarmStateChipClass(alarmState) {
  const s = String(alarmState || '').trim().toUpperCase();
  if (s === 'UNACK_ACTIVE' || s === 'ACTIVE_UNACK' || s === 'ACTIVE') return 'crit';
  if (s === 'ACK_ACTIVE' || s === 'ACTIVE_ACK' || s === 'ACKED' || s === 'UNACK_RTN' || s === 'RTN_UNACK') return 'warn';
  if (s === 'SHELVED' || s === 'SUPPRESSED' || s === 'SUPPRESSED_BY_DESIGN' || s === 'OUT_OF_SERVICE') return 'vision';
  if (s === 'NORMAL' || s === 'CLEARED') return 'ok';
  return '';
}

function priorityChipClass(priority) {
  const p = String(priority || '').trim().toUpperCase();
  if (p === 'CRITICAL') return 'crit';
  if (p === 'HIGH') return 'warn';
  if (p === 'MEDIUM') return 'cyan';
  return '';
}

function normalizeMessageRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const redacted = raw.redacted === true;
  const evidence = redacted
    ? []
    : Array.isArray(raw.evidence)
      ? raw.evidence
      : Array.isArray(raw.evidenceJson)
        ? raw.evidenceJson
        : [];
  const scope =
    raw.allowedScopeJson && typeof raw.allowedScopeJson === 'object'
      ? raw.allowedScopeJson
      : {};
  const operation = raw.operation || scope.operation || null;
  const readOnlyRefusal =
    raw.readOnlyRefusal === true ||
    scope.readOnlyRefusal === true ||
    operation === 'refusal';

  return {
    id: raw.id ?? null,
    role: String(raw.role || 'assistant'),
    content: String(raw.content ?? ''),
    evidence,
    coverage: redacted ? null : (raw.coverage && typeof raw.coverage === 'object' ? raw.coverage : null),
    allowedScopeJson: redacted ? {} : scope,
    operation,
    scopeKind: raw.scopeKind || scope.scopeKind || null,
    readOnlyRefusal,
    redacted,
    modelUsed: raw.modelUsed || null,
    latencyMs: Number.isFinite(Number(raw.latencyMs)) ? Number(raw.latencyMs) : null,
    usage:
      raw.usage && typeof raw.usage === 'object'
        ? raw.usage
        : raw.promptTokens !== null && raw.promptTokens !== undefined
          ? {
              promptTokens: Number(raw.promptTokens || 0),
              completionTokens: Number(raw.completionTokens || 0),
              totalTokens: Number(raw.promptTokens || 0) + Number(raw.completionTokens || 0),
            }
          : null,
    createdAtMs: raw.createdAtMs ?? null,
    error: raw.error ? String(raw.error) : '',
    retryQuestion: raw.retryQuestion ? String(raw.retryQuestion) : '',
  };
}

function deriveCoverageFromMessage(msg) {
  if (msg?.redacted === true) {
    return null;
  }
  if (msg?.coverage && typeof msg.coverage === 'object') {
    return msg.coverage;
  }
  const evidence = Array.isArray(msg?.evidence) ? msg.evidence : [];
  const scope = msg?.allowedScopeJson || {};
  const first = evidence[0] || {};
  let evaluatedTagCount = Number(scope.evaluatedTagCount ?? first.requestedTagCount ?? 0) || 0;
  let totalEntitledTagCount =
    Number(scope.totalEntitledTagCount ?? first.totalEntitled ?? first.totalEntitledTags ?? 0) || 0;
  let missingTagCount = Number(first.missingTagCount ?? 0) || 0;
  let badTagCount = Number(first.badTagCount ?? 0) || 0;
  let uncertainTagCount = Number(first.uncertainTagCount ?? 0) || 0;
  let staleTagCount = Number(first.staleTagCount ?? 0) || 0;
  let hasMixedUnits = Boolean(first.hasMixedUnits);
  const unitsSet = new Set(Array.isArray(first.unitsPresent) ? first.unitsPresent : []);
  const qualityGaps = [];
  let resolution = first.resolution || (first.kind === 'latest' ? 'latest' : null);
  let sourceTable = first.sourceTable || null;

  for (const block of evidence) {
    if (!block || typeof block !== 'object') continue;
    if (Array.isArray(block.qualityGaps)) {
      qualityGaps.push(...block.qualityGaps);
    }
    if (block.kind === 'latest' && Array.isArray(block.records)) {
      if (!evaluatedTagCount) evaluatedTagCount = block.requestedTagCount ?? block.records.length;
      if (!badTagCount) {
        badTagCount = block.records.filter(
          (r) => String(r.quality || '').toUpperCase() === 'BAD' || String(r.quality || '').toUpperCase() === 'DISCONNECTED',
        ).length;
      }
      if (!uncertainTagCount) {
        uncertainTagCount = block.records.filter(
          (r) => String(r.quality || '').toUpperCase() === 'UNCERTAIN',
        ).length;
      }
      if (!staleTagCount) {
        staleTagCount = block.records.filter(
          (r) => r.isStale === true || String(r.quality || '').toUpperCase() === 'STALE',
        ).length;
      }
    }
    if (block.kind === 'history' && Array.isArray(block.records)) {
      if (!evaluatedTagCount) evaluatedTagCount = block.requestedTagCount ?? block.records.length;
      if (!badTagCount) {
        badTagCount =
          block.badTagCount !== undefined && block.badTagCount !== null
            ? Number(block.badTagCount)
            : block.records.filter((r) => Number(r.badSamples || 0) > 0).length;
      }
      if (!uncertainTagCount) {
        uncertainTagCount =
          block.uncertainTagCount !== undefined && block.uncertainTagCount !== null
            ? Number(block.uncertainTagCount)
            : block.records.filter((r) => Number(r.uncertainSamples || 0) > 0).length;
      }
    }
    if (block.hasMixedUnits) hasMixedUnits = true;
    if (Array.isArray(block.unitsPresent)) {
      for (const u of block.unitsPresent) if (u) unitsSet.add(String(u));
    }
    if (!resolution && block.resolution) resolution = block.resolution;
    if (!sourceTable && block.sourceTable) sourceTable = block.sourceTable;
  }

  return {
    evaluatedTagCount,
    totalEntitledTagCount,
    missingTagCount,
    badTagCount,
    uncertainTagCount,
    staleTagCount,
    hasMixedUnits,
    unitsPresent: [...unitsSet],
    qualityGapCount: qualityGaps.length,
    qualityGaps,
    resolution,
    sourceTable,
  };
}

async function copyTextSafe(text) {
  const str = String(text ?? '');
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    if (typeof document === 'undefined' || !document.createElement || !document.body) return false;
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function buildScopedStyleTag() {
  return `<style data-askai-style="1">
    .askai-root {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
      min-height: 100%;
      color: var(--text-primary);
      font-family: var(--font-sans);
    }
    .askai-header-badges {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 4px;
    }
    .askai-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .askai-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-radius: var(--radius-xs);
      font-size: 11.5px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-panel);
      color: var(--text-primary);
    }
    .askai-banner.ok {
      border-color: var(--status-ok-border);
      background: var(--status-ok-bg);
      color: var(--status-ok);
    }
    .askai-banner.warn {
      border-color: var(--status-warn-border);
      background: var(--status-warn-bg);
      color: var(--status-warn);
    }
    .askai-banner.crit {
      border-color: var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      color: var(--alarm-crit);
    }
    .askai-banner.info {
      border-color: var(--flow-cyan-border);
      background: var(--flow-cyan-bg);
      color: var(--flow-cyan);
    }
    .askai-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .askai-muted {
      color: var(--text-muted);
      font-size: 11px;
    }
    .askai-secondary {
      color: var(--text-secondary);
      font-size: 11.5px;
    }

    /* === TAB 1: CHAT WORKSPACE === */
    .askai-chat-shell {
      display: grid;
      grid-template-columns: 248px minmax(0, 1fr);
      height: clamp(440px, calc(100vh - 200px), 780px);
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      overflow: hidden;
      min-width: 0;
    }
    .askai-chat-shell.sidebar-collapsed {
      grid-template-columns: minmax(0, 1fr);
    }
    @media (max-width: 860px) {
      .askai-chat-shell {
        grid-template-columns: minmax(0, 1fr);
        height: clamp(460px, calc(100vh - 190px), 760px);
      }
      .askai-chat-shell:not(.sidebar-collapsed) .askai-conv-sidebar {
        max-height: 180px;
        border-right: none;
        border-bottom: 1px solid var(--border-subtle);
      }
    }
    .askai-conv-sidebar {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--bg-rail);
      border-right: 1px solid var(--border-subtle);
    }
    .askai-chat-shell.sidebar-collapsed .askai-conv-sidebar {
      display: none;
    }
    .askai-conv-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 8px;
      border-bottom: 1px solid var(--border-hairline);
    }
    .askai-conv-list {
      flex: 1;
      overflow-y: auto;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .askai-conv-item {
      width: 100%;
      text-align: left;
      background: transparent;
      border: 1px solid transparent;
      border-radius: var(--radius-xs);
      padding: 6px 8px;
      color: var(--text-secondary);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      font-family: inherit;
    }
    .askai-conv-item:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .askai-conv-item.active {
      background: var(--bg-active);
      border-color: var(--flow-cyan-border);
      color: var(--text-primary);
    }
    .askai-conv-title {
      font-size: 11.5px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .askai-conv-ts {
      font-size: 10px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .askai-conv-foot {
      padding: 7px 9px;
      border-top: 1px solid var(--border-hairline);
      font-size: 10.5px;
      color: var(--text-muted);
    }

    .askai-chat-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--bg-canvas);
      position: relative;
    }
    .askai-chat-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .askai-messages-wrap {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      position: relative;
    }
    .askai-welcome {
      margin: auto;
      max-width: 640px;
      width: 100%;
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      padding: 20px 10px;
    }
    .askai-welcome-title {
      font-size: 17px;
      font-weight: 700;
      color: var(--text-primary);
    }
    .askai-welcome-sub {
      font-size: 12px;
      color: var(--text-secondary);
      max-width: 480px;
    }
    .askai-prompt-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      width: 100%;
      margin-top: 6px;
    }
    @media (max-width: 560px) {
      .askai-prompt-grid { grid-template-columns: minmax(0, 1fr); }
    }
    .askai-prompt-chip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 11px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      color: var(--text-primary);
      font-size: 12px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      font-family: inherit;
    }
    .askai-prompt-chip:hover {
      background: var(--bg-hover);
      border-color: var(--flow-cyan-border);
    }

    .askai-thread {
      display: flex;
      flex-direction: column;
      gap: 12px;
      max-width: 920px;
      width: 100%;
      margin: 0 auto;
    }
    .askai-msg {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .askai-msg.user {
      align-items: flex-end;
    }
    .askai-msg.assistant {
      align-items: stretch;
    }
    .askai-user-bubble {
      max-width: min(76%, 640px);
      padding: 9px 12px;
      background: var(--flow-cyan-bg);
      border: 1px solid var(--flow-cyan-border);
      border-radius: var(--radius-sm);
      color: var(--text-primary);
      font-size: 12.5px;
      line-height: 1.5;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .askai-assistant-card {
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .askai-assistant-card.is-redacted {
      border-color: var(--status-warn-border);
      background: var(--status-warn-bg);
    }
    .askai-assistant-card.is-error {
      border-color: var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
    }
    .askai-assistant-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .askai-assistant-id {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 700;
      color: var(--text-primary);
      flex-wrap: wrap;
    }
    .askai-answer-body {
      font-size: 12.5px;
      line-height: 1.55;
      color: var(--text-primary);
      overflow-wrap: anywhere;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .askai-answer-body p {
      margin: 0;
    }
    .askai-answer-heading {
      font-size: 13px;
      font-weight: 700;
      color: var(--text-primary);
      margin-top: 2px;
    }
    .askai-answer-list {
      margin: 0;
      padding-left: 18px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .askai-code-block {
      margin: 2px 0;
      padding: 8px 10px;
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      overflow-x: auto;
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-primary);
    }
    .askai-code-block code {
      background: transparent;
      border: none;
      padding: 0;
      color: inherit;
    }
    .askai-msg-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 4px;
      border-top: 1px solid var(--border-hairline);
    }
    .askai-thinking {
      max-width: 920px;
      width: 100%;
      margin: 0 auto;
      padding: 9px 12px;
      background: var(--bg-panel);
      border: 1px solid var(--flow-cyan-border);
      border-radius: var(--radius-sm);
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-secondary);
    }

    /* === VERIFIED EVIDENCE INSPECTOR === */
    .askai-evidence {
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      background: var(--bg-elevated);
      overflow: hidden;
    }
    .askai-evidence > summary {
      cursor: pointer;
      padding: 6px 9px;
      font-size: 11px;
      font-weight: 700;
      color: var(--text-secondary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      list-style: none;
    }
    .askai-evidence > summary:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .askai-evidence-body {
      padding: 9px 10px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .askai-coverage-box {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 7px 9px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-xs);
    }
    .askai-coverage-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11px;
    }
    .askai-coverage-track {
      height: 5px;
      width: 100%;
      background: var(--bg-input);
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-xs);
      overflow: hidden;
    }
    .askai-coverage-fill {
      height: 100%;
      background: var(--flow-cyan);
    }
    .askai-ev-table-wrap {
      width: 100%;
      overflow-x: auto;
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-xs);
    }
    .askai-ev-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .askai-ev-table th {
      text-align: left;
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      background: var(--bg-elevated);
      padding: 5px 7px;
      border-bottom: 1px solid var(--border-subtle);
      white-space: nowrap;
    }
    .askai-ev-table td {
      padding: 5px 7px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
      vertical-align: middle;
    }
    .askai-raw-json > summary {
      cursor: pointer;
      font-size: 10.5px;
      font-weight: 600;
      color: var(--text-muted);
      padding: 3px 0;
    }
    .askai-json-pre {
      margin-top: 5px;
      max-height: 260px;
      overflow: auto;
      padding: 8px;
      background: var(--bg-input);
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-xs);
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-secondary);
      white-space: pre-wrap;
      word-break: break-word;
    }

    /* === SCROLL TO BOTTOM & COMPOSER === */
    .askai-scroll-btn {
      position: absolute;
      right: 16px;
      bottom: 112px;
      z-index: 4;
      box-shadow: 0 4px 12px var(--bg-scrim);
    }
    .askai-composer-dock {
      padding: 9px 12px;
      background: var(--bg-panel);
      border-top: 1px solid var(--border-subtle);
      flex-shrink: 0;
    }
    .askai-compose-form {
      max-width: 920px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 6px;
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      padding: 7px 9px;
    }
    .askai-compose-form:focus-within {
      border-color: var(--border-focus);
    }
    .askai-compose-input {
      width: 100%;
      background: transparent;
      border: none;
      outline: none;
      color: var(--text-primary);
      font-family: var(--font-sans);
      font-size: 12.5px;
      line-height: 1.45;
      resize: none;
      min-height: 24px;
      max-height: 160px;
    }
    .askai-compose-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* === ADMIN TABS (SETTINGS, KNOWLEDGE, HANDOVER) === */
    .askai-grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 820px) {
      .askai-grid-2 { grid-template-columns: minmax(0, 1fr); }
    }
    .askai-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .askai-field label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }
    .askai-field .tb-select {
      width: 100%;
      max-width: 100%;
      height: 30px;
      line-height: 28px;
    }
    .askai-field .input {
      height: 30px;
    }
    .askai-knowledge-layout {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(280px, 0.95fr);
      gap: 10px;
      align-items: start;
    }
    @media (max-width: 980px) {
      .askai-knowledge-layout { grid-template-columns: minmax(0, 1fr); }
    }
    .askai-kn-row {
      cursor: pointer;
    }
    .askai-kn-row:hover td {
      background: var(--bg-hover);
    }
    .askai-kn-row.selected td {
      background: var(--bg-active);
    }
    .askai-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      background: var(--bg-elevated);
      border-top: 1px solid var(--border-hairline);
      font-size: 11px;
      color: var(--text-secondary);
    }
    .askai-check-label {
      display: inline-flex;
      align-items: flex-start;
      gap: 7px;
      font-size: 11.5px;
      color: var(--text-primary);
      cursor: pointer;
      user-select: none;
    }
    .askai-check-label input {
      margin-top: 2px;
      accent-color: var(--flow-cyan);
      cursor: pointer;
    }
    .askai-clean-card {
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-width: 0;
    }
    .askai-clean-card.danger {
      border-color: var(--alarm-crit-border);
    }
    .askai-clean-body {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .askai-clean-foot {
      padding: 9px 12px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .askai-stat-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 6px;
    }
    .askai-stat-item {
      padding: 6px 8px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-xs);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
    }
    .askai-error-boundary {
      padding: 16px;
      border: 1px solid var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      border-radius: var(--radius-xs);
      color: var(--alarm-crit);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .askai-empty-project {
      padding: 24px 16px;
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 10px;
    }
  </style>`;
}

function abortSafe(ctrl) {
  if (!ctrl) return;
  try {
    ctrl.abort();
  } catch {
    // Ignore abort errors
  }
}

export function unmountModule(pane) {
  if (!pane) return;
  const inst = mountedInstances.get(pane);
  if (inst) {
    inst.destroyed = true;
    for (const tid of inst.timers) {
      clearTimeout(tid);
    }
    inst.timers.clear();

    abortSafe(inst.chatController);
    inst.chatController = null;
    abortSafe(inst.statusController);
    inst.statusController = null;
    abortSafe(inst.messagesController);
    inst.messagesController = null;
    abortSafe(inst.knowledgeController);
    inst.knowledgeController = null;
    abortSafe(inst.modelsController);
    inst.modelsController = null;
    abortSafe(inst.scrollController);
    inst.scrollController = null;

    for (const ctrl of inst.controllers) {
      abortSafe(ctrl);
    }
    inst.controllers.clear();

    abortSafe(inst.rootController);
    inst.rootController = null;

    // Wipe sensitive in-memory draft API key
    inst.settingsApiKey = '';

    mountedInstances.delete(pane);
  }
  pane.innerHTML = '';
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const apiBase = String(ctx?.apiBase || '/api/modules/ask-ai').replace(/\/+$/, '');
  const mode = String(ctx?.mode || 'builder').trim().toLowerCase();

  function resolveProjectId() {
    try {
      if (typeof ctx?.getProjectId === 'function') {
        const dyn = String(ctx.getProjectId() || '').trim();
        if (dyn) return dyn;
      }
    } catch {
      // Ignore host callback error
    }
    return String(ctx?.projectId || ctx?.runtimeProjectId || '').trim();
  }

  // All module state lives strictly inside this closure (ZERO browser storage / window.*)
  const state = {
    destroyed: false,
    rootController: new AbortController(),
    chatController: null,
    statusController: null,
    messagesController: null,
    knowledgeController: null,
    modelsController: null,
    scrollController: null,
    controllers: new Set(),
    timers: new Set(),
    // Monotonic sequence counters for async race immunity
    statusSeq: 0,
    messagesSeq: 0,
    knowledgeSeq: 0,
    modelsSeq: 0,
    apiBase,
    projectId: resolveProjectId(),
    projectName: String(ctx?.projectName || '').trim(),
    mode,
    noActiveProject: false,
    // Tabs: 'chat' | 'settings' | 'knowledge' | 'clean'
    activeTab: 'chat',
    // Status & global feedback
    loadingStatus: true,
    status: null,
    error: '',
    notice: '',
    // Tab 1: Chat
    sidebarOpen: true,
    conversations: [],
    activeConversationId: '',
    messages: [],
    chatInput: '',
    chatBusy: false,
    loadingMessages: false,
    showScrollDown: false,
    // Tab 2: Agent Settings
    settingsProvider: 'openai',
    settingsModel: '',
    settingsApiKey: '',
    settingsDirty: false,
    availableModels: [],
    modelsBusy: false,
    settingsBusy: false,
    settingsTestBusy: false,
    settingsSaveNotice: '',
    settingsWarnNotice: '',
    settingsError: '',
    // Tab 3: Tag Knowledge (paginated, zero artificial cap)
    knowledgeSearch: '',
    knowledgeLimit: KNOWLEDGE_PAGE_SIZE,
    knowledgeOffset: 0,
    knowledgeTotal: 0,
    knowledgeTotalEntitled: 0,
    knowledgeItems: [],
    knowledgeLoading: false,
    knowledgeLoadedOnce: false,
    selectedTagKey: '',
    selectedTagId: null,
    editEngNotes: '',
    editOpContext: '',
    knowledgeDirty: false,
    knowledgeSaving: false,
    knowledgeMessage: '',
    knowledgeError: '',
    // Tab 4: Handover Cleanup
    cleanTelemetryChecked: false,
    cleanFactoryChecked: false,
    cleanBusy: false,
    cleanError: '',
    lastCleanResult: null,
    // Error boundary & timers
    fatalUiError: '',
    searchTimer: null,
  };

  mountedInstances.set(pane, state);

  function replaceController(slotName) {
    abortSafe(state[slotName]);
    const ctrl = new AbortController();
    state[slotName] = ctrl;
    return ctrl;
  }

  function scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
      state.timers.delete(id);
      if (state.destroyed) return;
      safeRun(fn);
    }, ms);
    state.timers.add(id);
    return id;
  }

  function clearTrackedTimer(id) {
    if (!id) return;
    clearTimeout(id);
    state.timers.delete(id);
  }

  function toast(msg) {
    if (state.destroyed) return;
    try {
      if (typeof ctx?.showToast === 'function') ctx.showToast(msg);
      else if (typeof ctx?.toast === 'function') ctx.toast(msg);
    } catch {
      // Ignore host toast failure
    }
  }

  function renderErrorBoundary(err) {
    if (state.destroyed || !pane) return;
    const msg = err?.message ? String(err.message) : String(err || 'Unexpected UI rendering error.');
    state.fatalUiError = msg;
    pane.innerHTML = `
      ${buildScopedStyleTag()}
      <div class="askai-root">
        <div class="askai-error-boundary" role="alert">
          <div style="font-size:13px;font-weight:700;">Ask AI encountered an isolated display error</div>
          <div style="font-size:12px;">Your SCADA workstation session remains active and unaffected.</div>
          <div class="askai-muted" style="color:var(--alarm-crit);">${escHtml(msg)}</div>
          <div>
            <button type="button" class="btn sm" data-askai-action="boundary-retry">Retry Ask AI View</button>
          </div>
        </div>
      </div>
    `;
  }

  function safeRun(fn) {
    if (state.destroyed) return undefined;
    try {
      const result = fn();
      if (result && typeof result.catch === 'function') {
        return result.catch((err) => renderErrorBoundary(err));
      }
      return result;
    } catch (err) {
      renderErrorBoundary(err);
      return undefined;
    }
  }

  function buildUrl(route, query = {}) {
    const cleanRoute = String(route || '').replace(/^\/+/, '');
    const qs = new URLSearchParams();
    if (state.projectId) {
      qs.set('projectId', state.projectId);
    }
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        qs.set(k, String(v));
      }
    }
    const qStr = qs.toString();
    return `${state.apiBase}/${cleanRoute}${qStr ? `?${qStr}` : ''}`;
  }

  async function apiRequest(route, { method = 'GET', query = {}, body = undefined, controller = null } = {}) {
    const cleanRoute = String(route || '').replace(/^\/+/, '');
    const reqCtrl = controller || new AbortController();
    state.controllers.add(reqCtrl);

    const onRootAbort = () => abortSafe(reqCtrl);
    if (state.rootController?.signal) {
      if (state.rootController.signal.aborted) {
        onRootAbort();
      } else {
        state.rootController.signal.addEventListener('abort', onRootAbort, { once: true });
      }
    }

    try {
      const headers = {};
      if (method === 'POST') {
        headers['Content-Type'] = 'application/json';
      }

      let payloadBody;
      if (method === 'POST') {
        const obj = body && typeof body === 'object' ? { ...body } : {};
        if (state.projectId && !obj.projectId) {
          obj.projectId = state.projectId;
        }
        payloadBody = JSON.stringify(obj);
      }

      const res = await fetch(buildUrl(cleanRoute, query), {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: payloadBody,
        signal: reqCtrl.signal,
      });

      let data = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }

      if (!res.ok || data.ok === false) {
        const err = new Error(data.error || data.message || `Request failed (HTTP ${res.status})`);
        err.status = res.status;
        err.code = data.code || '';
        err.data = data;
        throw err;
      }

      return data;
    } finally {
      state.controllers.delete(reqCtrl);
      if (state.rootController?.signal) {
        state.rootController.signal.removeEventListener('abort', onRootAbort);
      }
    }
  }

  // ==================== MOUNT SHELL ====================

  function mountShell() {
    if (state.destroyed) return;
    pane.innerHTML = `
      ${buildScopedStyleTag()}
      <div class="askai-root" data-askai-root>
        <div class="view-header">
          <div style="min-width:0;">
            <div class="view-title">
              <span>Ask AI</span>
              <span class="chip ok">READ-ONLY · ZERO PLC WRITE</span>
              <span class="chip cyan" data-askai-backend-chip>Connecting…</span>
            </div>
            <div class="askai-header-badges" data-askai-header-badges></div>
          </div>
          <div class="askai-header-right">
            <div class="seg-group" role="tablist" aria-label="Ask AI Sections" data-askai-tabs>
              <button type="button" class="seg-btn active" data-askai-tab="chat" role="tab" aria-selected="true">Chat</button>
              <button type="button" class="seg-btn" data-askai-tab="settings" role="tab" aria-selected="false">Agent Settings</button>
              <button type="button" class="seg-btn" data-askai-tab="knowledge" role="tab" aria-selected="false">Tag Knowledge</button>
              <button type="button" class="seg-btn" data-askai-tab="clean" role="tab" aria-selected="false">Handover Clean</button>
            </div>
            <div class="askai-actions" data-askai-admin-ctrl></div>
          </div>
        </div>
        <div data-askai-feedback-host></div>
        <div data-askai-tab-host></div>
      </div>
    `;
  }

  function getEl(sel) {
    return pane.querySelector(sel);
  }

  function renderHeader() {
    if (state.destroyed) return;
    const st = state.status;
    const backendChip = getEl('[data-askai-backend-chip]');
    const badgesEl = getEl('[data-askai-header-badges]');
    const adminCtrlEl = getEl('[data-askai-admin-ctrl]');

    if (backendChip) {
      if (state.noActiveProject) {
        backendChip.textContent = 'No Project';
        backendChip.className = 'chip';
      } else if (!st) {
        backendChip.textContent = state.loadingStatus ? 'Connecting…' : 'Offline';
        backendChip.className = state.loadingStatus ? 'chip cyan' : 'chip crit';
      } else {
        backendChip.textContent = st.storageBackend === 'postgres' ? 'PostgreSQL 16' : 'SQLite (Local)';
        backendChip.className = 'chip cyan';
      }
    }

    if (badgesEl) {
      if (state.noActiveProject) {
        badgesEl.innerHTML = `<span class="askai-muted">Open or create a SCADA project to connect Ask AI.</span>`;
      } else if (!st) {
        badgesEl.innerHTML = `<span class="askai-muted">${state.loadingStatus ? 'Checking Ask AI runtime backend status…' : 'Ask AI backend unavailable.'}</span>`;
      } else {
        const s = st.settings;
        let providerPill = `<span class="chip warn"><span class="sdot warn"></span>Provider Not Configured</span>`;
        if (s && s.provider && s.model) {
          const dotCls = s.testOk === true ? 'ok' : s.testOk === false ? 'crit' : 'warn';
          const chipCls = s.testOk === true ? 'ok' : s.testOk === false ? 'crit' : 'warn';
          const statusTxt = s.testOk === true ? 'Verified' : s.testOk === false ? 'Test Failed' : 'Untested';
          providerPill = `<span class="chip ${chipCls}" title="${escHtml(`${s.provider} · ${s.model} (${statusTxt})`)}"><span class="sdot ${dotCls}"></span>${escHtml(s.provider)} · ${escHtml(s.model)}</span>`;
        }
        const tagCount = Number(st.entitledTagCount || 0);
        const devCount = Number(st.deviceCount || 0);
        const scopePill = `<span class="chip num">${tagCount} tags · ${devCount} devices</span>`;
        const projLabel = state.projectName
          ? `<span class="askai-muted">Project: ${escHtml(state.projectName)}</span>`
          : '';
        badgesEl.innerHTML = `${providerPill}${scopePill}${projLabel}`;
      }
    }

    if (adminCtrlEl) {
      if (state.noActiveProject) {
        adminCtrlEl.innerHTML = `<button type="button" class="btn sm" data-askai-action="refresh">Check Project</button>`;
      } else if (!st) {
        adminCtrlEl.innerHTML = `<button type="button" class="btn sm" data-askai-action="refresh">Reconnect</button>`;
      } else if (st.authMode === 'mod_auth') {
        adminCtrlEl.innerHTML = st.admin
          ? `<span class="chip ok">ADMIN</span>`
          : `<span class="chip">OPERATOR</span>`;
      } else {
        adminCtrlEl.innerHTML = '';
      }
    }

    const tabs = pane.querySelectorAll('[data-askai-tab]');
    tabs.forEach((btn) => {
      const id = btn.getAttribute('data-askai-tab');
      const active = id === state.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function renderFeedback() {
    if (state.destroyed) return;
    const host = getEl('[data-askai-feedback-host]');
    if (!host) return;
    if (state.noActiveProject) {
      host.innerHTML = '';
      return;
    }
    const parts = [];
    const canConfigure = state.status?.admin !== false;

    if (state.status?.pgUnavailable === true) {
      parts.push(`
        <div class="askai-banner warn" role="status">
          <span>PostgreSQL 16 was configured for Ask AI, but PostgreSQL is not connected yet. Local SQLite fallback is active until PostgreSQL <code>.env</code> is connected.</span>
        </div>
      `);
    }

    if (state.error) {
      const showSettingsBtn = canConfigure && CONFIG_ERROR_RE.test(state.error) && state.activeTab !== 'settings';
      parts.push(`
        <div class="askai-banner crit" role="alert">
          <span>${escHtml(state.error)}</span>
          <div class="askai-actions">
            <button type="button" class="btn sm" data-askai-action="refresh">Reconnect</button>
            ${showSettingsBtn ? '<button type="button" class="btn sm primary" data-askai-action="goto-settings">Open Agent Settings</button>' : ''}
            <button type="button" class="btn sm" data-askai-action="clear-feedback">Dismiss</button>
          </div>
        </div>
      `);
    } else if (state.notice) {
      parts.push(`
        <div class="askai-banner ok" role="status">
          <span>${escHtml(state.notice)}</span>
          <button type="button" class="btn sm" data-askai-action="clear-feedback">Dismiss</button>
        </div>
      `);
    }

    if (state.status && state.activeTab === 'chat') {
      if (!state.status.settings) {
        parts.push(`
          <div class="askai-banner warn">
            <span>Ask AI provider is not configured yet. ${canConfigure ? 'Open Agent Settings to save your provider, model, and API key, then test the connection.' : 'Ask an administrator to configure Agent Settings.'}</span>
            ${canConfigure
              ? '<button type="button" class="btn sm primary" data-askai-action="goto-settings">Open Agent Settings</button>'
              : ''}
          </div>
        `);
      } else if (canConfigure && state.status.settings.testOk !== true && !state.error) {
        parts.push(`
          <div class="askai-banner info">
            <span>Saved provider settings (${escHtml(state.status.settings.provider)} · ${escHtml(state.status.settings.model)}) are not yet verified. Run Test Saved Connection in Agent Settings.</span>
            <button type="button" class="btn sm" data-askai-action="goto-settings">Open Agent Settings</button>
          </div>
        `);
      }
    }

    host.innerHTML = parts.join('');
  }

  function renderNoActiveProjectCard() {
    const host = getEl('[data-askai-tab-host]');
    if (!host) return;
    host.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">No Active SCADA Project Selected</span>
          <span class="chip">IDLE</span>
        </div>
        <div class="panel-body askai-empty-project">
          <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);">Open or create a SCADA project to use Ask AI</div>
          <div class="askai-secondary" style="max-width:500px;">
            Ask AI operates strictly within an active project's entitled devices, tags, historian, and ISA-18.2 alarms. Select an existing project or create one in Builder to begin.
          </div>
          <div class="askai-actions">
            <button type="button" class="btn primary" data-askai-action="open-projects">Open Existing Projects</button>
            <button type="button" class="btn" data-askai-action="refresh">Check Again</button>
          </div>
        </div>
      </div>
    `;
  }

  // ==================== EVIDENCE INSPECTOR ====================

  function renderQualityGapsHtml(gaps) {
    if (!Array.isArray(gaps) || gaps.length === 0) return '';
    const rows = gaps.slice(0, 20).map((g) => {
      const scopeLabel = g.tagKey || g.tag || g.deviceName || g.deviceKey || (g.deviceId ? String(g.deviceId) : 'Project-wide');
      const reason = g.reasonCode || g.reason || g.gapReason || g.quality || 'GAP';
      return `
        <tr>
          <td><code>${escHtml(scopeLabel)}</code></td>
          <td><span class="chip warn">${escHtml(reason)}</span></td>
          <td class="num">${escHtml(fmtTimestampOrMissing(g.gapStartMs ?? g.startMs ?? g.fromMs))}</td>
          <td class="num">${escHtml(fmtTimestampOrMissing(g.gapEndMs ?? g.endMs ?? g.toMs))}</td>
        </tr>
      `;
    }).join('');
    return `
      <div>
        <div class="askai-muted" style="margin-bottom:4px;font-weight:700;">HISTORIAN QUALITY GAPS (${gaps.length})</div>
        <div class="askai-ev-table-wrap">
          <table class="askai-ev-table">
            <thead><tr><th>Scope / Device</th><th>Reason</th><th>Start</th><th>End</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderEvidenceBlockHtml(block) {
    if (!block || typeof block !== 'object') return '';
    const kind = String(block.kind || 'evidence').toLowerCase();

    if (kind === 'latest') {
      const records = Array.isArray(block.records) ? block.records : [];
      const aggs = Array.isArray(block.aggregatesByUnit) ? block.aggregatesByUnit : [];
      const sc = block.sourceCounts || {};
      const sourceBar = `
        <div class="askai-actions" style="margin-bottom:4px;">
          <span class="chip cyan">LATEST TELEMETRY</span>
          ${sc.live_bus ? `<span class="chip ok">live_bus: ${Number(sc.live_bus)}</span>` : ''}
          ${sc.historian_last_stored ? `<span class="chip">historian_last_stored: ${Number(sc.historian_last_stored)}</span>` : ''}
        </div>
      `;
      const aggHtml = aggs.length > 0
        ? `
          <div class="askai-ev-table-wrap" style="margin-bottom:6px;">
            <table class="askai-ev-table">
              <thead><tr><th>Unit</th><th>Good Fresh Tags</th><th>Sum</th><th>Avg</th><th>Min</th><th>Max</th></tr></thead>
              <tbody>
                ${aggs.map((a) => `
                  <tr>
                    <td>${escHtml(a.unit || '(unitless)')}</td>
                    <td class="num">${Number(a.goodTagCount || 0)}</td>
                    <td class="num">${escHtml(fmtVal(a.sum))}</td>
                    <td class="num">${escHtml(fmtVal(a.avg))}</td>
                    <td class="num">${escHtml(fmtVal(a.min))}</td>
                    <td class="num">${escHtml(fmtVal(a.max))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `
        : '';

      const recRows = records.slice(0, 30).map((r) => {
        const q = r.isStale ? 'STALE' : String(r.quality || 'UNKNOWN').toUpperCase();
        const qCls = qualityChipClass(r.quality, r.isStale);
        const src = String(r.source || 'historian_last_stored');
        const val = r.valueNum !== null && r.valueNum !== undefined ? fmtVal(r.valueNum) : fmtVal(r.value ?? r.valueText);
        const tsVal = r.sourceTsMs ?? r.ingestedTsMs ?? r.timestampMs ?? r.tsMs;
        return `
          <tr>
            <td><code>${escHtml(r.tagKey || r.tag || '—')}</code></td>
            <td class="num">${escHtml(val)}${r.unit ? ` ${escHtml(r.unit)}` : ''}</td>
            <td><span class="chip ${qCls}">${escHtml(q)}</span></td>
            <td><span class="chip ${src === 'live_bus' ? 'ok' : ''}">${escHtml(src)}</span></td>
            <td class="num">${escHtml(fmtTimestampOrMissing(tsVal))}</td>
          </tr>
        `;
      }).join('');

      return `
        <div>
          ${sourceBar}
          ${aggHtml}
          ${records.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>Tag</th><th>Value</th><th>OPC-UA Quality</th><th>Source</th><th>Timestamp</th></tr></thead>
                <tbody>${recRows}</tbody>
              </table>
            </div>
            ${records.length > 30 ? `<div class="askai-muted" style="margin-top:4px;">Showing first 30 of ${records.length} evaluated tag records (see Raw JSON below for all).</div>` : ''}
          ` : '<div class="askai-muted">No latest records returned for this scope.</div>'}
        </div>
      `;
    }

    if (kind === 'alarms') {
      const active = Array.isArray(block.activeAlarms) ? block.activeAlarms : [];
      const events = Array.isArray(block.events) ? block.events : [];
      const sum = block.activeSummary || {};

      const unackActive = Number(sum.byState?.UNACK_ACTIVE ?? sum.unackActive ?? 0);
      const ackActive = Number(sum.byState?.ACK_ACTIVE ?? sum.ackActive ?? 0);
      const standingActive = Number(sum.standingActiveCount ?? (unackActive + ackActive));
      const unackRtn = Number(sum.unackRtnCount ?? sum.byState?.UNACK_RTN ?? sum.unackRtn ?? 0);
      const shelved = Number(sum.shelvedCount ?? sum.bySuppressionState?.SHELVED ?? sum.shelved ?? 0);
      const suppressed = Number(sum.suppressedCount ?? 0);
      const chattering = Number(sum.chatteringCount ?? 0);

      const summaryChips = `
        <div class="askai-actions" style="margin-bottom:5px;">
          <span class="chip cyan">ISA-18.2 ALARMS</span>
          ${standingActive > 0 ? `<span class="chip crit">ACTIVE: ${standingActive}</span>` : ''}
          ${unackActive > 0 ? `<span class="chip crit">UNACK_ACTIVE: ${unackActive}</span>` : ''}
          ${ackActive > 0 ? `<span class="chip warn">ACK_ACTIVE: ${ackActive}</span>` : ''}
          ${unackRtn > 0 ? `<span class="chip warn">UNACK_RTN: ${unackRtn}</span>` : ''}
          ${shelved > 0 ? `<span class="chip vision">SHELVED: ${shelved}</span>` : ''}
          ${suppressed > shelved ? `<span class="chip vision">SUPPRESSED: ${suppressed}</span>` : ''}
          ${chattering > 0 ? `<span class="chip warn">CHATTERING: ${chattering}</span>` : ''}
        </div>
      `;

      const list = active.length > 0 ? active : events;
      const rows = list.slice(0, 30).map((a) => {
        const rawSt = a.state || a.alarmState || a.eventType;
        const derivedSt = rawSt
          ? String(rawSt).toUpperCase()
          : a.clearedAtMs
            ? 'CLEARED'
            : a.ackedAtMs
              ? 'ACKED'
              : 'ACTIVE';
        const prio = String(a.priority || '').toUpperCase();
        const supp = String(a.suppressionState || 'NONE').toUpperCase();
        const descBase = a.ruleName || a.ruleNameSnapshot || a.message || a.alarmMessage || a.condition || '—';
        const extras = [];
        if (a.triggerValue !== null && a.triggerValue !== undefined && a.triggerValue !== '') {
          extras.push(`val: ${a.triggerValue}`);
        }
        if (a.limitType) extras.push(String(a.limitType));
        const descSuffix = extras.length > 0 ? ` (${extras.join(' · ')})` : '';
        return `
          <tr>
            <td>
              <div class="askai-actions">
                <span class="chip ${alarmStateChipClass(derivedSt)}">${escHtml(derivedSt)}</span>
                ${supp && supp !== 'NONE' ? `<span class="chip vision">${escHtml(supp)}</span>` : ''}
                ${a.isChattering === true ? '<span class="chip warn">CHATTERING</span>' : ''}
              </div>
            </td>
            <td>${prio ? `<span class="chip ${priorityChipClass(prio)}">${escHtml(prio)}</span>` : '—'}</td>
            <td><code>${escHtml(a.tagKey || a.tag || a.ruleKey || '—')}</code></td>
            <td>${escHtml(descBase)}${descSuffix ? `<span class="askai-muted num">${escHtml(descSuffix)}</span>` : ''}</td>
            <td class="num">${escHtml(fmtTimestampOrMissing(a.raisedAtMs ?? a.eventAtMs ?? a.updatedAtMs ?? a.timestampMs))}</td>
          </tr>
        `;
      }).join('');

      return `
        <div>
          ${summaryChips}
          ${list.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>ISA-18.2 State</th><th>Priority</th><th>Tag / Rule</th><th>Rule / Message</th><th>Timestamp</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          ` : '<div class="askai-muted">No matching alarms in this scope.</div>'}
        </div>
      `;
    }

    if (kind === 'history') {
      const records = Array.isArray(block.records) ? block.records : [];
      const rows = records.slice(0, 30).map((r) => {
        const avgV = r.avgVal ?? r.avg ?? r.avgValue;
        const minV = r.minVal ?? r.min ?? r.minValue;
        const maxV = r.maxVal ?? r.max ?? r.maxValue;
        const extras = [];
        if (r.lastVal !== null && r.lastVal !== undefined) extras.push(`last:${fmtVal(r.lastVal)}`);
        if (r.sumOfTagAvg !== null && r.sumOfTagAvg !== undefined) extras.push(`sumAvg:${fmtVal(r.sumOfTagAvg)}`);
        if (r.sumOfTagLast !== null && r.sumOfTagLast !== undefined) extras.push(`sumLast:${fmtVal(r.sumOfTagLast)}`);
        if (r.validTagCount !== null && r.validTagCount !== undefined) extras.push(`tags:${Number(r.validTagCount)}`);
        const goodCount = Number(r.goodSamples ?? r.sampleCount ?? r.samples ?? 0);
        return `
          <tr>
            <td><code>${escHtml(r.tagKey || r.groupKey || r.deviceKey || r.assetPath || 'project')}</code></td>
            <td class="num">${escHtml(fmtVal(avgV))}</td>
            <td class="num">${escHtml(fmtVal(minV))}</td>
            <td class="num">${escHtml(fmtVal(maxV))}</td>
            <td class="num">${extras.length > 0 ? escHtml(extras.join(' · ')) : '—'}</td>
            <td>${escHtml(r.unit || (Array.isArray(r.unitsPresent) ? r.unitsPresent.join(', ') : '—'))}</td>
            <td class="num">
              <span class="chip ok">G:${goodCount}</span>
              ${Number(r.uncertainSamples || 0) > 0 ? `<span class="chip warn">U:${Number(r.uncertainSamples)}</span>` : ''}
              ${Number(r.badSamples || 0) > 0 ? `<span class="chip crit">B:${Number(r.badSamples)}</span>` : ''}
            </td>
          </tr>
        `;
      }).join('');
      return `
        <div>
          <div class="askai-actions" style="margin-bottom:5px;">
            <span class="chip cyan">HISTORY SUMMARY</span>
            ${block.groupBy ? `<span class="chip">groupBy: ${escHtml(block.groupBy)}</span>` : ''}
            ${block.resolution ? `<span class="chip">resolution: ${escHtml(block.resolution)}</span>` : ''}
            ${block.fromMs ? `<span class="askai-muted num">${escHtml(fmtShortTime(block.fromMs))} → ${escHtml(fmtShortTime(block.toMs))}</span>` : ''}
          </div>
          ${records.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>Group / Tag</th><th>Avg</th><th>Min</th><th>Max</th><th>Last / Totals</th><th>Unit</th><th>Quality Samples</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          ` : '<div class="askai-muted">No historian samples found in the queried time window.</div>'}
          ${renderQualityGapsHtml(block.qualityGaps)}
        </div>
      `;
    }

    if (kind === 'quality_audit') {
      const liveBad = Array.isArray(block.records) ? block.records : [];
      const histBad = Array.isArray(block.historyBadSummary) ? block.historyBadSummary : [];
      return `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="askai-actions">
            <span class="chip cyan">OPC-UA QUALITY AUDIT</span>
            <span class="chip ${Number(block.badTagCount || 0) > 0 ? 'crit' : 'ok'}">BAD: ${Number(block.badTagCount || 0)}</span>
            <span class="chip ${Number(block.uncertainTagCount || 0) > 0 ? 'warn' : 'ok'}">UNCERTAIN: ${Number(block.uncertainTagCount || 0)}</span>
            <span class="chip ${Number(block.staleTagCount || 0) > 0 ? 'crit' : 'ok'}">STALE: ${Number(block.staleTagCount || 0)}</span>
          </div>
          ${liveBad.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>Tag</th><th>Quality</th><th>Source</th><th>Timestamp</th></tr></thead>
                <tbody>
                  ${liveBad.slice(0, 25).map((r) => {
                    const q = r.isStale ? 'STALE' : String(r.quality || 'UNKNOWN').toUpperCase();
                    const tsVal = r.sourceTsMs ?? r.ingestedTsMs ?? r.timestampMs ?? r.tsMs;
                    return `
                      <tr>
                        <td><code>${escHtml(r.tagKey || '—')}</code></td>
                        <td><span class="chip ${qualityChipClass(r.quality, r.isStale)}">${escHtml(q)}</span></td>
                        <td><span class="chip">${escHtml(r.source || 'historian_last_stored')}</span></td>
                        <td class="num">${escHtml(fmtTimestampOrMissing(tsVal))}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          ` : '<div class="askai-muted">All evaluated live tags report GOOD fresh quality.</div>'}
          ${histBad.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>Historian Tag</th><th>Bad Samples</th><th>Uncertain Samples</th></tr></thead>
                <tbody>
                  ${histBad.slice(0, 20).map((h) => `
                    <tr>
                      <td><code>${escHtml(h.tagKey || h.groupKey || '—')}</code></td>
                      <td class="num"><span class="chip crit">${Number(h.badSamples || 0)}</span></td>
                      <td class="num"><span class="chip warn">${Number(h.uncertainSamples || 0)}</span></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : ''}
          ${renderQualityGapsHtml(block.qualityGaps)}
        </div>
      `;
    }

    if (kind === 'devices') {
      const records = Array.isArray(block.records) ? block.records : [];
      return `
        <div>
          <div class="askai-actions" style="margin-bottom:5px;">
            <span class="chip cyan">DEVICES (${records.length})</span>
          </div>
          ${records.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>Device</th><th>Protocol</th><th>Asset</th><th>Entitled Tags</th></tr></thead>
                <tbody>
                  ${records.slice(0, 30).map((d) => `
                    <tr>
                      <td><strong>${escHtml(d.displayName || d.deviceKey || '—')}</strong> <code>${escHtml(d.deviceKey || '')}</code></td>
                      <td>${escHtml(d.protocolCode || '—')}</td>
                      <td>${escHtml(d.assetPath || d.assetName || '—')}</td>
                      <td class="num">${Number(d.entitledTagCount ?? 0)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : '<div class="askai-muted">No devices found in scope.</div>'}
        </div>
      `;
    }

    if (kind === 'catalog' || kind === 'knowledge') {
      const records = Array.isArray(block.records) ? block.records : [];
      const title = kind === 'knowledge' ? 'TAG KNOWLEDGE' : 'PROJECT TAG CATALOG';
      return `
        <div>
          <div class="askai-actions" style="margin-bottom:5px;">
            <span class="chip cyan">${title} (${records.length})</span>
          </div>
          ${records.length > 0 ? `
            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead><tr><th>Tag Key</th><th>Device</th><th>Asset</th><th>Unit</th><th>Type</th><th>Notes &amp; Context</th></tr></thead>
                <tbody>
                  ${records.slice(0, 30).map((t) => {
                    const noteParts = [t.engineeringNotes, t.operationalContext].filter((s) => typeof s === 'string' && s.trim());
                    return `
                      <tr>
                        <td><code>${escHtml(t.tagKey || '—')}</code></td>
                        <td>${escHtml(t.deviceName || t.deviceKey || '—')}</td>
                        <td>${escHtml(t.assetPath || t.assetName || '—')}</td>
                        <td>${escHtml(t.unit || '—')}</td>
                        <td class="num">${escHtml(t.dataType || '—')}</td>
                        <td>${noteParts.length > 0 ? escHtml(noteParts.join(' · ')) : '<span class="askai-muted">—</span>'}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${records.length > 30 ? `<div class="askai-muted" style="margin-top:4px;">Showing first 30 of ${records.length} matched tags (see Raw JSON below for all).</div>` : ''}
          ` : '<div class="askai-muted">No matching tags returned for this scope.</div>'}
        </div>
      `;
    }

    return '';
  }

  function renderEvidenceInspectorHtml(msg, msgIdx) {
    // M12: Strictly suppress Evidence Inspector on redacted messages (zero scope leakage!)
    if (msg?.redacted === true) return '';

    const evidence = Array.isArray(msg.evidence) ? msg.evidence : [];
    const cov = deriveCoverageFromMessage(msg);
    const hasCoverage =
      cov &&
      (cov.evaluatedTagCount > 0 ||
        cov.totalEntitledTagCount > 0 ||
        cov.badTagCount > 0 ||
        cov.staleTagCount > 0 ||
        cov.qualityGapCount > 0);
    if (evidence.length === 0 && !hasCoverage) return '';

    const evalCount = Number(cov?.evaluatedTagCount || 0);
    const totalEntitled = Number(cov?.totalEntitledTagCount || 0);
    const pct = totalEntitled > 0 ? Math.min(100, Math.round((evalCount / totalEntitled) * 100)) : 0;

    return `
      <details class="askai-evidence">
        <summary>
          <span>Verified Evidence (${evidence.length} block${evidence.length === 1 ? '' : 's'})</span>
          <span class="askai-actions">
            <span class="chip num">Evaluated ${evalCount} / ${totalEntitled} entitled tags</span>
            ${cov?.resolution ? `<span class="chip cyan">${escHtml(cov.resolution)}</span>` : ''}
            ${cov?.hasMixedUnits ? `<span class="chip warn">MIXED UNITS</span>` : ''}
            ${cov?.badTagCount > 0 ? `<span class="chip crit">BAD: ${cov.badTagCount}</span>` : ''}
            ${cov?.staleTagCount > 0 ? `<span class="chip crit">STALE: ${cov.staleTagCount}</span>` : ''}
          </span>
        </summary>
        <div class="askai-evidence-body">
          <div class="askai-coverage-box">
            <div class="askai-coverage-row">
              <strong>Coverage: Evaluated ${evalCount} / ${totalEntitled} entitled tags${totalEntitled > 0 ? ` (${pct}%)` : ''}</strong>
              <div class="askai-actions">
                ${cov?.missingTagCount > 0 ? `<span class="chip warn">Missing: ${cov.missingTagCount}</span>` : ''}
                ${cov?.staleTagCount > 0 ? `<span class="chip crit">Stale: ${cov.staleTagCount}</span>` : ''}
                ${cov?.badTagCount > 0 ? `<span class="chip crit">Bad: ${cov.badTagCount}</span>` : ''}
                ${cov?.uncertainTagCount > 0 ? `<span class="chip warn">Uncertain: ${cov.uncertainTagCount}</span>` : ''}
                ${cov?.resolution ? `<span class="chip cyan">Resolution: ${escHtml(cov.resolution)}</span>` : ''}
                ${cov?.sourceTable ? `<span class="chip">${escHtml(cov.sourceTable)}</span>` : ''}
                ${cov?.qualityGapCount > 0 ? `<span class="chip warn">Quality Gaps: ${cov.qualityGapCount}</span>` : ''}
              </div>
            </div>
            ${totalEntitled > 0 ? `<div class="askai-coverage-track"><div class="askai-coverage-fill" style="width:${pct}%;"></div></div>` : ''}
            ${cov?.hasMixedUnits ? `
              <div class="askai-banner warn" style="padding:5px 8px;font-size:11px;">
                <span>Mixed engineering units detected (${escHtml((cov.unitsPresent || []).join(', ') || 'multiple')}) — aggregates are separated per unit and never combined across incompatible units.</span>
              </div>
            ` : ''}
          </div>
          ${evidence.map((block) => renderEvidenceBlockHtml(block)).join('')}
          ${evidence.length > 0 ? `
            <details class="askai-raw-json" data-askai-raw-json-msg="${msgIdx}">
              <summary>Raw Verified Evidence JSON</summary>
              <div data-askai-raw-json-body></div>
            </details>
          ` : ''}
        </div>
      </details>
    `;
  }

  function populateLazyRawJson(detailsEl) {
    if (state.destroyed || !detailsEl) return;
    const bodyEl = detailsEl.querySelector?.('[data-askai-raw-json-body]');
    if (!bodyEl || detailsEl.getAttribute('data-askai-raw-loaded') === '1') return;
    const msgIdx = Number(detailsEl.getAttribute('data-askai-raw-json-msg'));
    const msg = state.messages[msgIdx];
    if (!msg || !Array.isArray(msg.evidence) || msg.redacted) return;

    const fullJson = JSON.stringify(msg.evidence, null, 2);
    const truncated = fullJson.length > MAX_RAW_JSON_PREVIEW_CHARS;
    const displayJson = truncated ? `${fullJson.slice(0, MAX_RAW_JSON_PREVIEW_CHARS)}\n… [truncated]` : fullJson;
    const sizeKb = Math.max(1, Math.round(fullJson.length / 1024));

    detailsEl.setAttribute('data-askai-raw-loaded', '1');
    bodyEl.innerHTML = `
      <div class="askai-actions" style="margin-top:5px;justify-content:space-between;width:100%;">
        <span class="askai-muted num">${truncated ? `Showing first 200 KB of ${sizeKb} KB` : `${sizeKb} KB verified JSON`}</span>
        <button type="button" class="btn sm" data-askai-action="copy-evidence-json" data-askai-index="${msgIdx}">Copy Full JSON</button>
      </div>
      <pre class="askai-json-pre">${escHtml(displayJson)}</pre>
    `;
  }

  // ==================== TAB 1: CHAT ====================

  function renderConversationsListInnerHtml() {
    const convs = Array.isArray(state.conversations) ? state.conversations : [];
    if (convs.length === 0) {
      return `<div class="askai-muted" style="padding:10px 6px;">No saved conversations yet.</div>`;
    }
    return convs.map((c) => `
      <button
        type="button"
        class="askai-conv-item ${c.id === state.activeConversationId ? 'active' : ''}"
        data-askai-action="load-conversation"
        data-askai-id="${escHtml(c.id)}"
        aria-pressed="${c.id === state.activeConversationId ? 'true' : 'false'}"
        title="${escHtml(c.title)}"
        ${state.chatBusy ? 'disabled' : ''}
      >
        <span class="askai-conv-title">${escHtml(c.title || 'Untitled chat')}</span>
        <span class="askai-conv-ts">${escHtml(fmtShortTime(c.createdAtMs))}</span>
      </button>
    `).join('');
  }

  function renderConversationsSidebarHtml() {
    return `
      <aside class="askai-conv-sidebar" aria-label="Saved Conversations">
        <div class="askai-conv-head">
          <button type="button" class="btn sm primary" data-askai-action="new-chat" ${state.chatBusy ? 'disabled' : ''}>+ New Chat</button>
          <button type="button" class="btn sm" data-askai-action="toggle-sidebar" title="Collapse conversations sidebar">Hide</button>
        </div>
        <div class="askai-conv-list" data-askai-conv-list role="navigation" aria-label="AI Conversations">
          ${renderConversationsListInnerHtml()}
        </div>
        <div class="askai-conv-foot">Read-only evidence grounded in entitled project data.</div>
      </aside>
    `;
  }

  function renderMessageThreadHtml() {
    if (state.loadingMessages) {
      return `<div class="askai-thinking" role="status"><span class="sdot cyan"></span><span>Loading conversation with live entitlement verification…</span></div>`;
    }

    if (state.messages.length === 0 && !state.chatBusy) {
      return `
        <div class="askai-welcome">
          <span class="chip cyan">ISA-95 · ISA-18.2 · OPC-UA</span>
          <div class="askai-welcome-title">Ask about your SCADA plant data</div>
          <div class="askai-welcome-sub">
            Inspect live readings, historical trends, active alarms, device inventory, and OPC-UA signal quality across all entitled tags. Strictly read-only — zero PLC writes.
          </div>
          <div class="askai-prompt-grid">
            ${QUICK_PROMPTS.map((q) => `
              <button type="button" class="askai-prompt-chip" data-askai-action="quick-prompt" data-askai-prompt="${escHtml(q)}">
                <span>${escHtml(q)}</span>
                <span class="askai-muted" aria-hidden="true">↗</span>
              </button>
            `).join('')}
          </div>
        </div>
      `;
    }

    const itemsHtml = state.messages.map((m, idx) => {
      if (m.role === 'user') {
        return `
          <article class="askai-msg user">
            <div class="askai-muted">You${m.createdAtMs ? ` · ${escHtml(fmtShortTime(m.createdAtMs))}` : ''}</div>
            <div class="askai-user-bubble">${escHtml(m.content)}</div>
          </article>
        `;
      }

      const cardClasses = [
        'askai-assistant-card',
        m.redacted ? 'is-redacted' : '',
        m.error ? 'is-error' : '',
      ].filter(Boolean).join(' ');

      const metaPieces = [];
      if (m.modelUsed) metaPieces.push(m.modelUsed);
      if (Number.isFinite(m.latencyMs)) metaPieces.push(`${m.latencyMs}ms`);
      if (m.usage?.totalTokens) metaPieces.push(`${m.usage.totalTokens} tok`);

      return `
        <article class="askai-msg assistant">
          <div class="${cardClasses}">
            <div class="askai-assistant-head">
              <div class="askai-assistant-id">
                <span class="sdot ${m.error ? 'crit' : m.redacted ? 'warn' : 'cyan'}"></span>
                <span>Ask AI</span>
                ${m.readOnlyRefusal ? '<span class="chip warn">READ-ONLY REFUSAL</span>' : ''}
                ${m.redacted ? '<span class="chip warn">REDACTED · ENTITLEMENT/RBAC REVOKED</span>' : ''}
                ${!m.redacted && m.operation && m.operation !== 'refusal' ? `<span class="chip">${escHtml(String(m.operation).toUpperCase())}</span>` : ''}
              </div>
              <div class="askai-actions">
                ${m.createdAtMs ? `<span class="askai-muted num">${escHtml(fmtShortTime(m.createdAtMs))}</span>` : ''}
              </div>
            </div>

            ${m.redacted ? `
              <div class="askai-banner warn" role="status">
                <span>Access Notice: This historical response was redacted because one or more referenced tags, devices, or features are no longer permitted under your current entitlements or RBAC role.</span>
              </div>
            ` : ''}

            ${m.error ? `
              <div style="font-size:12px;color:var(--alarm-crit);">${escHtml(m.error)}</div>
              <div class="askai-actions">
                ${m.retryQuestion ? `<button type="button" class="btn sm" data-askai-action="retry-message" data-askai-index="${idx}" ${state.chatBusy ? 'disabled' : ''}>Retry</button>` : ''}
                ${state.status?.admin !== false && CONFIG_ERROR_RE.test(m.error) ? '<button type="button" class="btn sm primary" data-askai-action="goto-settings">Open Agent Settings</button>' : ''}
              </div>
            ` : `
              <div class="askai-answer-body">${formatSafeAnswerHtml(m.content)}</div>
              ${renderEvidenceInspectorHtml(m, idx)}
              <div class="askai-msg-footer">
                <div class="askai-actions">
                  <button type="button" class="btn sm" data-askai-action="copy-message" data-askai-index="${idx}">Copy</button>
                </div>
                <span class="askai-muted num">${escHtml(metaPieces.join(' · '))}</span>
              </div>
            `}
          </div>
        </article>
      `;
    }).join('');

    const thinkingHtml = state.chatBusy
      ? `<div class="askai-thinking" role="status"><span class="sdot cyan"></span><span>Querying entitled SCADA telemetry, alarms, and project knowledge…</span></div>`
      : '';

    return `<div class="askai-thread" role="log" aria-label="Conversation" aria-live="polite">${itemsHtml}</div>${thinkingHtml}`;
  }

  function renderComposerActionSlotHtml() {
    const canSend = Boolean(state.status && !state.chatBusy && state.chatInput.trim());
    return state.chatBusy
      ? '<button type="button" class="btn sm crit" data-askai-action="stop-chat">Stop / Cancel</button>'
      : `<button type="submit" class="btn sm primary" data-askai-send-btn ${canSend ? '' : 'disabled'}>Send</button>`;
  }

  function renderChatTab() {
    if (state.destroyed) return;
    const host = getEl('[data-askai-tab-host]');
    if (!host) return;
    if (state.noActiveProject) {
      renderNoActiveProjectCard();
      return;
    }

    host.innerHTML = `
      <div class="askai-chat-shell ${state.sidebarOpen ? '' : 'sidebar-collapsed'}" data-askai-chat-shell>
        ${renderConversationsSidebarHtml()}
        <section class="askai-chat-main" aria-label="Ask AI Chat Workspace">
          <div class="askai-chat-topbar">
            <div class="askai-actions">
              ${!state.sidebarOpen ? '<button type="button" class="btn sm" data-askai-action="toggle-sidebar">Conversations</button>' : ''}
              <span class="askai-secondary" data-askai-chat-title>
                ${state.activeConversationId
                  ? escHtml(state.conversations.find((c) => c.id === state.activeConversationId)?.title || 'Active Conversation')
                  : 'New Conversation'}
              </span>
            </div>
            <div class="askai-actions">
              <button type="button" class="btn sm" data-askai-action="refresh" ${state.chatBusy ? 'disabled' : ''}>Refresh</button>
            </div>
          </div>

          <div class="askai-messages-wrap" data-askai-messages-wrap>
            ${renderMessageThreadHtml()}
          </div>

          ${state.showScrollDown && state.messages.length > 0
            ? '<button type="button" class="btn sm primary askai-scroll-btn" data-askai-action="scroll-bottom" title="Scroll to latest message">↓ Latest</button>'
            : ''}

          <div class="askai-composer-dock">
            <form class="askai-compose-form" data-askai-form="chat-compose">
              <textarea
                class="askai-compose-input"
                data-askai-composer
                rows="1"
                maxlength="4000"
                aria-label="Ask AI about this SCADA project"
                placeholder="Ask about live tag values, historical trends, active alarms, devices, or signal quality…"
              >${escHtml(state.chatInput)}</textarea>
              <div class="askai-compose-bar">
                <span class="askai-muted">Enter to send · Shift+Enter for new line · Read-only</span>
                <div class="askai-actions" data-askai-compose-actions>
                  ${renderComposerActionSlotHtml()}
                </div>
              </div>
            </form>
          </div>
        </section>
      </div>
    `;

    attachScrollWatcher();
    autoResizeComposer();
  }

  function updateChatSurgical(scrollToEnd = false) {
    if (state.destroyed || state.activeTab !== 'chat') return;
    const wrap = getEl('[data-askai-messages-wrap]');
    if (!wrap) {
      renderChatTab();
      return;
    }
    const convList = getEl('[data-askai-conv-list]');
    if (convList) {
      convList.innerHTML = renderConversationsListInnerHtml();
    }
    const titleEl = getEl('[data-askai-chat-title]');
    if (titleEl) {
      titleEl.textContent = state.activeConversationId
        ? (state.conversations.find((c) => c.id === state.activeConversationId)?.title || 'Active Conversation')
        : 'New Conversation';
    }
    wrap.innerHTML = renderMessageThreadHtml();
    const composeActions = getEl('[data-askai-compose-actions]');
    if (composeActions) {
      composeActions.innerHTML = renderComposerActionSlotHtml();
    }
    const comp = getEl('[data-askai-composer]');
    if (comp && comp.value !== state.chatInput) {
      comp.value = state.chatInput;
      autoResizeComposer();
    }
    if (scrollToEnd) {
      wrap.scrollTop = wrap.scrollHeight;
      state.showScrollDown = false;
    }
  }

  function attachScrollWatcher() {
    if (state.destroyed) return;
    // Fix #8: dedicated scrollController aborted on every re-attach so detached DOM nodes never leak in 24/7 sessions!
    const ctrl = replaceController('scrollController');
    const wrap = getEl('[data-askai-messages-wrap]');
    if (!wrap || typeof wrap.addEventListener !== 'function') return;
    wrap.addEventListener('scroll', () => {
      if (state.destroyed) return;
      const dist = (wrap.scrollHeight || 0) - (wrap.scrollTop || 0) - (wrap.clientHeight || 0);
      const shouldShow = dist > 120;
      if (shouldShow !== state.showScrollDown) {
        state.showScrollDown = shouldShow;
        const existingBtn = getEl('.askai-scroll-btn');
        if (shouldShow && !existingBtn && state.messages.length > 0) {
          const mainEl = getEl('.askai-chat-main');
          const dock = getEl('.askai-composer-dock');
          if (mainEl && dock && typeof document !== 'undefined' && document.createElement) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn sm primary askai-scroll-btn';
            btn.setAttribute('data-askai-action', 'scroll-bottom');
            btn.textContent = '↓ Latest';
            mainEl.insertBefore(btn, dock);
          }
        } else if (!shouldShow && existingBtn) {
          existingBtn.remove();
        }
      }
    }, { signal: ctrl.signal });
  }

  function autoResizeComposer() {
    if (state.destroyed) return;
    const el = getEl('[data-askai-composer]');
    if (!el || !el.style) return;
    el.style.height = 'auto';
    const nextH = Math.min(Number(el.scrollHeight || 28), 160);
    el.style.height = `${Math.max(24, nextH)}px`;
  }

  // ==================== ADMIN GATE CARD ====================

  function renderAdminGateCard(sectionTitle, description) {
    return `
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${escHtml(sectionTitle)} · Administrator Role Required</span>
          <span class="chip warn">RESTRICTED</span>
        </div>
        <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
          <div class="askai-secondary">${escHtml(description)}</div>
          <div class="askai-banner warn">
            <span>Your current SCADA user role does not include Administrator privileges. Sign in with an Administrator account to access ${escHtml(sectionTitle)}.</span>
          </div>
        </div>
      </div>
    `;
  }

  // ==================== TAB 2: AGENT SETTINGS ====================

  function renderSettingsTab() {
    if (state.destroyed) return;
    const host = getEl('[data-askai-tab-host]');
    if (!host) return;
    if (state.noActiveProject) {
      renderNoActiveProjectCard();
      return;
    }
    if (state.status?.authMode === 'mod_auth' && state.status?.admin === false) {
      host.innerHTML = renderAdminGateCard(
        'Agent Settings',
        'Configure AI provider credentials, model selection, and live connection verification for this SCADA installation.',
      );
      return;
    }

    const st = state.status || {};
    const saved = st.settings || null;
    const isPostgres = st.storageBackend === 'postgres';
    const storageEngineLabel = isPostgres ? 'PostgreSQL 16' : 'SQLite (Local PC · Zero Setup)';
    const allowedProviders = Array.isArray(st.allowedProviders) && st.allowedProviders.length > 0
      ? st.allowedProviders
      : ['openai', 'gemini'];
    const curProv = allowedProviders.includes(state.settingsProvider)
      ? state.settingsProvider
      : allowedProviders[0];
    state.settingsProvider = curProv;

    const hasKeyForCurrentProvider = Boolean(saved?.hasKey && saved?.provider === curProv);
    const keyPlaceholder = hasKeyForCurrentProvider
      ? 'Saved key encrypted (leave blank to keep current key)'
      : 'Enter provider API key';

    let testBadge = '<span class="chip warn">Untested</span>';
    if (saved?.testOk === true) testBadge = '<span class="chip ok">Verified</span>';
    else if (saved?.testOk === false) testBadge = '<span class="chip crit">Failed</span>';

    const busy = state.settingsBusy || state.modelsBusy || state.settingsTestBusy;
    const canLoadModels = !busy && (curProv === 'local' || Boolean(state.settingsApiKey.trim()) || hasKeyForCurrentProvider);
    const canSave = !busy && Boolean(state.settingsModel.trim());
    const canTest = !busy && Boolean(saved);

    const providerLabel = (p) => (p === 'openai' ? 'OpenAI' : p === 'gemini' ? 'Gemini' : 'Local (On-Prem)');

    // L14: NEVER interpolate state.settingsApiKey into the HTML value="..." attribute!
    host.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Agent Settings · Provider &amp; Model Configuration</span>
          <div class="askai-actions">
            <span class="chip cyan" data-askai-settings-storage>${escHtml(storageEngineLabel)}</span>
            ${testBadge}
            ${saved?.revision ? `<span class="chip num">REV ${Number(saved.revision)}</span>` : ''}
          </div>
        </div>
        <div class="panel-body" style="display:flex;flex-direction:column;gap:12px;">
          <div class="askai-banner info" style="padding:6px 10px;">
            <span><strong>Active Storage Engine:</strong> ${escHtml(storageEngineLabel)}${st.pgUnavailable ? ' (PostgreSQL 16 configured — fallback active until .env connects)' : ''}</span>
          </div>
          <div class="askai-secondary">
            Save your AI Provider, Model, and API Key below. API keys are encrypted at rest with AES-256-GCM on this runtime and are never echoed back to the browser.
          </div>

          ${state.settingsError ? `
            <div class="askai-banner crit" role="alert">
              <span>${escHtml(state.settingsError)}</span>
              <div class="askai-actions">
                ${saved ? `<button type="button" class="btn sm" data-askai-action="test-settings" ${busy ? 'disabled' : ''}>Retry Test</button>` : ''}
                <button type="button" class="btn sm" data-askai-action="clear-settings-msg">Dismiss</button>
              </div>
            </div>
          ` : ''}
          ${state.settingsWarnNotice ? `
            <div class="askai-banner warn" role="status">
              <span>${escHtml(state.settingsWarnNotice)}</span>
              <div class="askai-actions">
                ${saved ? `<button type="button" class="btn sm primary" data-askai-action="test-settings" ${busy ? 'disabled' : ''}>Re-test Saved Connection</button>` : ''}
                <button type="button" class="btn sm" data-askai-action="clear-settings-msg">Dismiss</button>
              </div>
            </div>
          ` : ''}
          ${state.settingsSaveNotice ? `
            <div class="askai-banner ok" role="status">
              <span>${escHtml(state.settingsSaveNotice)}</span>
              <button type="button" class="btn sm" data-askai-action="clear-settings-msg">Dismiss</button>
            </div>
          ` : ''}

          <div class="askai-grid-2">
            <div class="askai-field">
              <label for="askAiProviderSelect">AI Provider</label>
              <select id="askAiProviderSelect" class="tb-select" data-askai-input="settings-provider" ${busy ? 'disabled' : ''}>
                ${allowedProviders.map((p) => `<option value="${escHtml(p)}" ${p === curProv ? 'selected' : ''}>${escHtml(providerLabel(p))}</option>`).join('')}
              </select>
            </div>

            <div class="askai-field">
              <label for="askAiModelInput">Model ID (Manual Override)</label>
              <input id="askAiModelInput" type="text" class="input" data-askai-input="settings-model" value="${escHtml(state.settingsModel)}" placeholder="${curProv === 'gemini' ? 'e.g. gemini-2.5-flash' : curProv === 'local' ? 'e.g. llama3.1:8b' : 'e.g. gpt-4o-mini'}" ${busy ? 'disabled' : ''} />
            </div>
          </div>

          ${state.availableModels.length > 0 ? `
            <div class="askai-field">
              <label for="askAiLoadedModelsSelect">Loaded Provider Models (${state.availableModels.length})</label>
              <select id="askAiLoadedModelsSelect" class="tb-select" data-askai-input="settings-model-select" ${busy ? 'disabled' : ''}>
                <option value="">Choose a loaded model to populate Model ID…</option>
                ${state.availableModels.map((m) => `
                  <option value="${escHtml(m.id)}" ${m.id === state.settingsModel ? 'selected' : ''}>
                    ${escHtml(m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id)}
                  </option>
                `).join('')}
              </select>
            </div>
          ` : ''}

          <div class="askai-field">
            <label for="askAiApiKeyInput">Provider API Key</label>
            <input id="askAiApiKeyInput" type="password" class="input" autocomplete="new-password" data-askai-input="settings-apikey" placeholder="${escHtml(keyPlaceholder)}" ${busy ? 'disabled' : ''} />
            <span class="askai-muted">
              ${hasKeyForCurrentProvider
                ? 'An encrypted key is currently stored for this provider. Leave blank to keep it when changing models.'
                : 'Required to save or load models for cloud providers.'}
            </span>
          </div>

          <div class="askai-actions">
            <button type="button" class="btn primary" data-askai-action="save-settings" ${canSave ? '' : 'disabled'}>
              ${state.settingsBusy ? 'Saving…' : 'Save Settings'}
            </button>
            <button type="button" class="btn" data-askai-action="load-models" ${canLoadModels ? '' : 'disabled'}>
              ${state.modelsBusy ? 'Loading Models…' : 'Load Models'}
            </button>
            <button type="button" class="btn ok" data-askai-action="test-settings" ${canTest ? '' : 'disabled'}>
              ${state.settingsTestBusy ? 'Testing…' : 'Test Saved Connection'}
            </button>
          </div>

          <div class="askai-banner ${saved?.testOk === true ? 'ok' : saved?.testOk === false ? 'crit' : ''}">
            <div style="display:flex;flex-direction:column;gap:2px;">
              <div style="font-weight:700;">
                Connection Status: ${saved?.testOk === true ? 'Verified' : saved?.testOk === false ? 'Failed' : 'Untested'}
              </div>
              <div>${escHtml(saved?.testMessage || 'Connection has not been tested since settings were last saved.')}</div>
              <div class="askai-muted num">
                Last tested: ${escHtml(saved?.testedAtMs ? fmtTimestamp(saved.testedAtMs) : 'Never')}
                ${saved?.updatedAtMs ? ` · Saved: ${escHtml(fmtTimestamp(saved.updatedAtMs))}` : ''}
              </div>
            </div>
            ${saved?.testOk === false ? `<button type="button" class="btn sm" data-askai-action="test-settings" ${busy ? 'disabled' : ''}>Retry Test</button>` : ''}
          </div>
        </div>
      </div>
    `;

    // Imperatively set password field value so raw draft key never enters DOM attribute serialization
    const keyInput = getEl('[data-askai-input="settings-apikey"]');
    if (keyInput && state.settingsApiKey) {
      keyInput.value = state.settingsApiKey;
    }
  }

  // ==================== TAB 3: TAG KNOWLEDGE (PAGINATED & SURGICAL) ====================

  function buildKnowledgeRowsHtml() {
    const items = Array.isArray(state.knowledgeItems) ? state.knowledgeItems : [];
    if (state.knowledgeLoading) {
      return `<tr><td colspan="6" class="askai-muted" style="padding:16px;text-align:center;">Loading entitled tags…</td></tr>`;
    }
    if (items.length === 0) {
      return `<tr><td colspan="6" class="askai-muted" style="padding:16px;text-align:center;">No entitled tags match this filter.</td></tr>`;
    }
    return items.map((t) => {
      const hasNotes = Boolean((t.engineeringNotes && t.engineeringNotes.trim()) || (t.operationalContext && t.operationalContext.trim()));
      const isSel = t.tagKey === state.selectedTagKey;
      return `
        <tr class="askai-kn-row ${isSel ? 'selected' : ''}" data-askai-action="select-tag" data-askai-tagkey="${escHtml(t.tagKey)}">
          <td><code>${escHtml(t.tagKey)}</code></td>
          <td>${escHtml(t.deviceName || t.deviceKey || '—')}</td>
          <td>${escHtml(t.assetPath || t.assetName || '—')}</td>
          <td>${escHtml(t.unit || '—')}</td>
          <td class="num">${escHtml(t.dataType || '—')}</td>
          <td>${hasNotes ? '<span class="chip ok">NOTES</span>' : '<span class="askai-muted">—</span>'}</td>
        </tr>
      `;
    }).join('');
  }

  function buildKnowledgePagerHtml() {
    const total = Number(state.knowledgeTotal || 0);
    const totalEntitled = Number(state.knowledgeTotalEntitled || state.status?.entitledTagCount || 0);
    const items = Array.isArray(state.knowledgeItems) ? state.knowledgeItems : [];
    const startIdx = total === 0 ? 0 : state.knowledgeOffset + 1;
    const endIdx = Math.min(state.knowledgeOffset + items.length, total);
    const hasPrev = state.knowledgeOffset > 0;
    const hasNext = state.knowledgeOffset + state.knowledgeLimit < total;

    return `
      <span>Showing <strong>${startIdx}–${endIdx}</strong> of <strong>${total}</strong> matching entitled tags (${totalEntitled} total entitled)</span>
      <div class="askai-actions">
        <button type="button" class="btn sm" data-askai-action="knowledge-prev" ${!hasPrev || state.knowledgeLoading ? 'disabled' : ''}>Previous</button>
        <button type="button" class="btn sm" data-askai-action="knowledge-next" ${!hasNext || state.knowledgeLoading ? 'disabled' : ''}>Next</button>
      </div>
    `;
  }

  function buildKnowledgeEditorInnerHtml() {
    const selectedItem = state.knowledgeItems.find((it) => it.tagKey === state.selectedTagKey) ||
      (state.selectedTagKey ? { tagKey: state.selectedTagKey, tagId: state.selectedTagId } : null);

    return `
      <div class="panel-head">
        <span class="pane-title">Tag Knowledge Editor</span>
        ${selectedItem ? `<span class="chip cyan">${escHtml(selectedItem.tagKey)}</span>` : '<span class="chip">Select a Tag</span>'}
      </div>
      <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
        ${state.knowledgeError ? `<div class="askai-banner crit" role="alert"><span>${escHtml(state.knowledgeError)}</span></div>` : ''}
        ${state.knowledgeMessage ? `<div class="askai-banner ok" role="status"><span>${escHtml(state.knowledgeMessage)}</span></div>` : ''}

        ${selectedItem ? `
          <div class="askai-actions">
            ${selectedItem.deviceName || selectedItem.deviceKey ? `<span class="chip">Device: ${escHtml(selectedItem.deviceName || selectedItem.deviceKey)}</span>` : ''}
            ${selectedItem.assetPath ? `<span class="chip">Asset: ${escHtml(selectedItem.assetPath)}</span>` : ''}
            ${selectedItem.unit ? `<span class="chip cyan">Unit: ${escHtml(selectedItem.unit)}</span>` : ''}
            ${selectedItem.dataType ? `<span class="chip">${escHtml(selectedItem.dataType)}</span>` : ''}
            ${state.knowledgeDirty ? '<span class="chip warn">UNSAVED EDITS</span>' : ''}
          </div>

          <div class="askai-field">
            <label for="askAiEngNotes">Engineering Notes (Aliases, Equipment Role, Meaning)</label>
            <textarea
              id="askAiEngNotes"
              class="textarea"
              rows="5"
              maxlength="4000"
              data-askai-input="edit-eng-notes"
              placeholder="Describe equipment role, local language aliases, engineering meaning…"
              ${state.knowledgeSaving ? 'disabled' : ''}
            >${escHtml(state.editEngNotes)}</textarea>
          </div>

          <div class="askai-field">
            <label for="askAiOpContext">Operational Context (Status Codes, Operating Bounds)</label>
            <textarea
              id="askAiOpContext"
              class="textarea"
              rows="5"
              maxlength="4000"
              data-askai-input="edit-op-context"
              placeholder="e.g. 0=Stopped, 1=Running, 2=Fault; normal operating range 40-75 C…"
              ${state.knowledgeSaving ? 'disabled' : ''}
            >${escHtml(state.editOpContext)}</textarea>
          </div>

          <div class="askai-actions">
            <button type="button" class="btn primary" data-askai-action="save-knowledge" ${state.knowledgeSaving ? 'disabled' : ''}>
              ${state.knowledgeSaving ? 'Saving…' : 'Save Knowledge'}
            </button>
            <span class="askai-muted">Retrieval refreshes immediately on the next question.</span>
          </div>
        ` : `
          <div class="askai-muted" style="padding:18px 6px;text-align:center;">
            Click any tag row on the left to add engineering notes, aliases, and operational context.
          </div>
        `}
      </div>
    `;
  }

  function updateKnowledgeListOnly() {
    if (state.destroyed || state.activeTab !== 'knowledge') return;
    const total = Number(state.knowledgeTotal || 0);
    const totalEntitled = Number(state.knowledgeTotalEntitled || state.status?.entitledTagCount || 0);
    const items = Array.isArray(state.knowledgeItems) ? state.knowledgeItems : [];
    const startIdx = total === 0 ? 0 : state.knowledgeOffset + 1;
    const endIdx = Math.min(state.knowledgeOffset + items.length, total);

    const titleEl = getEl('[data-askai-knowledge-title]');
    const countEl = getEl('[data-askai-knowledge-count]');
    const tbodyEl = getEl('[data-askai-knowledge-tbody]');
    const pagerEl = getEl('[data-askai-knowledge-pager]');
    const clearSlot = getEl('[data-askai-knowledge-clear-slot]');

    if (!tbodyEl || !pagerEl) {
      renderKnowledgeTab();
      return;
    }
    if (titleEl) titleEl.textContent = `Entitled Project Tags (Paginated · All ${totalEntitled} Tags)`;
    if (countEl) countEl.textContent = `Showing ${startIdx}–${endIdx} of ${total}`;
    tbodyEl.innerHTML = buildKnowledgeRowsHtml();
    pagerEl.innerHTML = buildKnowledgePagerHtml();
    if (clearSlot) {
      clearSlot.innerHTML = state.knowledgeSearch
        ? '<button type="button" class="btn sm" data-askai-action="clear-knowledge-search">Clear</button>'
        : '';
    }
  }

  function updateKnowledgeEditorOnly() {
    if (state.destroyed || state.activeTab !== 'knowledge') return;
    const editorHost = getEl('[data-askai-knowledge-editor-host]');
    if (!editorHost) {
      renderKnowledgeTab();
      return;
    }
    editorHost.innerHTML = buildKnowledgeEditorInnerHtml();
  }

  function renderKnowledgeTab() {
    if (state.destroyed) return;
    const host = getEl('[data-askai-tab-host]');
    if (!host) return;
    if (state.noActiveProject) {
      renderNoActiveProjectCard();
      return;
    }
    if (state.status?.authMode === 'mod_auth' && state.status?.admin === false) {
      host.innerHTML = renderAdminGateCard(
        'Project Tag Knowledge',
        'Document engineering meanings, equipment roles, aliases, and operational bounds across all entitled project tags.',
      );
      return;
    }

    const total = Number(state.knowledgeTotal || 0);
    const totalEntitled = Number(state.knowledgeTotalEntitled || state.status?.entitledTagCount || 0);
    const items = Array.isArray(state.knowledgeItems) ? state.knowledgeItems : [];
    const startIdx = total === 0 ? 0 : state.knowledgeOffset + 1;
    const endIdx = Math.min(state.knowledgeOffset + items.length, total);

    host.innerHTML = `
      <div class="askai-knowledge-layout" data-askai-knowledge-shell>
        <div class="panel">
          <div class="panel-head">
            <span class="pane-title" data-askai-knowledge-title>Entitled Project Tags (Paginated · All ${totalEntitled} Tags)</span>
            <span class="chip num" data-askai-knowledge-count>Showing ${startIdx}–${endIdx} of ${total}</span>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;padding:8px;">
            <form class="askai-actions" style="width:100%;" data-askai-form="knowledge-search">
              <input
                type="search"
                class="input"
                style="flex:1 1 200px;height:28px;"
                data-askai-input="knowledge-search"
                value="${escHtml(state.knowledgeSearch)}"
                placeholder="Search tag key, device, asset path, unit, or notes…"
                aria-label="Search entitled tags"
              />
              <button type="submit" class="btn sm primary">Search</button>
              <span data-askai-knowledge-clear-slot>
                ${state.knowledgeSearch ? '<button type="button" class="btn sm" data-askai-action="clear-knowledge-search">Clear</button>' : ''}
              </span>
            </form>

            <div class="askai-ev-table-wrap">
              <table class="askai-ev-table">
                <thead>
                  <tr>
                    <th>Tag Key</th>
                    <th>Device</th>
                    <th>Asset Path</th>
                    <th>Unit</th>
                    <th>Type</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody data-askai-knowledge-tbody>${buildKnowledgeRowsHtml()}</tbody>
              </table>
            </div>
          </div>
          <div class="askai-pager" data-askai-knowledge-pager>
            ${buildKnowledgePagerHtml()}
          </div>
        </div>

        <div class="panel" data-askai-knowledge-editor-host>
          ${buildKnowledgeEditorInnerHtml()}
        </div>
      </div>
    `;
  }

  // ==================== TAB 4: HANDOVER CLEANUP ====================

  function renderCleanTab() {
    if (state.destroyed) return;
    const host = getEl('[data-askai-tab-host]');
    if (!host) return;
    if (state.noActiveProject) {
      renderNoActiveProjectCard();
      return;
    }

    const res = state.lastCleanResult;
    const clearedEntries = res?.cleared && typeof res.cleared === 'object'
      ? Object.entries(res.cleared)
      : [];

    // M10: Always show lastCleanResult ABOVE the Admin Gate so post-factory-reset cleared counts stay visible!
    const resultCardHtml = res ? `
      <div class="panel" style="border-color:var(--status-ok-border);">
        <div class="panel-head">
          <span class="pane-title">Handover Cleanup Completed (${escHtml(String(res.mode || '').toUpperCase())})</span>
          <span class="chip ok">CLEANED</span>
        </div>
        <div class="panel-body" style="display:flex;flex-direction:column;gap:8px;">
          <div style="font-size:12px;">${escHtml(res.message || 'Cleanup complete.')}</div>
          ${clearedEntries.length > 0 ? `
            <div class="askai-stat-grid">
              ${clearedEntries.map(([k, v]) => `
                <div class="askai-stat-item">
                  <span class="askai-muted">${escHtml(k)}</span>
                  <strong class="num">${escHtml(fmtVal(v))}</strong>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      </div>
    ` : '';

    if (state.status?.authMode === 'mod_auth' && state.status?.admin === false) {
      host.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${resultCardHtml}
          ${renderAdminGateCard(
            'Client Handover Cleanup',
            'Clean pre-commissioning test telemetry, alarms, AI chats, or execute a full factory reset before client handover.',
          )}
        </div>
      `;
      return;
    }

    host.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${state.cleanError ? `<div class="askai-banner crit" role="alert"><span>${escHtml(state.cleanError)}</span></div>` : ''}
        ${resultCardHtml}

        <div class="askai-grid-2">
          <div class="askai-clean-card">
            <div class="askai-clean-body">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <strong style="font-size:13px;">Clear Test Telemetry &amp; Chats</strong>
                <span class="chip warn">MODE: TELEMETRY</span>
              </div>
              <div class="askai-secondary">
                Removes pre-handover test historian samples, rollups, quality gaps, alarms, AI conversations, and messages for this project.
              </div>
              <div class="askai-muted">
                <strong>Preserved:</strong> Project design, devices, tags, tag engineering notes, and saved AI Agent Settings.
              </div>
              <label class="askai-check-label">
                <input type="checkbox" data-askai-check="clean-telemetry" ${state.cleanTelemetryChecked ? 'checked' : ''} ${state.cleanBusy ? 'disabled' : ''} />
                <span>I confirm permanently clearing test telemetry, alarms, and AI chats for this project.</span>
              </label>
            </div>
            <div class="askai-clean-foot">
              <span class="askai-muted">Two-step confirmation required</span>
              <button type="button" class="btn warn" data-askai-action="run-clean-telemetry" ${!state.cleanTelemetryChecked || state.cleanBusy ? 'disabled' : ''}>
                ${state.cleanBusy ? 'Cleaning…' : 'Clear Test Telemetry & Chats'}
              </button>
            </div>
          </div>

          <div class="askai-clean-card danger">
            <div class="askai-clean-body">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <strong style="font-size:13px;">Factory Reset for Client Handover</strong>
                <span class="chip crit">MODE: FACTORY</span>
              </div>
              <div class="askai-secondary">
                Permanently removes test telemetry, alarms, AI conversations, tag knowledge notes, saved AI provider settings &amp; API key, and the local encryption key.
              </div>
              <div class="askai-muted">
                <strong>Post-Reset:</strong> Saved AI provider settings and API keys are wiped so the client can enter their own API key on-site.
              </div>
              <label class="askai-check-label">
                <input type="checkbox" data-askai-check="clean-factory" ${state.cleanFactoryChecked ? 'checked' : ''} ${state.cleanBusy ? 'disabled' : ''} />
                <span>I confirm executing a permanent Factory Reset for client handover.</span>
              </label>
            </div>
            <div class="askai-clean-foot">
              <span class="askai-muted">Two-step confirmation required</span>
              <button type="button" class="btn crit" data-askai-action="run-clean-factory" ${!state.cleanFactoryChecked || state.cleanBusy ? 'disabled' : ''}>
                ${state.cleanBusy ? 'Resetting…' : 'Factory Reset for Client Handover'}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderActiveTab() {
    if (state.destroyed) return;
    if (state.noActiveProject) {
      renderNoActiveProjectCard();
      return;
    }
    if (state.activeTab === 'settings') renderSettingsTab();
    else if (state.activeTab === 'knowledge') renderKnowledgeTab();
    else if (state.activeTab === 'clean') renderCleanTab();
    else renderChatTab();
  }

  function renderAll() {
    if (state.destroyed) return;
    renderHeader();
    renderFeedback();
    renderActiveTab();
  }

  // ==================== DATA & ACTION CONTROLLERS ====================

  async function refreshStatusAndConversations() {
    if (state.destroyed) return;
    state.projectId = resolveProjectId();

    // Fix #7: Builder mode with no active project renders clean neutral empty state instead of false Offline error!
    if (!state.projectId && state.mode !== 'standalone') {
      state.noActiveProject = true;
      state.loadingStatus = false;
      state.status = null;
      state.error = '';
      renderAll();
      return;
    }

    state.noActiveProject = false;
    state.loadingStatus = true;
    const seq = ++state.statusSeq;
    const ctrl = replaceController('statusController');
    renderHeader();

    try {
      const statusRes = await apiRequest('status', { method: 'GET', controller: ctrl });
      if (state.destroyed || seq !== state.statusSeq) return;
      state.status = statusRes;
      state.loadingStatus = false;
      state.error = '';

      // M11: Never clobber an admin's dirty settings edits during background status refresh!
      if (statusRes.settings && !state.settingsDirty) {
        state.settingsProvider = statusRes.settings.provider || 'openai';
        state.settingsModel = statusRes.settings.model || '';
      }

      try {
        const convRes = await apiRequest('conversations', { method: 'GET', controller: ctrl });
        if (!state.destroyed && seq === state.statusSeq) {
          state.conversations = Array.isArray(convRes.conversations) ? convRes.conversations : [];
        }
      } catch {
        // Non-fatal if conversations cannot load yet
      }

      if (state.destroyed || seq !== state.statusSeq) return;
      renderHeader();
      renderFeedback();
      if (state.activeTab === 'chat') updateChatSurgical(false);
      else if (state.activeTab === 'settings') renderSettingsTab();
      else if (state.activeTab === 'knowledge') {
        if (state.status?.admin !== false) {
          if (getEl('[data-askai-knowledge-shell]')) updateKnowledgeListOnly();
          else renderKnowledgeTab();
        } else {
          renderKnowledgeTab();
        }
      } else {
        renderCleanTab();
      }
    } catch (err) {
      if (state.destroyed || seq !== state.statusSeq || err?.name === 'AbortError') return;
      state.loadingStatus = false;
      state.error = err?.message || 'Unable to connect to Ask AI service.';
      renderAll();
    }
  }

  async function loadConversationMessages(conversationId) {
    if (state.destroyed || !conversationId || state.chatBusy) return;
    const seq = ++state.messagesSeq;
    const ctrl = replaceController('messagesController');
    state.loadingMessages = true;
    state.error = '';
    state.activeConversationId = conversationId;
    if (state.activeTab === 'chat') updateChatSurgical(false);

    try {
      const res = await apiRequest('messages', {
        method: 'GET',
        query: { id: conversationId },
        controller: ctrl,
      });
      if (state.destroyed || seq !== state.messagesSeq) return;
      state.messages = (Array.isArray(res.messages) ? res.messages : [])
        .map(normalizeMessageRecord)
        .filter(Boolean);
      state.loadingMessages = false;
      if (state.activeTab === 'chat') {
        updateChatSurgical(true);
      }
    } catch (err) {
      if (state.destroyed || seq !== state.messagesSeq || err?.name === 'AbortError') return;
      state.loadingMessages = false;
      state.error = err?.message || 'Failed to load conversation messages.';
      renderFeedback();
      if (state.activeTab === 'chat') updateChatSurgical(false);
    }
  }

  async function sendChatQuestion(retryQuestion = null) {
    if (state.destroyed) return;
    const question = String(retryQuestion !== null ? retryQuestion : state.chatInput).trim();
    if (!question || state.chatBusy) return;

    state.error = '';
    state.notice = '';
    state.messagesSeq += 1;
    abortSafe(state.messagesController);
    state.messagesController = null;
    state.loadingMessages = false;
    state.chatBusy = true;

    if (retryQuestion !== null) {
      if (state.messages.length > 0 && state.messages[state.messages.length - 1].error) {
        state.messages = state.messages.slice(0, -1);
      }
    } else {
      state.chatInput = '';
      state.messages = [
        ...state.messages,
        {
          role: 'user',
          content: question,
          createdAtMs: Date.now(),
        },
      ];
    }

    const ctrl = replaceController('chatController');
    renderFeedback();
    if (state.activeTab === 'chat') updateChatSurgical(true);

    try {
      const res = await apiRequest('chat', {
        method: 'POST',
        body: {
          question,
          ...(state.activeConversationId ? { conversationId: state.activeConversationId } : {}),
        },
        controller: ctrl,
      });
      if (state.destroyed) return;

      const assistantMsg = normalizeMessageRecord({
        role: 'assistant',
        content: res.answer,
        evidence: res.evidence,
        coverage: res.coverage,
        operation: res.operation,
        scopeKind: res.scopeKind,
        readOnlyRefusal: res.readOnlyRefusal,
        modelUsed: res.modelUsed,
        usage: res.usage,
        latencyMs: res.latencyMs,
        createdAtMs: Date.now(),
      });
      state.messages = [...state.messages, assistantMsg];
      if (res.conversationId) {
        state.activeConversationId = res.conversationId;
      }

      try {
        const convRes = await apiRequest('conversations', { method: 'GET' });
        if (!state.destroyed && Array.isArray(convRes.conversations)) {
          state.conversations = convRes.conversations;
        }
      } catch {
        // Non-fatal
      }
    } catch (err) {
      if (state.destroyed) return;
      if (err?.name === 'AbortError') {
        state.notice = 'Generation stopped by user.';
      } else {
        const msg = err?.message || 'Ask AI request failed.';
        state.error = msg;
        state.messages = [
          ...state.messages,
          normalizeMessageRecord({
            role: 'assistant',
            content: msg,
            error: msg,
            retryQuestion: question,
            createdAtMs: Date.now(),
          }),
        ];
      }
    } finally {
      if (state.chatController === ctrl) {
        state.chatController = null;
      }
      if (!state.destroyed) {
        state.chatBusy = false;
        renderHeader();
        renderFeedback();
        if (state.activeTab === 'chat') {
          updateChatSurgical(true);
        }
      }
    }
  }

  function stopChatGeneration() {
    abortSafe(state.chatController);
    state.chatController = null;
  }

  async function handleLoadModels() {
    if (state.destroyed) return;
    const reqProvider = state.settingsProvider;
    const seq = ++state.modelsSeq;
    const ctrl = replaceController('modelsController');
    state.modelsBusy = true;
    state.settingsError = '';
    state.settingsWarnNotice = '';
    state.settingsSaveNotice = '';
    if (state.activeTab === 'settings') renderSettingsTab();

    try {
      const body = { provider: reqProvider };
      if (state.settingsApiKey.trim()) body.apiKey = state.settingsApiKey.trim();
      const res = await apiRequest('models', { method: 'POST', body, controller: ctrl });
      if (state.destroyed || seq !== state.modelsSeq || state.settingsProvider !== reqProvider) return;

      const models = Array.isArray(res.models) ? res.models : [];
      state.availableModels = models;
      if (models.length > 0 && !state.settingsModel.trim()) {
        state.settingsModel = models[0].id;
      }
      state.settingsSaveNotice = models.length > 0
        ? `Loaded ${models.length} compatible model(s). Select a model, save settings, then test the connection.`
        : 'No compatible models returned. Enter a Model ID manually.';
    } catch (err) {
      if (state.destroyed || seq !== state.modelsSeq || state.settingsProvider !== reqProvider || err?.name === 'AbortError') return;
      state.settingsError = err?.message || 'Failed to load models.';
    } finally {
      if (!state.destroyed && seq === state.modelsSeq) {
        state.modelsBusy = false;
        if (state.activeTab === 'settings') renderSettingsTab();
      }
    }
  }

  async function handleSaveSettings() {
    if (state.destroyed) return;
    state.settingsBusy = true;
    state.settingsError = '';
    state.settingsWarnNotice = '';
    state.settingsSaveNotice = '';
    if (state.activeTab === 'settings') renderSettingsTab();
    try {
      const body = {
        provider: state.settingsProvider,
        model: state.settingsModel.trim(),
      };
      if (state.settingsApiKey.trim()) {
        body.apiKey = state.settingsApiKey.trim();
      }
      const res = await apiRequest('settings', { method: 'POST', body });
      if (state.destroyed) return;
      state.settingsApiKey = '';
      state.settingsDirty = false;
      state.settingsSaveNotice =
        res.message || 'Settings saved. Previous verification was cleared — run Test Saved Connection.';
      if (res.settings && state.status) {
        state.status = { ...state.status, settings: res.settings };
      }
      await refreshStatusAndConversations();
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      state.settingsError = err?.message || 'Failed to save provider settings.';
    } finally {
      if (!state.destroyed) {
        state.settingsBusy = false;
        renderHeader();
        if (state.activeTab === 'settings') renderSettingsTab();
      }
    }
  }

  async function handleTestSettings() {
    if (state.destroyed) return;
    state.settingsTestBusy = true;
    state.settingsError = '';
    state.settingsWarnNotice = '';
    state.settingsSaveNotice = '';
    if (state.activeTab === 'settings') renderSettingsTab();
    try {
      const res = await apiRequest('test', { method: 'POST', body: {} });
      if (state.destroyed) return;
      if (res.settings && state.status) {
        state.status = { ...state.status, settings: res.settings };
      }
      if (res.staleRaceSkipped === true) {
        state.settingsWarnNotice =
          res.message || 'Settings were modified while the connection test was running. Please re-test the latest saved settings.';
      } else {
        state.settingsSaveNotice = res.message || 'Connection verified.';
      }
      await refreshStatusAndConversations();
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      // Fix #2: Handle HTTP 200 `{ ok: false, staleRaceSkipped: true, message, settings }` gracefully!
      if (err?.data?.staleRaceSkipped === true) {
        if (err.data.settings && state.status) {
          state.status = { ...state.status, settings: err.data.settings };
        }
        state.settingsWarnNotice =
          err.data.message || 'Settings were modified while the connection test was running. Please re-test the latest saved settings.';
      } else {
        state.settingsError = err?.message || 'Connection test failed.';
      }
      await refreshStatusAndConversations();
    } finally {
      if (!state.destroyed) {
        state.settingsTestBusy = false;
        renderHeader();
        if (state.activeTab === 'settings') renderSettingsTab();
      }
    }
  }

  async function loadKnowledgePage() {
    if (state.destroyed || state.status?.admin === false) return;
    const seq = ++state.knowledgeSeq;
    const ctrl = replaceController('knowledgeController');
    state.knowledgeLoading = true;
    state.knowledgeError = '';
    if (state.activeTab === 'knowledge') {
      if (getEl('[data-askai-knowledge-shell]')) updateKnowledgeListOnly();
      else renderKnowledgeTab();
    }

    try {
      const res = await apiRequest('knowledge', {
        method: 'GET',
        query: {
          search: state.knowledgeSearch.trim() || undefined,
          limit: state.knowledgeLimit,
          offset: state.knowledgeOffset,
        },
        controller: ctrl,
      });
      if (state.destroyed || seq !== state.knowledgeSeq) return;
      state.knowledgeItems = Array.isArray(res.items) ? res.items : [];
      state.knowledgeTotal = Number(res.total ?? state.knowledgeItems.length);
      state.knowledgeTotalEntitled = Number(res.totalEntitledTagCount ?? state.knowledgeTotal);
      state.knowledgeLoadedOnce = true;

      // Fix #5: NEVER overwrite unsaved dirty editor notes during background search/page refresh!
      if (state.selectedTagKey && !state.knowledgeDirty) {
        const match = state.knowledgeItems.find((t) => t.tagKey === state.selectedTagKey);
        if (match) {
          state.selectedTagId = match.tagId ?? null;
          state.editEngNotes = match.engineeringNotes || '';
          state.editOpContext = match.operationalContext || '';
        }
      }
    } catch (err) {
      if (state.destroyed || seq !== state.knowledgeSeq || err?.name === 'AbortError') return;
      state.knowledgeError = err?.message || 'Failed to load project tag knowledge.';
    } finally {
      if (!state.destroyed && seq === state.knowledgeSeq) {
        state.knowledgeLoading = false;
        if (state.activeTab === 'knowledge') {
          if (getEl('[data-askai-knowledge-shell]')) {
            updateKnowledgeListOnly();
            if (!state.knowledgeDirty) updateKnowledgeEditorOnly();
          } else {
            renderKnowledgeTab();
          }
        }
      }
    }
  }

  async function handleSaveKnowledge() {
    if (state.destroyed || !state.selectedTagKey) return;
    const savedKey = state.selectedTagKey;
    const savedEng = state.editEngNotes;
    const savedOp = state.editOpContext;
    state.knowledgeSaving = true;
    state.knowledgeError = '';
    state.knowledgeMessage = '';
    if (state.activeTab === 'knowledge') updateKnowledgeEditorOnly();

    try {
      const res = await apiRequest('knowledge', {
        method: 'POST',
        body: {
          tagId: state.selectedTagId,
          tagKey: savedKey,
          engineeringNotes: savedEng,
          operationalContext: savedOp,
        },
      });
      if (state.destroyed) return;
      state.knowledgeDirty = false;
      state.knowledgeMessage =
        res.message || 'Tag knowledge saved. Retrieval refreshes immediately on the next question.';
      const idx = state.knowledgeItems.findIndex((t) => t.tagKey === savedKey);
      if (idx >= 0) {
        state.knowledgeItems[idx] = {
          ...state.knowledgeItems[idx],
          engineeringNotes: savedEng,
          operationalContext: savedOp,
        };
      }
      toast('Tag knowledge saved');
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      state.knowledgeError = err?.message || 'Failed to save tag knowledge.';
    } finally {
      if (!state.destroyed) {
        state.knowledgeSaving = false;
        if (state.activeTab === 'knowledge') {
          updateKnowledgeListOnly();
          updateKnowledgeEditorOnly();
        }
      }
    }
  }

  async function handleRunClean(modeName) {
    if (state.destroyed) return;
    state.cleanBusy = true;
    state.cleanError = '';
    if (state.activeTab === 'clean') renderCleanTab();
    try {
      const res = await apiRequest('clean', {
        method: 'POST',
        body: { mode: modeName, confirm: true },
      });
      if (state.destroyed) return;
      state.lastCleanResult = res;
      state.cleanTelemetryChecked = false;
      state.cleanFactoryChecked = false;
      state.conversations = [];
      state.activeConversationId = '';
      state.messages = [];

      if (modeName === 'factory') {
        state.settingsApiKey = '';
        state.settingsModel = '';
        state.settingsDirty = false;
        state.availableModels = [];
        state.selectedTagKey = '';
        state.selectedTagId = null;
        state.editEngNotes = '';
        state.editOpContext = '';
        state.knowledgeDirty = false;
        state.knowledgeItems = [];
        state.knowledgeLoadedOnce = false;
        state.notice = res.message || 'Factory reset complete. Ready for client handover.';
      } else {
        state.notice = res.message || 'Test telemetry and chats cleared.';
      }

      await refreshStatusAndConversations();
      if (state.destroyed) return;
      toast(modeName === 'factory' ? 'Factory reset complete' : 'Test telemetry & chats cleared');
    } catch (err) {
      if (state.destroyed || err?.name === 'AbortError') return;
      state.cleanError = err?.message || 'Handover cleanup failed.';
    } finally {
      if (!state.destroyed) {
        state.cleanBusy = false;
        renderAll();
      }
    }
  }

  // ==================== DELEGATED EVENT LISTENERS ====================

  function bindEvents() {
    const sig = state.rootController.signal;

    // Capture-phase toggle listener for lazy Raw Evidence JSON rendering (Fix #6 — <details> toggle does not bubble!)
    pane.addEventListener('toggle', (e) => {
      safeRun(() => {
        const el = e.target;
        if (el?.hasAttribute?.('data-askai-raw-json-msg') && el.open) {
          populateLazyRawJson(el);
        }
      });
    }, { capture: true, signal: sig });

    pane.addEventListener('click', (e) => {
      safeRun(() => {
        const target = e.target;
        const tabBtn = target?.closest?.('[data-askai-tab]');
        if (tabBtn) {
          const nextTab = tabBtn.getAttribute('data-askai-tab');
          if (nextTab && nextTab !== state.activeTab) {
            state.activeTab = nextTab;
            renderAll();
            if (nextTab === 'knowledge' && state.status?.admin !== false && !state.knowledgeLoadedOnce) {
              void loadKnowledgePage();
            }
          }
          return;
        }

        const actEl = target?.closest?.('[data-askai-action]');
        if (!actEl) return;
        const act = actEl.getAttribute('data-askai-action');

        if (act === 'boundary-retry') {
          state.fatalUiError = '';
          mountShell();
          renderAll();
          return;
        }
        if (act === 'open-projects') {
          if (typeof ctx?.setView === 'function') ctx.setView('existing-projects');
          else if (typeof ctx?.navigate === 'function') ctx.navigate('existing-projects');
          return;
        }
        if (act === 'refresh') {
          state.error = '';
          void refreshStatusAndConversations();
          return;
        }
        if (act === 'clear-feedback') {
          state.error = '';
          state.notice = '';
          renderFeedback();
          return;
        }
        if (act === 'clear-settings-msg') {
          state.settingsError = '';
          state.settingsWarnNotice = '';
          state.settingsSaveNotice = '';
          renderSettingsTab();
          return;
        }
        if (act === 'goto-settings') {
          state.activeTab = 'settings';
          renderAll();
          return;
        }
        if (act === 'toggle-sidebar') {
          state.sidebarOpen = !state.sidebarOpen;
          renderChatTab();
          return;
        }
        if (act === 'new-chat') {
          if (state.chatBusy) return;
          state.messagesSeq += 1;
          abortSafe(state.messagesController);
    state.messagesController = null;
          state.loadingMessages = false;
          state.activeConversationId = '';
          state.messages = [];
          state.chatInput = '';
          state.error = '';
          renderFeedback();
          updateChatSurgical(false);
          getEl('[data-askai-composer]')?.focus?.();
          return;
        }
        if (act === 'load-conversation') {
          const id = actEl.getAttribute('data-askai-id');
          if (id) void loadConversationMessages(id);
          return;
        }
        if (act === 'quick-prompt') {
          const promptText = actEl.getAttribute('data-askai-prompt') || '';
          state.chatInput = promptText;
          const comp = getEl('[data-askai-composer]');
          if (comp) {
            comp.value = promptText;
            autoResizeComposer();
            comp.focus?.();
          }
          const sendBtn = getEl('[data-askai-send-btn]');
          if (sendBtn) sendBtn.disabled = !Boolean(state.status && !state.chatBusy && promptText.trim());
          return;
        }
        if (act === 'stop-chat') {
          stopChatGeneration();
          return;
        }
        if (act === 'copy-message') {
          const idx = Number(actEl.getAttribute('data-askai-index'));
          const msg = state.messages[idx];
          if (!msg) return;
          // M11: Update ONLY the clicked button text so open <details> Evidence Inspectors NEVER collapse!
          void copyTextSafe(msg.content).then((ok) => {
            if (!ok || state.destroyed) return;
            actEl.textContent = 'Copied';
            scheduleTimer(() => {
              actEl.textContent = 'Copy';
            }, 2000);
          });
          return;
        }
        if (act === 'copy-evidence-json') {
          const idx = Number(actEl.getAttribute('data-askai-index'));
          const msg = state.messages[idx];
          if (!msg || !Array.isArray(msg.evidence) || msg.redacted) return;
          const raw = JSON.stringify(msg.evidence, null, 2);
          void copyTextSafe(raw).then((ok) => {
            if (!ok || state.destroyed) return;
            actEl.textContent = 'Copied JSON';
            scheduleTimer(() => {
              actEl.textContent = 'Copy Full JSON';
            }, 2000);
          });
          return;
        }
        if (act === 'retry-message') {
          const idx = Number(actEl.getAttribute('data-askai-index'));
          const msg = state.messages[idx];
          if (msg?.retryQuestion) {
            void sendChatQuestion(msg.retryQuestion);
          }
          return;
        }
        if (act === 'scroll-bottom') {
          const wrap = getEl('[data-askai-messages-wrap]');
          if (wrap) {
            wrap.scrollTop = wrap.scrollHeight;
            state.showScrollDown = false;
            getEl('.askai-scroll-btn')?.remove?.();
          }
          return;
        }
        if (act === 'load-models') {
          void handleLoadModels();
          return;
        }
        if (act === 'save-settings') {
          void handleSaveSettings();
          return;
        }
        if (act === 'test-settings') {
          void handleTestSettings();
          return;
        }
        if (act === 'clear-knowledge-search') {
          state.knowledgeSearch = '';
          state.knowledgeOffset = 0;
          const searchInp = getEl('[data-askai-input="knowledge-search"]');
          if (searchInp) searchInp.value = '';
          void loadKnowledgePage();
          return;
        }
        if (act === 'knowledge-prev') {
          state.knowledgeOffset = Math.max(0, state.knowledgeOffset - state.knowledgeLimit);
          void loadKnowledgePage();
          return;
        }
        if (act === 'knowledge-next') {
          if (state.knowledgeOffset + state.knowledgeLimit < state.knowledgeTotal) {
            state.knowledgeOffset += state.knowledgeLimit;
            void loadKnowledgePage();
          }
          return;
        }
        if (act === 'select-tag') {
          const tagKey = actEl.getAttribute('data-askai-tagkey') || '';
          const match = state.knowledgeItems.find((t) => t.tagKey === tagKey);
          if (match) {
            state.selectedTagKey = match.tagKey;
            state.selectedTagId = match.tagId ?? null;
            state.editEngNotes = match.engineeringNotes || '';
            state.editOpContext = match.operationalContext || '';
            state.knowledgeDirty = false;
            state.knowledgeMessage = '';
            state.knowledgeError = '';
            updateKnowledgeListOnly();
            updateKnowledgeEditorOnly();
          }
          return;
        }
        if (act === 'save-knowledge') {
          void handleSaveKnowledge();
          return;
        }
        if (act === 'run-clean-telemetry') {
          if (state.cleanTelemetryChecked) void handleRunClean('telemetry');
          return;
        }
        if (act === 'run-clean-factory') {
          if (state.cleanFactoryChecked) void handleRunClean('factory');
        }
      });
    }, { signal: sig });

    pane.addEventListener('submit', (e) => {
      safeRun(() => {
        const form = e.target?.closest?.('[data-askai-form]');
        if (!form) return;
        e.preventDefault();
        const formKind = form.getAttribute('data-askai-form');
        if (formKind === 'chat-compose') {
          void sendChatQuestion(null);
        } else if (formKind === 'knowledge-search') {
          state.knowledgeOffset = 0;
          void loadKnowledgePage();
        }
      });
    }, { signal: sig });

    pane.addEventListener('input', (e) => {
      safeRun(() => {
        const target = e.target;
        if (!target) return;

        if (target.hasAttribute?.('data-askai-composer')) {
          state.chatInput = String(target.value ?? '');
          autoResizeComposer();
          const sendBtn = getEl('[data-askai-send-btn]');
          if (sendBtn) {
            sendBtn.disabled = !Boolean(state.status && !state.chatBusy && state.chatInput.trim());
          }
          return;
        }

        const kind = target.getAttribute?.('data-askai-input');
        if (kind === 'settings-model') {
          state.settingsModel = String(target.value ?? '');
          state.settingsDirty = true;
          const saveBtn = pane.querySelector('[data-askai-action="save-settings"]');
          if (saveBtn) {
            saveBtn.disabled = state.settingsBusy || state.modelsBusy || state.settingsTestBusy || !state.settingsModel.trim();
          }
        } else if (kind === 'settings-apikey') {
          state.settingsApiKey = String(target.value ?? '');
          state.settingsDirty = true;
          const loadBtn = pane.querySelector('[data-askai-action="load-models"]');
          if (loadBtn) {
            const saved = state.status?.settings;
            const hasKey = Boolean(saved?.hasKey && saved?.provider === state.settingsProvider);
            loadBtn.disabled =
              state.settingsBusy ||
              state.modelsBusy ||
              state.settingsTestBusy ||
              (state.settingsProvider !== 'local' && !state.settingsApiKey.trim() && !hasKey);
          }
        } else if (kind === 'knowledge-search') {
          state.knowledgeSearch = String(target.value ?? '');
          clearTrackedTimer(state.searchTimer);
          state.searchTimer = scheduleTimer(() => {
            state.knowledgeOffset = 0;
            void loadKnowledgePage();
          }, 300);
        } else if (kind === 'edit-eng-notes') {
          state.editEngNotes = String(target.value ?? '');
          state.knowledgeDirty = true;
        } else if (kind === 'edit-op-context') {
          state.editOpContext = String(target.value ?? '');
          state.knowledgeDirty = true;
        }
      });
    }, { signal: sig });

    pane.addEventListener('change', (e) => {
      safeRun(() => {
        const target = e.target;
        if (!target) return;
        const kind = target.getAttribute?.('data-askai-input');
        if (kind === 'settings-provider') {
          state.settingsProvider = String(target.value || 'openai');
          state.settingsApiKey = '';
          state.settingsDirty = true;
          state.availableModels = [];
          abortSafe(state.modelsController);
          renderSettingsTab();
          return;
        }
        if (kind === 'settings-model-select') {
          const val = String(target.value || '').trim();
          if (val) {
            state.settingsModel = val;
            state.settingsDirty = true;
            renderSettingsTab();
          }
          return;
        }
        const checkKind = target.getAttribute?.('data-askai-check');
        if (checkKind === 'clean-telemetry') {
          state.cleanTelemetryChecked = Boolean(target.checked);
          renderCleanTab();
        } else if (checkKind === 'clean-factory') {
          state.cleanFactoryChecked = Boolean(target.checked);
          renderCleanTab();
        }
      });
    }, { signal: sig });

    pane.addEventListener('keydown', (e) => {
      safeRun(() => {
        const target = e.target;
        if (!target?.hasAttribute?.('data-askai-composer')) return;
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          void sendChatQuestion(null);
        }
      });
    }, { signal: sig });
  }

  // ==================== BOOT ====================

  safeRun(() => {
    mountShell();
    bindEvents();
    renderAll();
  });

  await safeRun(() => refreshStatusAndConversations());
}

export default { renderModule, unmountModule };
