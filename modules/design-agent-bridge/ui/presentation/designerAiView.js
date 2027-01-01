// Presentation Layer — Pure Docked Designer AI View Renderer (Antigravity / ChatGPT Aesthetic).
// Subscribes to `designerAiController`; zero HTTP/fetch logic, zero persistent state.
// Security Invariants:
//   - Strict XSS hygiene: ALL dynamic text escaped via `escHtml()`.
//   - PNG & SVG previews render strictly through sanitized base64 `<img src="data:...">`.
//   - NEVER injects raw `<svg>` or untrusted HTML; NEVER stores secrets in localStorage/sessionStorage.

import {
  BREAKDOWN_META,
  CLOUD_SECRET_PROVIDERS,
  QUICK_PROMPTS,
  assetToSafeImgSrc,
  clampNum,
  collectAllFaceplates,
  escHtml,
  formatBytes,
  formatTimeShort,
  getStatusMeta,
} from '../domain/threadState.js';
import {
  isAuthoritativeLibraryAssetUrl,
  mountBlueprintCanvasPreview,
  toSafeSameOriginAssetUrl,
} from './blueprintCanvasPreview.js';
import { mountGlbPreview } from './glbViewportPreview.js';

const VIEW_STYLESHEET_ID = 'dai-dock-view-stylesheet';
const VIEW_STYLESHEET_HREF = '/modules/design-agent-bridge/ui/presentation/designerAiView.css';

function cssEscape(value) {
  const s = String(value || '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(s);
  }
  return s.replace(/[^A-Za-z0-9_-]/g, '\\$&');
}

export function ensureDesignerAiStylesLoaded() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(VIEW_STYLESHEET_ID)) return;
  const link = document.createElement('link');
  link.id = VIEW_STYLESHEET_ID;
  link.rel = 'stylesheet';
  link.href = VIEW_STYLESHEET_HREF;
  document.head.appendChild(link);
}

/**
 * Create and mount the non-blocking docked Designer AI presentation view.
 *
 * @param {HTMLElement} containerEl
 * @param {{
 *   controller: ReturnType<import('../application/designerAiController.js').createDesignerAiController>,
 *   onRequestClose?: () => void,
 *   toast?: (msg: string) => void,
 * }} options
 */
export function createDesignerAiView(
  containerEl,
  { controller, onRequestClose, toast, getLibraryComponent = undefined } = {}
) {
  if (!containerEl) {
    throw new Error('createDesignerAiView requires a valid container element.');
  }
  if (!controller) {
    throw new Error('createDesignerAiView requires a controller instance.');
  }

  ensureDesignerAiStylesLoaded();

  const resolveLibraryComponent =
    typeof getLibraryComponent === 'function'
      ? getLibraryComponent
      : typeof controller.getLibraryComponent === 'function'
        ? (idOrSlug) => controller.getLibraryComponent(idOrSlug)
        : null;

  let disposed = false;
  let lastRenderedThreadId = null;
  let lastEditingThreadId = null;
  let lastProfileListKey = '';
  let lastPreviewKey = '';
  let lastChatStreamKey = '';

  // Interactive Preview Stage lifecycle state (strictly disposed on switch/hide/dispose)
  let activeBlueprintPreview = null;
  let activeGlbPreview = null;
  let activePreviewMode = '2d'; // '2d' | 'png' | '3d'
  let activeGlbIndex = 0;
  let activePreviewIdForMode = null;
  let currentPreviewRef = null;
  let currentGlbSources = [];
  let pendingFocusFaceplateNodeId = null;

  function disposeActivePreviewWidgets() {
    if (activeBlueprintPreview) {
      try {
        activeBlueprintPreview.dispose();
      } catch {
        // ignore disposal errors
      }
      activeBlueprintPreview = null;
    }
    if (activeGlbPreview) {
      try {
        activeGlbPreview.dispose();
      } catch {
        // ignore disposal errors
      }
      activeGlbPreview = null;
    }
  }

  const root = document.createElement('div');
  root.className = 'dai-dock';
  root.setAttribute('data-component', 'designer-ai-dock');
  root.innerHTML = `
    <!-- TOP HEADER BAR -->
    <header class="dai-dock-header">
      <div class="dai-header-left">
        <button
          type="button"
          class="dai-sidebar-toggle"
          id="daiSidebarToggleBtn"
          title="Toggle Conversation Sidebar"
          aria-label="Toggle Conversation Sidebar"
          aria-expanded="true"
        >◧</button>
        <div class="dai-header-title-wrap">
          <span class="dai-header-brand-dot" aria-hidden="true"></span>
          <span class="dai-header-chat-title" id="daiHeaderTitle">Design Builder AI</span>
          <span class="dai-pill cyan" id="daiProjectPill">Project</span>
          <span class="dai-pill" id="daiHealthPill">Connecting…</span>
        </div>
      </div>

      <div class="dai-header-right">
        <button type="button" class="dai-btn sm" id="daiTogglePreviewBtn" title="Toggle Interactive Preview Drawer">
          <span>Preview</span>
          <span class="dai-pill" id="daiHeaderScorePill" style="display:none;padding:1px 6px;font-size:10px;"></span>
        </button>
        <button type="button" class="dai-btn sm" id="daiTogglePlatformBtn" title="Models, Skills, Rules &amp; Protocols">
          ⚙ Models &amp; Skills
        </button>
        <button type="button" class="dai-btn sm ghost" id="daiHideViewBtn" title="Hide Designer AI (background tasks keep running)">
          Hide View
        </button>
      </div>
    </header>

    <!-- MAIN 3-PANE WORKSPACE BODY -->
    <div class="dai-dock-body">
      <!-- LEFT COLLAPSIBLE CONVERSATION SIDEBAR -->
      <aside class="dai-sidebar" id="daiSidebar" aria-label="Conversations">
        <div class="dai-sidebar-top">
          <button type="button" class="dai-btn dai-new-conv-btn" id="daiNewConvBtn">
            <span>＋</span>
            <span>New Conversation</span>
          </button>
          <button type="button" class="dai-btn sm ghost" id="daiRefreshThreadsBtn" title="Refresh Conversations" aria-label="Refresh Conversations">↻</button>
        </div>

        <div class="dai-sidebar-scroll" id="daiSidebarList"></div>

        <div class="dai-sidebar-footer">
          <span id="daiBgSummaryText">Idle</span>
          <span>Non-blocking</span>
        </div>
      </aside>

      <!-- CENTER ANTIGRAVITY / CHATGPT STREAM + COMPOSER OR PLATFORM INSPECTOR -->
      <main class="dai-center">
        <div id="daiCenterChatView" style="display:flex;flex-direction:column;flex:1 1 0;min-height:0;">
          <div class="dai-quick-strip" id="daiQuickStrip" style="display:none;"></div>
          <div class="dai-climb-banner" id="daiClimbBanner" style="display:none;"></div>

          <div class="dai-chat-scroll" id="daiChatScroll">
            <div class="dai-chat-column" id="daiChatColumn"></div>
          </div>

          <div class="dai-composer-shell">
            <div class="dai-composer-box">
              <textarea
                class="dai-composer-textarea"
                id="daiComposerInput"
                rows="2"
                placeholder="Ask Design Builder AI to craft a SCADA screen, VFD faceplate, 3D GLB workcell, or ISA-101 SVG symbol… (Enter to send, Shift+Enter for newline)"
              ></textarea>
              <div class="dai-composer-toolbar">
                <div class="dai-composer-left">
                  <label class="dai-profile-pill">
                    <span>Profile</span>
                    <select id="daiProfileSel" aria-label="Model Routing Profile">
                      <option value="balanced">balanced</option>
                    </select>
                  </label>
                  <span style="font-size:11px;color:#6c829b;">Runs in background across views</span>
                </div>
                <div class="dai-composer-right">
                  <button type="button" class="dai-btn sm danger" id="daiCancelTaskBtn" style="display:none;">■ Cancel</button>
                  <button type="button" class="dai-btn sm primary dai-send-btn" id="daiSendBtn">↑ Send</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div id="daiCenterPlatformView" style="display:none;flex-direction:column;flex:1 1 0;min-height:0;">
          <div class="dai-platform-scroll">
            <div class="dai-platform-inner" id="daiPlatformInner"></div>
          </div>
        </div>
      </main>

      <!-- RIGHT TOGGLEABLE INTERACTIVE PREVIEW & ACTIONS PANE -->
      <section class="dai-preview-pane" id="daiPreviewPane" aria-label="Interactive Preview and Actions">
        <div class="dai-pane-head">
          <div style="display:flex;align-items:center;gap:6px;min-width:0;">
            <span style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#8fa6bf;">Preview</span>
            <span class="dai-pill" id="daiPreviewScoreBadge" style="display:none;"></span>
          </div>
          <div class="dai-tab-bar" role="tablist">
            <button type="button" class="dai-tab-btn active" data-prv-tab="preview" role="tab">Preview</button>
            <button type="button" class="dai-tab-btn" data-prv-tab="faceplate" role="tab">Faceplate &amp; Tags</button>
            <button type="button" class="dai-tab-btn" data-prv-tab="scorecard" role="tab">Scorecard</button>
          </div>
        </div>

        <div class="dai-preview-selector" id="daiPreviewSelectorBar" style="display:none;">
          <select class="dai-select" id="daiPreviewSel" style="flex:1 1 0;min-width:0;padding:4px 7px;font-size:11px;"></select>
          <span class="dai-pill" id="daiPreviewStatusPill"></span>
        </div>

        <div class="dai-preview-body" id="daiPreviewBody"></div>
        <div class="dai-action-bar" id="daiActionBar"></div>
      </section>
    </div>
  `;

  // DOM Element References
  const sidebarToggleBtn = root.querySelector('#daiSidebarToggleBtn');
  const headerTitleEl = root.querySelector('#daiHeaderTitle');
  const projectPillEl = root.querySelector('#daiProjectPill');
  const healthPillEl = root.querySelector('#daiHealthPill');
  const togglePreviewBtn = root.querySelector('#daiTogglePreviewBtn');
  const headerScorePillEl = root.querySelector('#daiHeaderScorePill');
  const togglePlatformBtn = root.querySelector('#daiTogglePlatformBtn');
  const hideViewBtn = root.querySelector('#daiHideViewBtn');

  const sidebarEl = root.querySelector('#daiSidebar');
  const newConvBtn = root.querySelector('#daiNewConvBtn');
  const refreshThreadsBtn = root.querySelector('#daiRefreshThreadsBtn');
  const sidebarListEl = root.querySelector('#daiSidebarList');
  const bgSummaryTextEl = root.querySelector('#daiBgSummaryText');

  const centerChatViewEl = root.querySelector('#daiCenterChatView');
  const centerPlatformViewEl = root.querySelector('#daiCenterPlatformView');
  const quickStripEl = root.querySelector('#daiQuickStrip');
  const climbBannerEl = root.querySelector('#daiClimbBanner');
  const chatScrollEl = root.querySelector('#daiChatScroll');
  const chatColumnEl = root.querySelector('#daiChatColumn');
  const composerInputEl = root.querySelector('#daiComposerInput');
  const profileSelEl = root.querySelector('#daiProfileSel');
  const cancelTaskBtn = root.querySelector('#daiCancelTaskBtn');
  const sendBtn = root.querySelector('#daiSendBtn');
  const platformInnerEl = root.querySelector('#daiPlatformInner');

  const previewPaneEl = root.querySelector('#daiPreviewPane');
  const previewScoreBadgeEl = root.querySelector('#daiPreviewScoreBadge');
  const previewSelectorBarEl = root.querySelector('#daiPreviewSelectorBar');
  const previewSelEl = root.querySelector('#daiPreviewSel');
  const previewStatusPillEl = root.querySelector('#daiPreviewStatusPill');
  const previewBodyEl = root.querySelector('#daiPreviewBody');
  const actionBarEl = root.querySelector('#daiActionBar');
  const previewTabBtns = Array.from(root.querySelectorAll('[data-prv-tab]'));

  // Populate compact quick-prompt strip once
  quickStripEl.innerHTML = QUICK_PROMPTS.map(
    (q, idx) =>
      `<button type="button" class="dai-chip-btn" data-quick-idx="${idx}">${escHtml(q.label)}</button>`
  ).join('');

  // -------------------------------------------------------------------------
  // Render Helpers (Strict escHtml everywhere)
  // -------------------------------------------------------------------------

  function renderHeader(state) {
    const thread = state.activeThread;
    const isPlatform = state.activeCenterTab === 'platform';
    headerTitleEl.textContent = isPlatform
      ? 'Models, Skills, Rules & Protocols'
      : thread?.title || 'Design Builder AI';

    const ctx = state.projectContext || {};
    const projText = ctx.sceneName
      ? `${ctx.projectName} · ${ctx.sceneName}`
      : ctx.projectName || 'Active Project';
    projectPillEl.textContent = projText;
    projectPillEl.title = ctx.activeZoneName
      ? `Project: ${ctx.projectName} | Scene: ${ctx.sceneName} | Zone: ${ctx.activeZoneName}`
      : `Project: ${ctx.projectName} | Scene: ${ctx.sceneName}`;

    if (!state.sidecarHealth) {
      healthPillEl.className = 'dai-pill warn';
      healthPillEl.textContent = 'Sidecar Offline';
    } else {
      const mockTag = state.sidecarHealth.mock_llm ? ' · Mock' : '';
      healthPillEl.className = 'dai-pill ok';
      healthPillEl.textContent = `Ready · ${Number(state.sidecarHealth.agents_count || 0)} agents${mockTag}`;
    }

    sidebarToggleBtn.classList.toggle('is-active', !state.sidebarCollapsed);
    sidebarToggleBtn.setAttribute('aria-expanded', state.sidebarCollapsed ? 'false' : 'true');
    sidebarEl.classList.toggle('is-collapsed', Boolean(state.sidebarCollapsed));
    sidebarEl.inert = Boolean(state.sidebarCollapsed);

    togglePreviewBtn.classList.toggle('toggle-on', Boolean(state.previewOpen));
    previewPaneEl.classList.toggle('is-closed', !state.previewOpen);
    previewPaneEl.inert = !state.previewOpen;

    togglePlatformBtn.classList.toggle('toggle-on', isPlatform);

    const prv = state.activePreview;
    if (prv && prv.scorecard) {
      const sc = Number(prv.scorecard.total_score ?? 0);
      const passed = Boolean(prv.scorecard.passed);
      headerScorePillEl.style.display = 'inline-flex';
      headerScorePillEl.className = `dai-pill ${passed ? 'ok' : sc >= 70 ? 'warn' : 'err'}`;
      headerScorePillEl.textContent = `${sc}/100`;
    } else {
      headerScorePillEl.style.display = 'none';
    }
  }

  function renderConversationRow(t, state) {
    const isActive = t.thread_id === state.activeThreadId;
    const isEditing = t.thread_id === state.editingThreadId;
    const statusMeta = getStatusMeta(t.taskStatus);
    const msgCount = Math.max(t.message_count || 0, Array.isArray(t.messages) ? t.messages.length : 0);
    const prvCount = Array.isArray(t.previews) ? t.previews.length : 0;

    if (isEditing) {
      return `
        <div class="dai-conv-row is-active" data-thread-id="${escHtml(t.thread_id)}">
          <div class="dai-conv-rename-wrap">
            <input
              type="text"
              class="dai-conv-rename-input"
              data-rename-input="${escHtml(t.thread_id)}"
              value="${escHtml(t.title || '')}"
              maxlength="120"
              aria-label="Rename conversation"
            />
            <button type="button" class="dai-icon-btn" data-rename-save="${escHtml(t.thread_id)}" title="Save">✓</button>
            <button type="button" class="dai-icon-btn" data-rename-cancel="${escHtml(t.thread_id)}" title="Cancel">✕</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="dai-conv-row${isActive ? ' is-active' : ''}" data-thread-id="${escHtml(t.thread_id)}" role="button" tabindex="0">
        <div class="dai-conv-main">
          <span class="dai-conv-status-dot ${escHtml(statusMeta.cls)}" title="${escHtml(statusMeta.label)}"></span>
          <span class="dai-conv-title" title="${escHtml(t.title)}">${escHtml(t.title || 'New Conversation')}</span>
          <div class="dai-conv-actions">
            <button
              type="button"
              class="dai-icon-btn${t.is_pinned ? ' is-pinned' : ''}"
              data-act="pin"
              data-tid="${escHtml(t.thread_id)}"
              title="${t.is_pinned ? 'Unpin conversation' : 'Pin conversation'}"
              aria-label="${t.is_pinned ? 'Unpin conversation' : 'Pin conversation'}"
            >📌</button>
            <button
              type="button"
              class="dai-icon-btn"
              data-act="rename"
              data-tid="${escHtml(t.thread_id)}"
              title="Rename conversation"
              aria-label="Rename conversation"
            >✎</button>
            <button
              type="button"
              class="dai-icon-btn is-danger"
              data-act="delete"
              data-tid="${escHtml(t.thread_id)}"
              title="Delete conversation"
              aria-label="Delete conversation"
            >🗑</button>
          </div>
        </div>
        <div class="dai-conv-sub">
          <span>${msgCount} msg${msgCount === 1 ? '' : 's'}${prvCount ? ` · ${prvCount} prv` : ''}</span>
          <span>${escHtml(statusMeta.label)}</span>
        </div>
      </div>
    `;
  }

  function renderSidebar(state) {
    // HIGH-1: preserve active inline rename input regardless of render reason so user typing is never wiped
    const activeRenameEl = sidebarListEl.querySelector('.dai-conv-rename-input');
    const isActivelyTypingRename =
      Boolean(activeRenameEl) &&
      state.editingThreadId &&
      state.editingThreadId === lastEditingThreadId &&
      document.activeElement === activeRenameEl;

    if (!isActivelyTypingRename) {
      const pinned = state.pinnedThreads || [];
      const recent = state.recentThreads || [];
      const sections = [];

      if (pinned.length === 0 && recent.length === 0) {
        sections.push(
          `<div class="dai-empty" style="margin:8px 2px;">No conversations yet.<br/>Click <strong>New Conversation</strong> above.</div>`
        );
      } else {
        if (pinned.length > 0) {
          sections.push(
            `<div class="dai-sidebar-section-hdr"><span>📌 Pinned</span><span>${pinned.length}</span></div>`
          );
          sections.push(pinned.map((t) => renderConversationRow(t, state)).join(''));
        }
        if (recent.length > 0) {
          sections.push(
            `<div class="dai-sidebar-section-hdr"><span>Recent</span><span>${recent.length}</span></div>`
          );
          sections.push(recent.map((t) => renderConversationRow(t, state)).join(''));
        }
      }

      sidebarListEl.innerHTML = sections.join('');

      if (state.editingThreadId && state.editingThreadId !== lastEditingThreadId) {
        const inp = sidebarListEl.querySelector(
          `[data-rename-input="${cssEscape(state.editingThreadId)}"]`
        );
        if (inp) {
          inp.focus();
          inp.select();
        }
      }
      lastEditingThreadId = state.editingThreadId;
    }

    const act = state.activity || { runningCount: 0, readyCount: 0 };
    if (act.runningCount > 0) {
      bgSummaryTextEl.innerHTML = `<span class="dai-pulse-dot" style="margin-right:5px;vertical-align:middle;"></span>${act.runningCount} running${act.readyCount ? ` · ${act.readyCount} ready` : ''}`;
    } else if (act.readyCount > 0) {
      bgSummaryTextEl.textContent = `${act.readyCount} preview${act.readyCount === 1 ? '' : 's'} ready`;
    } else {
      bgSummaryTextEl.textContent = '0 running tasks';
    }
  }

  function renderClimbBanner(state) {
    const thread = state.activeThread;
    if (!thread) {
      climbBannerEl.style.display = 'none';
      return;
    }
    const preview = state.activePreview;
    const history =
      thread.hillClimbSteps && thread.hillClimbSteps.length > 0
        ? thread.hillClimbSteps
        : Array.isArray(preview?.hill_climb_history)
          ? preview.hill_climb_history
          : [];
    const route = thread.routeInfo;

    if (!route && history.length === 0) {
      climbBannerEl.style.display = 'none';
      return;
    }

    const routeHtml = route
      ? `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
           <span class="dai-badge-tag">Route: ${escHtml(route.route_id || route.id || 'auto')}</span>
           ${(Array.isArray(route.agents) ? route.agents : [])
             .map((a) => `<span class="dai-badge-tag" style="color:#c4b5fd;">${escHtml(a)}</span>`)
             .join('')}
         </div>`
      : '<div></div>';

    const trajHtml =
      history.length > 0
        ? `<div class="dai-trajectory">
             <span style="color:#8ba0b8;font-size:10.5px;">Hill-Climb:</span>
             ${history
               .map((h, i) => {
                 const iter = Number(h.iteration ?? i + 1);
                 const sc = Number(h.score ?? h.best_score ?? 0);
                 const passed = Boolean(h.passed);
                 return `${i > 0 ? '<span style="color:#4dd8f5;">→</span>' : ''}<span class="dai-traj-step${passed ? ' passed' : ''}">Iter ${iter}: ${sc}/100</span>`;
               })
               .join('')}
           </div>`
        : '';

    climbBannerEl.style.display = 'flex';
    climbBannerEl.innerHTML = `${routeHtml}${trajHtml}`;
  }

  function syncComposerControls(state) {
    const thread = state.activeThread;
    const profiles = state.availableProfiles || ['balanced', 'local_first', 'openai_first'];
    const profileKey = `${profiles.join('|')}::${state.selectedProfile}`;
    if (profileKey !== lastProfileListKey) {
      lastProfileListKey = profileKey;
      profileSelEl.innerHTML = profiles
        .map(
          (p) =>
            `<option value="${escHtml(p)}"${p === state.selectedProfile ? ' selected' : ''}>${escHtml(p)}</option>`
        )
        .join('');
      profileSelEl.value = state.selectedProfile;
    }

    if (thread && thread.thread_id !== lastRenderedThreadId) {
      lastRenderedThreadId = thread.thread_id;
      composerInputEl.value = thread.draftPrompt || '';
      autoResizeComposer();
    } else if (!thread && lastRenderedThreadId !== null) {
      lastRenderedThreadId = null;
      composerInputEl.value = '';
      autoResizeComposer();
    }

    const isRunning = Boolean(
      thread && (thread.taskStatus === 'running' || thread.taskStatus === 'queued')
    );
    cancelTaskBtn.style.display = isRunning && thread?.activeTaskId ? 'inline-flex' : 'none';
  }

  function renderChatStream(state) {
    const thread = state.activeThread;
    renderClimbBanner(state);
    syncComposerControls(state);

    if (!thread) {
      quickStripEl.style.display = 'none';
      if (lastChatStreamKey !== '__EMPTY__') {
        lastChatStreamKey = '__EMPTY__';
        chatColumnEl.innerHTML = `<div class="dai-empty">Create or select a conversation to start designing.</div>`;
      }
      return;
    }

    const msgCount = Array.isArray(thread.messages) ? thread.messages.length : 0;
    const eventCount = Array.isArray(thread.events) ? thread.events.length : 0;
    const lastMsg = msgCount > 0 ? thread.messages[msgCount - 1] : null;
    const lastEvt = eventCount > 0 ? thread.events[eventCount - 1] : null;
    const lastMsgTs = lastMsg ? `${lastMsg.timestamp || ''}:${String(lastMsg.content || '').length}` : '';
    const lastEventId = lastEvt ? String(lastEvt.event_id || lastEvt.timestamp || eventCount) : '';

    // MEDIUM-3: memoize chat stream signature so toggling sidebar/preview/pin never wipes text selection or thrashes DOM
    const chatStreamKey = `${thread.thread_id}|${msgCount}|${eventCount}|${thread.taskStatus || 'idle'}|${lastEventId}|${lastMsgTs}`;
    const hasContent = msgCount > 0 || eventCount > 0;
    quickStripEl.style.display = hasContent ? 'flex' : 'none';

    if (chatStreamKey === lastChatStreamKey) {
      return;
    }
    lastChatStreamKey = chatStreamKey;

    const chunks = [];

    if (!hasContent) {
      chunks.push(`
        <div class="dai-welcome">
          <div class="dai-welcome-badge">
            <span class="dai-pulse-dot"></span>
            <span>MERGE Design Builder AI · Multi-Agent Swarm</span>
          </div>
          <h2 class="dai-welcome-title">What industrial system shall we design?</h2>
          <p class="dai-welcome-sub">
            Generate ISA-101 2D/3D SCADA screens, IEC 62443 guarded faceplates, articulated 3D GLB robotics cells,
            and sanitized SVG symbols. Every design verifies through Hill-Climbing into a safe Preview Bundle before touching your scene.
          </p>
          <div class="dai-prompt-grid">
            ${QUICK_PROMPTS.map(
              (q, idx) => `
                <button type="button" class="dai-prompt-card" data-quick-idx="${idx}">
                  <span class="dai-prompt-card-tag">${escHtml(q.tag)}</span>
                  <span class="dai-prompt-card-title">${escHtml(q.label)}</span>
                </button>
              `
            ).join('')}
          </div>
        </div>
      `);
    } else {
      for (const msg of thread.messages) {
        const role = msg.role === 'user' ? 'user' : 'assistant';
        const who = role === 'user' ? 'Engineer' : 'Design Builder AI';
        chunks.push(`
          <div class="dai-msg ${role}">
            <div class="dai-msg-head">
              <span>${escHtml(who)}</span>
              <span>${escHtml(formatTimeShort(msg.timestamp))}</span>
            </div>
            <div>${escHtml(msg.content)}</div>
          </div>
        `);
      }

      if (thread.events.length > 0) {
        const isRunning = thread.taskStatus === 'running' || thread.taskStatus === 'queued';
        chunks.push(`
          <div class="dai-swarm-group">
            <div class="dai-swarm-group-head">
              <span>${isRunning ? '<span class="dai-pulse-dot" style="margin-right:6px;vertical-align:middle;"></span>' : ''}Agent Swarm &amp; Hill-Climbing Verifier</span>
              <span>${thread.events.length} event${thread.events.length === 1 ? '' : 's'}</span>
            </div>
            ${thread.events
              .map((evt) => {
                const kind = String(evt.kind || 'agent_step');
                const safeKindCls = kind.replace(/[^a-z0-9_-]/gi, '');
                const data = evt.data && typeof evt.data === 'object' ? evt.data : {};
                const extraBadges = [];
                if (data.score !== undefined && data.score !== null) {
                  extraBadges.push(
                    `<span class="dai-badge-tag" style="color:${Number(data.score) >= 88 ? '#34d399' : '#fbbf24'};">Score ${escHtml(data.score)}/100</span>`
                  );
                }
                if (data.iteration !== undefined && data.iteration !== null) {
                  extraBadges.push(`<span class="dai-badge-tag">Iter ${escHtml(data.iteration)}</span>`);
                }
                if (data.preview_id) {
                  extraBadges.push(
                    `<span class="dai-badge-tag" style="color:#34d399;">${escHtml(data.preview_id)}</span>`
                  );
                }
                if (Array.isArray(data.issue_codes) && data.issue_codes.length > 0) {
                  extraBadges.push(
                    `<span class="dai-badge-tag" style="color:#fbbf24;">Issues: ${escHtml(data.issue_codes.join(', '))}</span>`
                  );
                }
                const fixesHtml =
                  Array.isArray(data.fixes) && data.fixes.length > 0
                    ? `<ul class="dai-event-fixes">${data.fixes.map((f) => `<li>${escHtml(f)}</li>`).join('')}</ul>`
                    : '';

                return `
                  <div class="dai-event-card kind-${escHtml(safeKindCls)}">
                    <div class="dai-event-top">
                      <div class="dai-event-badges">
                        <span class="dai-badge-tag">${escHtml(kind)}</span>
                        <span class="dai-badge-tag" style="color:#c4b5fd;">${escHtml(evt.agent || 'orchestrator')}</span>
                        ${extraBadges.join('')}
                      </div>
                      <span style="font-size:10px;color:#6d849e;">${escHtml(formatTimeShort(evt.timestamp))}</span>
                    </div>
                    <div class="dai-event-msg">${escHtml(evt.message)}</div>
                    ${fixesHtml}
                  </div>
                `;
              })
              .join('')}
          </div>
        `);
      }
    }

    const wasNearBottom =
      chatScrollEl.scrollHeight - chatScrollEl.scrollTop - chatScrollEl.clientHeight < 100;
    chatColumnEl.innerHTML = chunks.join('');
    if (wasNearBottom) {
      chatScrollEl.scrollTop = chatScrollEl.scrollHeight;
    }
  }

  function collectGlbSources(preview, resolvedLibraryMap = null) {
    const sources = [];
    const seenUrls = new Set();
    const assets = Array.isArray(preview?.assets) ? preview.assets : [];
    const bp = preview?.blueprint || {};
    const nodes = Array.isArray(bp.nodes) ? bp.nodes : [];

    // 1. Staged binary .glb assets attached directly to the Preview Bundle
    assets
      .filter((a) => a && a.kind === 'glb')
      .forEach((glb, idx) => {
        if (!glb.content_base64) return;
        sources.push({
          id: String(glb.asset_id || glb.filename || `glb_${idx}`),
          title: glb.name || glb.filename || `3D Model ${idx + 1}`,
          subtitle: glb.filename || 'model.glb',
          base64Glb: glb.content_base64,
          glbUrl: '',
          sourceKind: 'staged_glb',
          assetIdx: idx,
        });
      });

    // 2. Explicit node.styleOverrides.asset3dUrl references (must be an authoritative
    //    same-origin `/api/component-library/` URL — never fabricated `/api/components/` or `data:image/*`)
    for (const node of nodes) {
      const raw3d = node?.styleOverrides?.asset3dUrl;
      if (!isAuthoritativeLibraryAssetUrl(raw3d)) continue;
      const safe3d = toSafeSameOriginAssetUrl(raw3d);
      if (safe3d && !seenUrls.has(safe3d)) {
        seenUrls.add(safe3d);
        sources.push({
          id: `node_${node.nodeId || sources.length}`,
          title: `${node.label || node.nodeId || 'Equipment'} (${node.componentId || '3D'})`,
          subtitle: node.componentId || '',
          base64Glb: '',
          glbUrl: safe3d,
          sourceKind: 'node_3d',
        });
      }
    }

    // 3. Cached/resolved Design Library components carrying a validated same-origin asset3dUrl
    if (resolvedLibraryMap instanceof Map) {
      for (const [cid, comp] of resolvedLibraryMap.entries()) {
        const safe3d = toSafeSameOriginAssetUrl(comp?.asset3dUrl);
        if (safe3d && !seenUrls.has(safe3d)) {
          seenUrls.add(safe3d);
          sources.push({
            id: `lib_${comp.slug || comp.id || cid}`,
            title: comp.name || comp.slug || cid,
            subtitle: comp.slug || cid,
            base64Glb: '',
            glbUrl: safe3d,
            sourceKind: 'library_3d',
          });
        }
      }
    }

    return sources;
  }

  function syncPreviewModeBarUi() {
    const modeBtns = previewBodyEl.querySelectorAll('[data-prv-mode]');
    modeBtns.forEach((btn) => {
      const m = btn.dataset.prvMode;
      const isAct = m === activePreviewMode;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      if (m === '3d') {
        const has3d = currentGlbSources.length > 0;
        btn.disabled = !has3d;
        btn.title = has3d
          ? `Inspect ${currentGlbSources.length} interactive 3D GLB model${currentGlbSources.length === 1 ? '' : 's'}`
          : 'No 3D .glb model available in this preview';
        const badge = btn.querySelector('[data-prv-3d-count]');
        if (badge) {
          badge.style.display = has3d ? 'inline-flex' : 'none';
          badge.textContent = currentGlbSources.length > 1 ? String(currentGlbSources.length) : 'GLB';
        }
      }
    });
  }

  function mountActivePreviewStage(preview) {
    disposeActivePreviewWidgets();
    const stageHost = previewBodyEl.querySelector('#daiPrimaryStageHost');
    if (!stageHost || !preview || disposed) return;

    const bp = preview.blueprint || {};
    const assets = Array.isArray(preview.assets) ? preview.assets : [];
    const pngAssets = assets.filter((a) => a && a.kind === 'png');

    syncPreviewModeBarUi();

    if (activePreviewMode === '2d') {
      activeBlueprintPreview = mountBlueprintCanvasPreview(stageHost, {
        preview,
        blueprint: bp,
        assets,
        getLibraryComponent: resolveLibraryComponent,
        onOpenFaceplate: (node, fp) => {
          pendingFocusFaceplateNodeId = fp?.nodeId || node?.nodeId || null;
          controller.setPreviewTab('faceplate');
        },
        onLibraryResolved: (resolvedMap) => {
          if (disposed || currentPreviewRef !== preview) return;
          currentGlbSources = collectGlbSources(preview, resolvedMap);
          syncPreviewModeBarUi();
        },
      });
      return;
    }

    if (activePreviewMode === 'png') {
      if (pngAssets.length === 0) {
        stageHost.innerHTML = `<div class="dai-empty">No PNG snapshot attached to this preview.</div>`;
        return;
      }
      stageHost.innerHTML = pngAssets
        .map((png) => {
          const src = assetToSafeImgSrc(png);
          return `
            <div class="dai-img-frame">
              ${
                src
                  ? `<img src="${src}" alt="${escHtml(png.name || 'Preview Snapshot')}" />`
                  : `<span style="color:#7c93ad;font-size:11.5px;">PNG snapshot unavailable</span>`
              }
            </div>
          `;
        })
        .join('');
      return;
    }

    if (activePreviewMode === '3d') {
      if (currentGlbSources.length === 0) {
        stageHost.innerHTML = `<div class="dai-empty">No 3D .glb model or Design Library 3D asset is attached to this preview.</div>`;
        return;
      }
      const clampedIdx = clampNum(activeGlbIndex, 0, currentGlbSources.length - 1);
      activeGlbIndex = clampedIdx;
      const chosen = currentGlbSources[clampedIdx];

      stageHost.innerHTML = `
        ${
          currentGlbSources.length > 1
            ? `<div class="dai-glb-picker-bar">
                 <span style="font-size:10.5px;color:#8fa6bf;font-weight:600;">3D Model:</span>
                 <select class="dai-select" id="daiGlbSourceSel" style="flex:1 1 0;min-width:0;padding:3px 7px;font-size:11px;">
                   ${currentGlbSources
                     .map(
                       (src, idx) =>
                         `<option value="${idx}"${idx === clampedIdx ? ' selected' : ''}>${escHtml(src.title)}${src.sourceKind === 'library_3d' ? ' · Library' : ''}</option>`
                     )
                     .join('')}
                 </select>
               </div>`
            : ''
        }
        <div class="dai-glb-stage-slot" id="daiGlbStageSlot"></div>
      `;

      const glbSlot = stageHost.querySelector('#daiGlbStageSlot');
      if (glbSlot) {
        activeGlbPreview = mountGlbPreview(glbSlot, {
          base64Glb: chosen.base64Glb,
          glbUrl: chosen.glbUrl,
          title: chosen.title,
        });
      }
    }
  }

  function renderPreviewAssetsTab(preview) {
    disposeActivePreviewWidgets();
    currentPreviewRef = preview;

    const bp = preview.blueprint || {};
    const nodes = Array.isArray(bp.nodes) ? bp.nodes : [];
    const edges = Array.isArray(bp.edges) ? bp.edges : [];
    const bindings = Array.isArray(bp.bindings) ? bp.bindings : [];
    const assets = Array.isArray(preview.assets) ? preview.assets : [];
    const pngAssets = assets.filter((a) => a && a.kind === 'png');
    const svgAssets = assets.filter((a) => a && a.kind === 'svg');
    const glbAssets = assets.filter((a) => a && a.kind === 'glb');
    const faceplates = collectAllFaceplates(bp);

    currentGlbSources = collectGlbSources(preview, null);

    // Choose default primary mode when preview changes (2D Studio Canvas default when nodes exist;
    // auto-select 3D Interactive Model if a pure 3D component asset has no 2D blueprint nodes!)
    if (activePreviewIdForMode !== preview.preview_id) {
      activePreviewIdForMode = preview.preview_id;
      activeGlbIndex = 0;
      if (nodes.length > 0) {
        activePreviewMode = '2d';
      } else if (currentGlbSources.length > 0) {
        activePreviewMode = '3d';
      } else if (pngAssets.length > 0) {
        activePreviewMode = 'png';
      } else {
        activePreviewMode = '2d';
      }
    } else {
      // Ensure selected mode is still valid for this preview
      if (activePreviewMode === 'png' && pngAssets.length === 0) activePreviewMode = '2d';
      if (activePreviewMode === '3d' && currentGlbSources.length === 0) activePreviewMode = '2d';
    }

    const isaProfileLabel =
      bp.isaProfile === 'industrial_color' ? 'Industrial Color' : 'ISA-101 High-Perf';
    const viewModeLabel =
      bp.viewMode === '3d' ? '3D Digital Twin' : bp.viewMode === '2d' ? '2D Schematic' : '2D + 3D Split';
    const kindLabelMap = {
      scene_blueprint: 'Scene Blueprint',
      plant_template: 'Plant Template',
      component_asset: 'Library Component',
      robotics_cell: '3D Robotics Cell',
      faceplate_update: 'Faceplate Update',
    };
    const kindLabel = kindLabelMap[preview.kind] || preview.kind || 'Scene Blueprint';
    const uniqueCompCount = new Set(nodes.map((n) => n.componentId).filter(Boolean)).size;
    const hasPng = pngAssets.length > 0;
    const has3d = currentGlbSources.length > 0;

    const parts = [];

    // 1. Primary Interactive Preview Stage (2D Studio Canvas | PNG Snapshot | 3D Interactive Model)
    parts.push(`
      <div class="dai-card dai-primary-preview-card">
        <div class="dai-prv-mode-header">
          <div class="dai-prv-mode-bar" role="group" aria-label="Primary Preview View Mode">
            <button type="button" class="dai-prv-mode-btn${activePreviewMode === '2d' ? ' active' : ''}" data-prv-mode="2d" aria-pressed="${activePreviewMode === '2d' ? 'true' : 'false'}">
              <span>2D Studio Canvas</span>
            </button>
            <button type="button" class="dai-prv-mode-btn${activePreviewMode === 'png' ? ' active' : ''}" data-prv-mode="png" aria-pressed="${activePreviewMode === 'png' ? 'true' : 'false'}"${hasPng ? '' : ' disabled title="No PNG snapshot attached"'}>
              <span>PNG Snapshot</span>
            </button>
            <button type="button" class="dai-prv-mode-btn${activePreviewMode === '3d' ? ' active' : ''}" data-prv-mode="3d" aria-pressed="${activePreviewMode === '3d' ? 'true' : 'false'}"${has3d ? '' : ' disabled title="No 3D .glb model available"'}>
              <span>3D Interactive Model</span>
              <span class="dai-prv-mode-pill" data-prv-3d-count style="display:${has3d ? 'inline-flex' : 'none'};">${currentGlbSources.length > 1 ? currentGlbSources.length : 'GLB'}</span>
            </button>
          </div>
        </div>
        <div class="dai-primary-stage-host" id="daiPrimaryStageHost"></div>
      </div>
    `);

    // 2. Template / Library Metadata & Blueprint Summary Card
    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(preview.title || 'Staged Preview')}">${escHtml(preview.title || 'Staged Preview')}</span>
          <span class="dai-pill cyan" style="padding:1px 7px;font-size:10px;">${escHtml(kindLabel)}</span>
        </div>
        <div class="dai-meta-strip">
          <span class="dai-badge-tag">${escHtml(isaProfileLabel)}</span>
          <span class="dai-badge-tag">${escHtml(viewModeLabel)}</span>
          ${uniqueCompCount > 0 ? `<span class="dai-badge-tag" style="color:#6ee7b7;">${uniqueCompCount} Library Symbol${uniqueCompCount === 1 ? '' : 's'}</span>` : ''}
          ${glbAssets.length > 0 ? `<span class="dai-badge-tag" style="color:#c4b5fd;">${glbAssets.length} GLB Asset${glbAssets.length === 1 ? '' : 's'}</span>` : ''}
        </div>
        ${preview.summary ? `<div style="font-size:11.5px;color:#a9bfd6;line-height:1.45;">${escHtml(preview.summary)}</div>` : ''}
        <div class="dai-stats-row">
          <div class="dai-stat-box"><div class="dai-stat-num">${nodes.length}</div><div class="dai-stat-lbl">Nodes</div></div>
          <div class="dai-stat-box"><div class="dai-stat-num">${edges.length}</div><div class="dai-stat-lbl">Edges</div></div>
          <div class="dai-stat-box"><div class="dai-stat-num">${bindings.length}</div><div class="dai-stat-lbl">Bindings</div></div>
          <div class="dai-stat-box"><div class="dai-stat-num">${faceplates.length}</div><div class="dai-stat-lbl">Faceplates</div></div>
        </div>
      </div>
    `);

    // 3. Staged Design Library 2D Symbols (148x122) Cards
    if (svgAssets.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Design Library 2D Symbols (148×122) · ${svgAssets.length}</span>
            <span class="dai-badge-tag">Sandboxed &lt;img&gt;</span>
          </div>
          <div class="dai-svg-grid">
            ${svgAssets
              .map((svg) => {
                const src = assetToSafeImgSrc(svg);
                const meta = svg.metadata || {};
                const role = meta.isa_role || meta.isaRole || '';
                const ports = Array.isArray(meta.ports) ? meta.ports : [];
                const animParts = Array.isArray(meta.parts)
                  ? meta.parts
                  : Array.isArray(meta.animation_parts)
                    ? meta.animation_parts
                    : Array.isArray(meta.animationParts)
                      ? meta.animationParts
                      : [];
                return `
                  <div class="dai-svg-card">
                    <div class="dai-svg-thumb-148">
                      ${
                        src
                          ? `<img src="${src}" alt="${escHtml(svg.name || 'SVG Symbol')}" />`
                          : `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:11px;">No SVG data</div>`
                      }
                    </div>
                    <div class="dai-svg-card-title" title="${escHtml(svg.name || svg.filename)}">${escHtml(svg.name || svg.filename)}</div>
                    <div class="dai-svg-card-sub">${escHtml(svg.component_slug || svg.filename || '')}${role ? ` · ${escHtml(role)}` : ''}</div>
                    ${
                      ports.length > 0 || animParts.length > 0
                        ? `<div class="dai-chip-wrap">
                             ${ports.map((p) => `<span class="dai-node-chip port" title="Port">${escHtml(typeof p === 'string' ? p : p?.portKey || p?.id || 'port')}</span>`).join('')}
                             ${animParts.map((pt) => `<span class="dai-node-chip part" title="Animation Part">${escHtml(typeof pt === 'string' ? pt : pt?.partKey || pt?.id || 'part')}</span>`).join('')}
                           </div>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `);
    }

    // 4. Staged 3D CAD & Robotics Models (.glb) Cards with "Inspect in 3D" trigger
    if (glbAssets.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>3D GLB Models (${glbAssets.length})</span>
            <span class="dai-badge-tag">glTF 2.0 Binary</span>
          </div>
          ${glbAssets
            .map((glb, glbIdx) => {
              const meta = glb.metadata || {};
              const triangles = Number(meta.triangles ?? 0);
              const byteLen = Number(meta.byte_length ?? 0);
              const archetype = meta.archetype || 'industrial';
              const glbNodes = Array.isArray(meta.nodes) ? meta.nodes : [];
              const joints = glbNodes.filter((n) => String(n).startsWith('JOINT_'));
              const partsList = glbNodes.filter((n) => String(n).startsWith('PART_'));
              const portsList = glbNodes.filter((n) => String(n).startsWith('PORT_'));
              const otherNodes = glbNodes.filter(
                (n) =>
                  !String(n).startsWith('JOINT_') &&
                  !String(n).startsWith('PART_') &&
                  !String(n).startsWith('PORT_')
              );
              const canInspect = Boolean(glb.content_base64);

              return `
                <div class="dai-glb-card">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div style="min-width:0;">
                      <strong style="font-size:12px;color:#e6edf3;">${escHtml(glb.name || glb.filename)}</strong>
                      <div style="font-size:10px;color:#7f96af;font-family:monospace;">${escHtml(glb.filename || 'model.glb')}</div>
                    </div>
                    <button type="button" class="dai-btn xs primary" data-inspect-glb-idx="${glbIdx}"${canInspect ? '' : ' disabled title="Binary GLB data unavailable"'}>
                      ⬡ Inspect in 3D
                    </button>
                  </div>
                  <div class="dai-stats-row" style="grid-template-columns:repeat(3,minmax(0,1fr));">
                    <div class="dai-stat-box"><div class="dai-stat-num">${triangles.toLocaleString()}</div><div class="dai-stat-lbl">Triangles</div></div>
                    <div class="dai-stat-box"><div class="dai-stat-num">${glbNodes.length}</div><div class="dai-stat-lbl">Scene Nodes</div></div>
                    <div class="dai-stat-box"><div class="dai-stat-num" style="font-size:12.5px;">${escHtml(formatBytes(byteLen))}</div><div class="dai-stat-lbl">${escHtml(archetype)}</div></div>
                  </div>
                  ${
                    glbNodes.length > 0
                      ? `<div class="dai-chip-wrap">
                           ${joints.map((n) => `<span class="dai-node-chip joint">${escHtml(n)}</span>`).join('')}
                           ${partsList.map((n) => `<span class="dai-node-chip part">${escHtml(n)}</span>`).join('')}
                           ${portsList.map((n) => `<span class="dai-node-chip port">${escHtml(n)}</span>`).join('')}
                           ${otherNodes.map((n) => `<span class="dai-node-chip">${escHtml(n)}</span>`).join('')}
                         </div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      `);
    }

    if (nodes.length === 0 && pngAssets.length === 0 && svgAssets.length === 0 && glbAssets.length === 0) {
      parts.push(`<div class="dai-empty">No 2D nodes, PNG, SVG, or GLB assets attached to this preview.</div>`);
    }

    previewBodyEl.innerHTML = parts.join('');
    mountActivePreviewStage(preview);
  }

  function renderFaceplateAndTagsTab(preview) {
    disposeActivePreviewWidgets();
    const bp = preview.blueprint || {};
    const faceplates = collectAllFaceplates(bp);
    const bindings = Array.isArray(bp.bindings) ? bp.bindings : [];
    const proposed = Array.isArray(bp.proposedTagMappings) ? bp.proposedTagMappings : [];

    const parts = [];

    if (faceplates.length > 0) {
      faceplates.forEach((fp, fpIdx) => {
        const kpis = Array.isArray(fp.kpis) ? fp.kpis : [];
        const slots = Array.isArray(fp.slots) ? fp.slots : [];
        const cmdSlots = slots.filter((s) => s.kind !== 'setpoint');
        const spSlots = slots.filter((s) => s.kind === 'setpoint');
        const isFocused = Boolean(
          pendingFocusFaceplateNodeId && fp.nodeId && fp.nodeId === pendingFocusFaceplateNodeId
        );

        parts.push(`
          <div class="dai-fp-card${isFocused ? ' is-focused' : ''}" data-fp-idx="${fpIdx}" data-fp-node-id="${escHtml(fp.nodeId || '')}">
            <div class="dai-card-head">
              <div>
                <div style="font-size:12.5px;color:#f0f6fc;">${escHtml(fp.title || 'Equipment Faceplate')}</div>
                <div style="font-size:10.5px;color:#7f96af;font-weight:500;">
                  Profile: ${escHtml(fp.profileId || 'generic')}
                  ${fp.deviceModel ? ` · Model: ${escHtml(fp.deviceModel)}` : ''}
                  ${fp.nodeId ? ` · Node: ${escHtml(fp.nodeId)}` : ''}
                </div>
              </div>
              <span class="dai-pill cyan">Sandbox Mockup</span>
            </div>

            ${
              kpis.length > 0
                ? `<div class="dai-fp-kpi-grid">
                     ${kpis
                       .map((k, kIdx) => {
                         const simVal =
                           kIdx === 0 ? '42.5' : kIdx === 1 ? '14.2' : kIdx === 2 ? '398.0' : '1.0';
                         return `
                           <div class="dai-fp-kpi">
                             <div class="dai-fp-kpi-lbl">${escHtml(k.label || k.id)}</div>
                             <div class="dai-fp-kpi-val">${escHtml(simVal)} <span style="font-size:11px;color:#8ba5bf;">${escHtml(k.unit || '')}</span></div>
                             <div class="dai-fp-kpi-tag" title="${escHtml(k.tagKey)}">${escHtml(k.tagKey || '')} (${escHtml(k.dataType || 'FLOAT32')})</div>
                           </div>
                         `;
                       })
                       .join('')}
                   </div>`
                : ''
            }

            ${
              cmdSlots.length > 0
                ? `<div>
                     <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#7f96af;margin-bottom:5px;">Command Controls (IEC 62443 Guarded)</div>
                     <div class="dai-fp-cmds">
                       ${cmdSlots
                         .map((slot) => {
                           const stCls = String(slot.style || 'run')
                             .toLowerCase()
                             .replace(/[^a-z0-9_-]/g, '');
                           return `
                             <button
                               type="button"
                               class="dai-fp-cmd-btn style-${escHtml(stCls)}"
                               data-fp-sim-cmd="${escHtml(slot.label || slot.slotId)}"
                               data-fp-sim-tag="${escHtml(slot.tagKey || '')}"
                               data-fp-sim-val="${escHtml(slot.writeValue ?? '')}"
                               data-fp-sim-confirm="${slot.confirm ? '1' : '0'}"
                             >
                               <span>${escHtml(slot.label || slot.slotId)}</span>
                               <span style="font-size:9.5px;opacity:0.85;font-family:monospace;">
                                 ${slot.confirm ? '🛡 Confirm · ' : ''}${escHtml(slot.writeMode || 'direct')}${slot.writeValue !== null && slot.writeValue !== undefined ? `=${escHtml(slot.writeValue)}` : ''}
                               </span>
                             </button>
                           `;
                         })
                         .join('')}
                     </div>
                   </div>`
                : ''
            }

            ${
              spSlots.length > 0
                ? `<div style="display:flex;flex-direction:column;gap:7px;">
                     ${spSlots
                       .map((slot, sIdx) => {
                         const minVal = Number.isFinite(Number(slot.min)) ? Number(slot.min) : 0;
                         const maxVal = Number.isFinite(Number(slot.max)) ? Number(slot.max) : 100;
                         const midVal = Number(((minVal + maxVal) / 2).toFixed(1));
                         const hasScaling =
                           Boolean(slot.useScaling) ||
                           (slot.rawMin !== null &&
                             slot.rawMin !== undefined &&
                             slot.rawMax !== null &&
                             slot.rawMax !== undefined);
                         const rawMin = Number.isFinite(Number(slot.rawMin)) ? Number(slot.rawMin) : 0;
                         const rawMax = Number.isFinite(Number(slot.rawMax))
                           ? Number(slot.rawMax)
                           : 16384;
                         const span = maxVal - minVal || 1;
                         const rawVal = Math.round(rawMin + ((midVal - minVal) / span) * (rawMax - rawMin));
                         const sliderId = `daiDockSp_${fpIdx}_${sIdx}`;
                         return `
                           <div class="dai-fp-slider-box">
                             <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                               <span style="font-size:11.5px;font-weight:600;color:#e6edf3;">${escHtml(slot.label || slot.slotId)}</span>
                               <div style="display:flex;align-items:center;gap:5px;">
                                 ${slot.confirm ? '<span class="dai-pill warn" style="padding:1px 5px;font-size:9.5px;">🛡 Confirm</span>' : ''}
                                 <span class="dai-badge-tag" id="${escHtml(sliderId)}_val">${escHtml(midVal)} ${escHtml(slot.unit || '')}</span>
                               </div>
                             </div>
                             <input
                               type="range"
                               class="dai-fp-range"
                               id="${escHtml(sliderId)}"
                               min="${escHtml(minVal)}"
                               max="${escHtml(maxVal)}"
                               step="${escHtml(maxVal - minVal <= 10 ? 0.1 : 0.5)}"
                               value="${escHtml(midVal)}"
                               data-target-val="${escHtml(sliderId)}_val"
                               data-target-raw="${escHtml(sliderId)}_raw"
                               data-unit="${escHtml(slot.unit || '')}"
                               data-min="${escHtml(minVal)}"
                               data-max="${escHtml(maxVal)}"
                               data-raw-min="${escHtml(rawMin)}"
                               data-raw-max="${escHtml(rawMax)}"
                               data-has-scaling="${hasScaling ? '1' : '0'}"
                             />
                             <div style="display:flex;justify-content:space-between;font-size:10px;color:#7f96af;font-family:monospace;">
                               <span>Range: ${escHtml(minVal)}..${escHtml(maxVal)} ${escHtml(slot.unit || '')}</span>
                               <span id="${escHtml(sliderId)}_raw">${hasScaling ? `Raw ${escHtml(rawMin)}..${escHtml(rawMax)} -> ${escHtml(rawVal)}` : `Tag: ${escHtml(slot.tagKey || '')}`}</span>
                             </div>
                           </div>
                         `;
                       })
                       .join('')}
                   </div>`
                : ''
            }

            ${fp.notes ? `<div style="font-size:10.5px;color:#8ba0b8;">${escHtml(fp.notes)}</div>` : ''}
          </div>
        `);
      });
    } else {
      parts.push(`<div class="dai-empty">No faceplates defined in this preview blueprint.</div>`);
    }

    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Bound Live Tags (${bindings.length})</span>
          <span class="dai-badge-tag">Scene Bindings</span>
        </div>
        ${
          bindings.length > 0
            ? `<div class="dai-table-wrap">
                 <table class="dai-table">
                   <thead><tr><th>Node</th><th>Tag Key</th><th>Behavior</th><th>Write Guard</th></tr></thead>
                   <tbody>
                     ${bindings
                       .map((b) => {
                         const wg = b.writeGuard;
                         const guardText =
                           wg && wg.enabled
                             ? `${wg.confirmRequired ? 'Confirm · ' : ''}${wg.min ?? '-∞'}..${wg.max ?? '+∞'} (${(wg.allowedRoles || []).join('/')})`
                             : 'Read-only';
                         return `
                           <tr>
                             <td>${escHtml(b.nodeId || '')}</td>
                             <td>${escHtml(b.tagKey || '')}</td>
                             <td>${escHtml(b.behaviorType || '')}</td>
                             <td>${escHtml(guardText)}</td>
                           </tr>
                         `;
                       })
                       .join('')}
                   </tbody>
                 </table>
               </div>`
            : `<div style="font-size:11px;color:#7f96af;">No tag bindings staged.</div>`
        }
      </div>
    `);

    if (proposed.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Proposed Catalog Register Mappings (${proposed.length})</span>
            <span class="dai-pill warn" style="padding:1px 6px;font-size:10px;">Pending Comm Setup</span>
          </div>
          <div class="dai-table-wrap">
            <table class="dai-table">
              <thead><tr><th>Tag Key</th><th>Register</th><th>Type / Access</th><th>Scale / Unit</th></tr></thead>
              <tbody>
                ${proposed
                  .map(
                    (m) => `
                    <tr>
                      <td title="${escHtml(m.description || '')}">${escHtml(m.tagKey || '')}<div style="color:#6d849e;font-size:9.5px;">${escHtml(m.deviceModel || '')}</div></td>
                      <td>${escHtml(m.registerAddress || '')}<div style="color:#6d849e;font-size:9.5px;">${escHtml(m.functionCode || '')}</div></td>
                      <td>${escHtml(m.dataType || '')} · <strong>${escHtml(m.access || 'R')}</strong></td>
                      <td>×${escHtml(m.scale ?? 1)} ${escHtml(m.unit || '')}</td>
                    </tr>
                  `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `);
    }

    previewBodyEl.innerHTML = parts.join('');

    if (pendingFocusFaceplateNodeId) {
      const targetNodeId = pendingFocusFaceplateNodeId;
      pendingFocusFaceplateNodeId = null;
      const focusedCard = previewBodyEl.querySelector(
        `.dai-fp-card[data-fp-node-id="${cssEscape(targetNodeId)}"]`
      );
      if (focusedCard) {
        focusedCard.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }

  function renderScorecardTab(preview) {
    disposeActivePreviewWidgets();
    const sc = preview.scorecard || {};
    const total = Number(sc.total_score ?? 0);
    const passed = Boolean(sc.passed);
    const breakdown = sc.breakdown && typeof sc.breakdown === 'object' ? sc.breakdown : {};
    const issues = Array.isArray(sc.issues) ? sc.issues : [];
    const history = Array.isArray(preview.hill_climb_history) ? preview.hill_climb_history : [];

    const parts = [];

    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Hill-Climbing Quality Scorecard</span>
          <span class="dai-pill ${passed ? 'ok' : total >= 70 ? 'warn' : 'err'}">${passed ? 'PASSED' : 'REVIEW'} · ${total}/100</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${BREAKDOWN_META.map((dim) => {
            const val = Number(breakdown[dim.key] ?? 0);
            const pct = clampNum((val / dim.max) * 100, 0, 100);
            return `
              <div class="dai-bar-row">
                <div class="dai-bar-head">
                  <span>${escHtml(dim.label)}</span>
                  <span style="font-family:monospace;">${escHtml(val)} / ${dim.max}</span>
                </div>
                <div class="dai-bar-track">
                  <div class="dai-bar-fill" style="width:${pct.toFixed(1)}%;"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `);

    if (history.length > 0) {
      parts.push(`
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Hill-Climbing Trajectory (${history.length} iteration${history.length === 1 ? '' : 's'})</span>
          </div>
          <div class="dai-trajectory">
            ${history
              .map((h, i) => {
                const iter = Number(h.iteration ?? i + 1);
                const s = Number(h.score ?? 0);
                const delta = Number(h.delta ?? 0);
                const deltaStr = i > 0 ? ` (${delta >= 0 ? '+' : ''}${delta})` : '';
                return `${i > 0 ? '<span style="color:#4dd8f5;">→</span>' : ''}<span class="dai-traj-step${h.passed ? ' passed' : ''}">Iter ${iter}: ${s}/100${escHtml(deltaStr)}</span>`;
              })
              .join('')}
          </div>
        </div>
      `);
    }

    parts.push(`
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Verification Findings (${issues.length})</span>
          <span class="dai-pill ${issues.length === 0 ? 'ok' : 'warn'}">${issues.length === 0 ? 'Zero Issues' : `${issues.length} item${issues.length === 1 ? '' : 's'}`}</span>
        </div>
        ${
          issues.length === 0
            ? `<div style="font-size:11.5px;color:#6ee7b7;">All structural, spatial, safety, faceplate, and asset checks passed.</div>`
            : issues
                .map((iss) => {
                  const sev = String(iss.severity || 'low')
                    .toLowerCase()
                    .replace(/[^a-z]/g, '');
                  return `
                    <div class="dai-issue-row sev-${escHtml(sev)}">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                        <strong style="color:#e6edf3;">${escHtml(iss.code || 'ISSUE')}</strong>
                        <span class="dai-badge-tag">${escHtml(sev.toUpperCase())}${iss.target ? ` · ${escHtml(iss.target)}` : ''}</span>
                      </div>
                      <div style="color:#cbd8e6;">${escHtml(iss.message || '')}</div>
                      ${iss.suggested_fix ? `<div style="color:#7dd3fc;font-size:10.5px;">Fix: ${escHtml(iss.suggested_fix)}</div>` : ''}
                    </div>
                  `;
                })
                .join('')
        }
      </div>
    `);

    previewBodyEl.innerHTML = parts.join('');
  }

  function renderActionBar(state, preview) {
    if (!preview) {
      actionBarEl.innerHTML = `
        <div style="font-size:11px;color:#738ba5;text-align:center;">
          Preview actions unlock automatically when a Preview Bundle is staged.
        </div>
      `;
      return;
    }

    const assets = Array.isArray(preview.assets) ? preview.assets : [];
    const hasSvg = assets.some((a) => a.kind === 'svg');
    const hasGlb = assets.some((a) => a.kind === 'glb');
    const hasPng = assets.some((a) => a.kind === 'png');
    const busy = Boolean(state.actionBusy);

    actionBarEl.innerHTML = `
      ${state.actionFeedback ? `<div class="dai-action-feedback ${escHtml(state.actionFeedback.kind)}">${escHtml(state.actionFeedback.text)}</div>` : ''}
      <div class="dai-action-row">
        <select class="dai-select" id="daiApplyModeSel" style="padding:5px 7px;font-size:11px;" title="Scene Apply Mode"${busy ? ' disabled' : ''}>
          <option value="merge"${state.applyMode === 'merge' ? ' selected' : ''}>Merge into Scene</option>
          <option value="replace"${state.applyMode === 'replace' ? ' selected' : ''}>Replace Scene</option>
        </select>
        <button type="button" class="dai-btn sm success" id="daiApplySceneBtn" style="flex:1 1 auto;"${busy ? ' disabled' : ''}>
          ✓ Apply to Scene
        </button>
      </div>
      <div class="dai-action-row">
        <button type="button" class="dai-btn sm" id="daiSaveLibraryBtn" style="flex:1 1 0;"${busy ? ' disabled' : ''}>
          + Save to Design Library
        </button>
        <button type="button" class="dai-btn sm" id="daiSaveTemplateBtn" style="flex:1 1 0;"${busy ? ' disabled' : ''}>
          + Save to Template Library
        </button>
      </div>
      <div class="dai-action-row" style="justify-content:space-between;">
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#7f96af;">Download:</span>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          <button type="button" class="dai-btn xs primary" data-dl-fmt="zip">ZIP Bundle</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="json">JSON</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="svg"${hasSvg ? '' : ' disabled title="No SVG asset in this preview"'}>SVG</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="glb"${hasGlb ? '' : ' disabled title="No GLB asset in this preview"'}>GLB</button>
          <button type="button" class="dai-btn xs" data-dl-fmt="png"${hasPng ? '' : ' disabled title="No PNG asset in this preview"'}>PNG</button>
        </div>
      </div>
    `;
  }

  function renderPreviewPanel(state) {
    const thread = state.activeThread;
    const preview = state.activePreview;

    previewTabBtns.forEach((btn) => {
      const isAct = btn.dataset.prvTab === state.activePreviewTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });

    // Strict WebGL / ResizeObserver hygiene: dispose live 2D/3D widgets whenever the
    // Designer AI view is hidden or the Preview drawer is collapsed.
    if (!state.isVisible || !state.previewOpen) {
      disposeActivePreviewWidgets();
      lastPreviewKey = '';
      if (!preview) {
        previewScoreBadgeEl.style.display = 'none';
        previewSelectorBarEl.style.display = 'none';
        renderActionBar(state, null);
      } else {
        renderActionBar(state, preview);
      }
      return;
    }

    if (!preview) {
      disposeActivePreviewWidgets();
      currentPreviewRef = null;
      currentGlbSources = [];
      lastPreviewKey = '';
      previewScoreBadgeEl.style.display = 'none';
      previewSelectorBarEl.style.display = 'none';
      const isRunning = Boolean(
        thread && (thread.taskStatus === 'running' || thread.taskStatus === 'queued')
      );
      previewBodyEl.innerHTML = `
        <div class="dai-empty" style="margin-top:16px;">
          ${
            isRunning
              ? `<div style="display:inline-flex;align-items:center;gap:8px;color:#5ce1fa;font-weight:600;"><span class="dai-pulse-dot"></span> Swarm is synthesizing &amp; verifying your Preview Bundle…</div>`
              : `<div>No staged Preview Bundle in this conversation yet.</div><div style="margin-top:6px;color:#6a829c;">Send a prompt to generate 2D/3D blueprints, faceplates, SVG symbols, GLB models &amp; quality scorecards.</div>`
          }
        </div>
      `;
      renderActionBar(state, null);
      return;
    }

    const scoreVal = Number(preview.scorecard?.total_score ?? 0);
    const passed = Boolean(preview.scorecard?.passed);
    previewScoreBadgeEl.style.display = 'inline-flex';
    previewScoreBadgeEl.className = `dai-pill ${passed ? 'ok' : scoreVal >= 70 ? 'warn' : 'err'}`;
    previewScoreBadgeEl.textContent = `${scoreVal}/100`;

    if (thread && thread.previews.length > 0) {
      previewSelectorBarEl.style.display = 'flex';
      previewSelEl.innerHTML = thread.previews
        .map((p) => {
          const sel = p.preview_id === preview.preview_id ? ' selected' : '';
          const sc = Number(p.scorecard?.total_score ?? 0);
          return `<option value="${escHtml(p.preview_id)}"${sel}>${escHtml(p.title || p.preview_id)} (${sc}/100)</option>`;
        })
        .join('');
      const st = String(preview.status || 'staged');
      previewStatusPillEl.className = `dai-pill ${st === 'applied' || st === 'saved_library' || st === 'saved_template' ? 'ok' : 'cyan'}`;
      previewStatusPillEl.textContent = st;
    } else {
      previewSelectorBarEl.style.display = 'none';
    }

    // Omit `preview.status` from previewKey so Apply / Save actions update the status pill
    // without tearing down and remounting live 2D/3D viewports.
    const previewKey = `${thread?.thread_id || ''}:${preview.preview_id}:${state.activePreviewTab}:${scoreVal}`;
    if (previewKey !== lastPreviewKey) {
      lastPreviewKey = previewKey;
      if (state.activePreviewTab === 'preview') {
        renderPreviewAssetsTab(preview);
      } else if (state.activePreviewTab === 'faceplate') {
        renderFaceplateAndTagsTab(preview);
      } else {
        renderScorecardTab(preview);
      }
    }

    renderActionBar(state, preview);
  }

  function renderPlatformInspector(state) {
    const ps = state.platformState || {};
    if (ps.loading && !ps.loaded) {
      platformInnerEl.innerHTML = `<div class="dai-empty">Loading Model Router, Skills, Rules, Routes, Tools, Protocols &amp; Channels…</div>`;
      return;
    }

    const modelsCfg = ps.models || {};
    const providers = modelsCfg.providers || {};
    const profiles = Object.keys(
      modelsCfg.routing_profiles || { balanced: 1, local_first: 1, openai_first: 1 }
    );
    const defaultProf = modelsCfg.default_profile || state.selectedProfile || 'balanced';
    const ollama = providers.ollama_local || {};
    const healthProviders = ps.modelsHealth?.providers || {};

    platformInnerEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div>
          <div style="font-size:15px;font-weight:700;color:#f0f6fc;">Platform Control Plane</div>
          <div style="font-size:11.5px;color:#7f96af;">Model Router · RAM-Only Secrets · Hot-Reloadable Skills &amp; Rules · MCP / A2A / OpenAI Interop</div>
        </div>
        <button type="button" class="dai-btn sm" id="daiBackToChatBtn">← Back to Conversation</button>
      </div>

      ${ps.statusNote ? `<div class="dai-action-feedback ${escHtml(ps.statusNote.kind)}">${escHtml(ps.statusNote.text)}</div>` : ''}

      <!-- 1. Model Router & Ollama LAN -->
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Model Router &amp; Local Ollama (WiFi LAN)</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="dai-btn xs" id="daiRefreshPlatformBtn">↻ Refresh All</button>
            <button type="button" class="dai-btn xs primary" id="daiProbeHealthBtn"${ps.probingHealth ? ' disabled' : ''}>
              ${ps.probingHealth ? 'Probing…' : '⚡ Probe Health'}
            </button>
          </div>
        </div>

        <div class="dai-grid-2">
          <div class="dai-field">
            <label class="dai-field-lbl">Default Routing Profile</label>
            <div style="display:flex;gap:6px;">
              <select class="dai-select" id="daiDefaultProfileSel" style="flex:1 1 0;">
                ${profiles.map((p) => `<option value="${escHtml(p)}"${p === defaultProf ? ' selected' : ''}>${escHtml(p)}</option>`).join('')}
              </select>
              <button type="button" class="dai-btn sm" id="daiSaveProfileBtn">Set Default</button>
            </div>
          </div>
          <div class="dai-field">
            <label class="dai-field-lbl">Router Mode</label>
            <div style="display:flex;align-items:center;gap:6px;padding-top:4px;flex-wrap:wrap;">
              <span class="dai-pill ${modelsCfg.mock_mode ? 'warn' : 'ok'}">${modelsCfg.mock_mode ? 'Mock Mode' : 'Live Failover Router'}</span>
              ${ps.modelsHealth ? `<span class="dai-pill cyan">Health: ${escHtml(ps.modelsHealth.status || 'unknown')}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="dai-grid-2" style="margin-top:4px;">
          <div class="dai-field">
            <label class="dai-field-lbl">Ollama LAN Base URL</label>
            <input type="text" class="dai-input" id="daiOllamaUrlInput" value="${escHtml(ollama.api_base || 'http://127.0.0.1:11434')}" placeholder="http://192.168.1.50:11434" />
          </div>
          <div class="dai-field">
            <label class="dai-field-lbl">Ollama Default Model</label>
            <div style="display:flex;gap:6px;">
              <input type="text" class="dai-input" id="daiOllamaModelInput" style="flex:1 1 0;" value="${escHtml(ollama.default_model || 'ollama/qwen2.5:7b')}" placeholder="ollama/qwen2.5:7b" />
              <button type="button" class="dai-btn sm primary" id="daiSaveOllamaBtn">Save Ollama</button>
            </div>
          </div>
        </div>

        ${
          Object.keys(providers).length > 0
            ? `<div class="dai-table-wrap" style="margin-top:4px;">
                 <table class="dai-table">
                   <thead><tr><th>Provider</th><th>Model</th><th>Key Source</th><th>Health Probe</th></tr></thead>
                   <tbody>
                     ${Object.values(providers)
                       .map((p) => {
                         const hp = healthProviders[p.provider_id] || null;
                         const hpText = hp
                           ? `${hp.status || 'unknown'}${hp.latency_ms !== undefined ? ` (${hp.latency_ms}ms)` : ''}${Array.isArray(hp.models) && hp.models.length ? ` · ${hp.models.length} models` : ''}`
                           : 'Not probed';
                         return `
                           <tr>
                             <td><strong>${escHtml(p.display_name || p.provider_id)}</strong><div style="color:#6d849e;font-size:9.5px;">${escHtml(p.provider_id)}</div></td>
                             <td>${escHtml(p.default_model || '-')}</td>
                             <td><span class="dai-pill ${p.secret_configured ? 'ok' : 'warn'}" style="padding:1px 5px;font-size:9.5px;">${escHtml(p.secret_source || 'none')}</span></td>
                             <td>${escHtml(hpText)}</td>
                           </tr>
                         `;
                       })
                       .join('')}
                   </tbody>
                 </table>
               </div>`
            : ''
        }
      </div>

      <!-- 2. RAM-Only Cloud LLM API Secrets -->
      <div class="dai-card">
        <div class="dai-card-head">
          <span>Cloud LLM API Keys (Server Process RAM Only)</span>
          <span class="dai-pill ok">Never Written to Disk / SQLite / localStorage</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:7px;">
          ${CLOUD_SECRET_PROVIDERS.map((sp) => {
            const pub = providers[sp.id] || {};
            const isCfg = Boolean(pub.secret_configured);
            return `
              <div style="display:grid;grid-template-columns:145px minmax(0,1fr) auto auto;gap:6px;align-items:center;">
                <div style="font-size:11.5px;">
                  <strong>${escHtml(sp.label)}</strong>
                  <div style="font-size:9.5px;color:${isCfg ? '#34d399' : '#7f96af'};">${isCfg ? `Configured (${escHtml(pub.secret_source || 'ram')})` : 'Not configured'}</div>
                </div>
                <input type="password" class="dai-input" data-secret-input="${escHtml(sp.id)}" autocomplete="off" placeholder="${escHtml(sp.placeholder)}" />
                <button type="button" class="dai-btn sm primary" data-secret-save="${escHtml(sp.id)}">Set RAM Key</button>
                <button type="button" class="dai-btn sm danger" data-secret-clear="${escHtml(sp.id)}">Clear</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- 3. Hot-Reloadable Skills & Engineering Rules -->
      <div class="dai-grid-2">
        <div class="dai-card">
          <div class="dai-card-head">
            <span>Skills Registry (${(ps.skills || []).length})</span>
            <button type="button" class="dai-btn xs" id="daiReloadSkillsBtn">↻ Hot-Reload</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:230px;overflow-y:auto;">
            ${
              (ps.skills || []).length === 0
                ? '<div style="font-size:11px;color:#7f96af;">No skills loaded.</div>'
                : (ps.skills || [])
                    .map(
                      (s) => `
                    <div style="background:#0c141d;border:1px solid #1e2d3f;border-radius:6px;padding:7px;">
                      <div style="display:flex;justify-content:space-between;gap:6px;font-size:11.5px;">
                        <strong>${escHtml(s.name || s.id)}</strong>
                        <span class="dai-badge-tag">v${escHtml(s.version || '1.0')}</span>
                      </div>
                      <div style="font-size:10.5px;color:#93a8c0;margin-top:2px;">${escHtml(s.description || '')}</div>
                      ${Array.isArray(s.triggers) && s.triggers.length ? `<div class="dai-chip-wrap" style="margin-top:4px;">${s.triggers.slice(0, 6).map((tr) => `<span class="dai-node-chip">${escHtml(tr)}</span>`).join('')}</div>` : ''}
                    </div>
                  `
                    )
                    .join('')
            }
          </div>
        </div>

        <div class="dai-card">
          <div class="dai-card-head">
            <span>Engineering Rules (${(ps.rules || []).length})</span>
            <button type="button" class="dai-btn xs" id="daiReloadRulesBtn">↻ Hot-Reload</button>
          </div>
          <div class="dai-table-wrap" style="max-height:230px;overflow-y:auto;">
            <table class="dai-table">
              <thead><tr><th>Pri</th><th>Rule</th><th>Scope</th><th>Mode</th></tr></thead>
              <tbody>
                ${
                  (ps.rules || [])
                    .map(
                      (r) => `
                    <tr>
                      <td>${escHtml(r.priority)}</td>
                      <td title="${escHtml(r.title || r.id)}">${escHtml(r.id)}</td>
                      <td>${escHtml(r.scope)}</td>
                      <td>${escHtml(r.enforcement)}</td>
                    </tr>
                  `
                    )
                    .join('') || '<tr><td colspan="4">No rules loaded.</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 4. Intent Routes & Unified Tools -->
      <div class="dai-grid-2">
        <div class="dai-card">
          <div class="dai-card-head"><span>Intent Routes (${(ps.routes || []).length})</span></div>
          <div class="dai-table-wrap" style="max-height:200px;overflow-y:auto;">
            <table class="dai-table">
              <thead><tr><th>Route</th><th>Target</th><th>Agents</th></tr></thead>
              <tbody>
                ${
                  (ps.routes || [])
                    .map(
                      (rt) => `
                    <tr>
                      <td><strong>${escHtml(rt.id)}</strong></td>
                      <td>${escHtml(rt.hill_climb_target_score ?? 88)}</td>
                      <td>${escHtml((rt.agents || []).join(', '))}</td>
                    </tr>
                  `
                    )
                    .join('') || '<tr><td colspan="3">No routes.</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>

        <div class="dai-card">
          <div class="dai-card-head"><span>Unified Tools (${(ps.tools || []).length})</span></div>
          <div class="dai-table-wrap" style="max-height:200px;overflow-y:auto;">
            <table class="dai-table">
              <thead><tr><th>Tool</th><th>Risk</th><th>Tags</th></tr></thead>
              <tbody>
                ${
                  (ps.tools || [])
                    .map(
                      (tl) => `
                    <tr>
                      <td title="${escHtml(tl.description || '')}">${escHtml(tl.name)}</td>
                      <td><span class="dai-badge-tag">${escHtml(tl.risk_level || 'read')}</span></td>
                      <td>${escHtml((tl.tags || []).join(', '))}</td>
                    </tr>
                  `
                    )
                    .join('') || '<tr><td colspan="3">No tools.</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 5. Interop Protocols & Omni-Channel Gateway -->
      <div class="dai-grid-2">
        <div class="dai-card">
          <div class="dai-card-head"><span>Interop Protocols (${(ps.protocols || []).length})</span></div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${
              (ps.protocols || [])
                .map((pr) => {
                  const endpoints =
                    pr.endpoints && typeof pr.endpoints === 'object'
                      ? Object.entries(pr.endpoints)
                          .map(([k, v]) => `${k}: ${v}`)
                          .join(' · ')
                      : '';
                  return `
                    <div style="background:#0c141d;border:1px solid #1e2d3f;border-radius:6px;padding:7px;">
                      <div style="display:flex;justify-content:space-between;gap:6px;font-size:11.5px;">
                        <strong>${escHtml(pr.display_name || pr.protocol_id)}</strong>
                        <span class="dai-badge-tag">v${escHtml(pr.version || '1.0')}</span>
                      </div>
                      ${endpoints ? `<div style="font-size:10px;color:#7dd3fc;font-family:monospace;margin-top:3px;">${escHtml(endpoints)}</div>` : ''}
                    </div>
                  `;
                })
                .join('') || '<div style="font-size:11px;color:#7f96af;">No protocols reported.</div>'
            }
          </div>
        </div>

        <div class="dai-card">
          <div class="dai-card-head"><span>Omni-Channel Gateway (${(ps.channels || []).length})</span></div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${
              (ps.channels || [])
                .map(
                  (ch) => `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 8px;background:#0c141d;border:1px solid #1e2d3f;border-radius:6px;font-size:11.5px;">
                  <span><strong>${escHtml(ch.display_name || ch.channel_id)}</strong> <span style="color:#6d849e;font-family:monospace;font-size:10px;">(${escHtml(ch.channel_id)})</span></span>
                  <span class="dai-pill ${ch.enabled ? 'ok' : ''}" style="padding:1px 6px;font-size:10px;">${ch.enabled ? 'Enabled' : 'Disabled'}</span>
                </div>
              `
                )
                .join('') || '<div style="font-size:11px;color:#7f96af;">No channels reported.</div>'
            }
          </div>
        </div>
      </div>
    `;
  }

  function render(state, meta = {}) {
    if (disposed) return;
    const reason = meta?.reason || 'update';
    renderHeader(state);
    renderSidebar(state);

    const isChat = state.activeCenterTab !== 'platform';
    centerChatViewEl.style.display = isChat ? 'flex' : 'none';
    centerPlatformViewEl.style.display = isChat ? 'none' : 'flex';

    if (isChat) {
      renderChatStream(state);
    } else if (
      reason.startsWith('platform') ||
      reason === 'center-tab' ||
      reason === 'init-complete' ||
      !platformInnerEl.hasChildNodes()
    ) {
      // HIGH-1: never rebuild platform inspector on 'activated' when already populated (preserves typed inputs)
      renderPlatformInspector(state);
    }

    renderPreviewPanel(state);
  }

  function autoResizeComposer() {
    composerInputEl.style.height = 'auto';
    const nextH = Math.min(168, Math.max(44, composerInputEl.scrollHeight));
    composerInputEl.style.height = `${nextH}px`;
  }

  // -------------------------------------------------------------------------
  // Delegated Event Handlers -> Controller Actions
  // -------------------------------------------------------------------------

  sidebarToggleBtn.addEventListener('click', () => {
    controller.toggleSidebar();
  });

  togglePreviewBtn.addEventListener('click', () => {
    controller.togglePreviewPane();
  });

  togglePlatformBtn.addEventListener('click', () => {
    const st = controller.getState();
    controller.setCenterTab(st.activeCenterTab === 'platform' ? 'chat' : 'platform');
  });

  hideViewBtn.addEventListener('click', () => {
    // Non-blocking: disposes active WebGL/2D preview widgets and hides the view; background tasks remain alive!
    disposeActivePreviewWidgets();
    lastPreviewKey = '';
    onRequestClose?.();
  });

  newConvBtn.addEventListener('click', async () => {
    await controller.newConversation();
    composerInputEl.focus();
  });

  refreshThreadsBtn.addEventListener('click', () => {
    controller.refreshThreads();
  });

  // Sidebar click & inline rename handling
  sidebarListEl.addEventListener('click', (ev) => {
    const saveBtn = ev.target.closest?.('[data-rename-save]');
    if (saveBtn) {
      ev.stopPropagation();
      const tid = saveBtn.dataset.renameSave;
      const inp = sidebarListEl.querySelector(`[data-rename-input="${cssEscape(tid)}"]`);
      controller.renameThread(tid, inp?.value || '');
      return;
    }

    const cancelBtn = ev.target.closest?.('[data-rename-cancel]');
    if (cancelBtn) {
      ev.stopPropagation();
      controller.cancelRenameThread();
      return;
    }

    if (ev.target.closest?.('[data-rename-input]')) {
      ev.stopPropagation();
      return;
    }

    const actBtn = ev.target.closest?.('[data-act]');
    if (actBtn) {
      ev.stopPropagation();
      const act = actBtn.dataset.act;
      const tid = actBtn.dataset.tid;
      if (act === 'pin') controller.togglePinThread(tid);
      else if (act === 'rename') controller.startRenameThread(tid);
      else if (act === 'delete') controller.deleteThread(tid);
      return;
    }

    const row = ev.target.closest?.('[data-thread-id]');
    if (row) {
      controller.selectThread(row.dataset.threadId);
    }
  });

  sidebarListEl.addEventListener('keydown', (ev) => {
    const inp = ev.target.closest?.('[data-rename-input]');
    if (inp) {
      const tid = inp.dataset.renameInput;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        controller.renameThread(tid, inp.value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        controller.cancelRenameThread();
      }
      return;
    }

    const row = ev.target.closest?.('[data-thread-id]');
    if (row && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      controller.selectThread(row.dataset.threadId);
    }
  });

  // Quick-start prompt chips (both welcome hero & compact top strip)
  function handleQuickPromptClick(ev) {
    const btn = ev.target.closest?.('[data-quick-idx]');
    if (!btn) return;
    const item = QUICK_PROMPTS[Number(btn.dataset.quickIdx)];
    if (!item) return;
    composerInputEl.value = item.prompt;
    controller.setDraftPrompt(item.prompt);
    autoResizeComposer();
    composerInputEl.focus();
  }
  quickStripEl.addEventListener('click', handleQuickPromptClick);
  chatColumnEl.addEventListener('click', handleQuickPromptClick);

  // Composer input, profile & submit
  composerInputEl.addEventListener('input', () => {
    controller.setDraftPrompt(composerInputEl.value);
    autoResizeComposer();
  });

  composerInputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      const text = composerInputEl.value.trim();
      if (!text) return;
      composerInputEl.value = '';
      autoResizeComposer();
      controller.submitPrompt(text);
    }
  });

  sendBtn.addEventListener('click', () => {
    const text = composerInputEl.value.trim();
    if (!text) {
      composerInputEl.focus();
      return;
    }
    composerInputEl.value = '';
    autoResizeComposer();
    controller.submitPrompt(text);
  });

  cancelTaskBtn.addEventListener('click', () => {
    controller.cancelActiveTask();
  });

  profileSelEl.addEventListener('change', () => {
    controller.setSelectedProfile(profileSelEl.value);
  });

  // Preview tabs & version selector
  previewTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      controller.setPreviewTab(btn.dataset.prvTab || 'preview');
    });
  });

  previewSelEl.addEventListener('change', () => {
    controller.selectPreview(previewSelEl.value);
  });

  // Preview mode toggle, "Inspect in 3D", and Interactive Faceplate Sandbox mockup (zero live PLC writes)
  previewBodyEl.addEventListener('click', (ev) => {
    const modeBtn = ev.target.closest?.('[data-prv-mode]');
    if (modeBtn && !modeBtn.disabled) {
      const nextMode = modeBtn.dataset.prvMode;
      if (
        (nextMode === '2d' || nextMode === 'png' || nextMode === '3d') &&
        nextMode !== activePreviewMode &&
        currentPreviewRef
      ) {
        activePreviewMode = nextMode;
        mountActivePreviewStage(currentPreviewRef);
      }
      return;
    }

    const inspectBtn = ev.target.closest?.('[data-inspect-glb-idx]');
    if (inspectBtn && !inspectBtn.disabled && currentPreviewRef) {
      const assetIdx = Number(inspectBtn.dataset.inspectGlbIdx);
      const foundIdx = currentGlbSources.findIndex(
        (s) => s.sourceKind === 'staged_glb' && s.assetIdx === assetIdx
      );
      if (foundIdx >= 0) {
        activeGlbIndex = foundIdx;
      } else {
        activeGlbIndex = 0;
      }
      activePreviewMode = '3d';
      mountActivePreviewStage(currentPreviewRef);
      previewBodyEl.scrollTo?.({ top: 0, behavior: 'smooth' });
      return;
    }

    const cmdBtn = ev.target.closest?.('[data-fp-sim-cmd]');
    if (!cmdBtn) return;
    const label = cmdBtn.dataset.fpSimCmd || 'Command';
    const tag = cmdBtn.dataset.fpSimTag || '';
    const val = cmdBtn.dataset.fpSimVal || '';
    const needsConfirm = cmdBtn.dataset.fpSimConfirm === '1';
    const msg = `Sandbox simulation only (no live write): ${label} -> ${tag}${val ? ` = ${val}` : ''}${needsConfirm ? ' [Confirmation Required]' : ''}`;
    toast?.(msg);
  });

  previewBodyEl.addEventListener('change', (ev) => {
    if (ev.target?.id === 'daiGlbSourceSel' && currentPreviewRef) {
      const nextIdx = Number(ev.target.value);
      if (Number.isFinite(nextIdx) && nextIdx >= 0 && nextIdx < currentGlbSources.length) {
        activeGlbIndex = nextIdx;
        if (activePreviewMode === '3d') {
          mountActivePreviewStage(currentPreviewRef);
        }
      }
    }
  });

  previewBodyEl.addEventListener('input', (ev) => {
    const range = ev.target.closest?.('.dai-fp-range');
    if (!range) return;
    const val = Number(range.value);
    const unit = range.dataset.unit || '';
    const valEl = previewBodyEl.querySelector(`#${cssEscape(range.dataset.targetVal || '')}`);
    if (valEl) valEl.textContent = `${val} ${unit}`.trim();

    if (range.dataset.hasScaling === '1') {
      const minV = Number(range.dataset.min || 0);
      const maxV = Number(range.dataset.max || 100);
      const rMin = Number(range.dataset.rawMin || 0);
      const rMax = Number(range.dataset.rawMax || 16384);
      const span = maxV - minV || 1;
      const raw = Math.round(rMin + ((val - minV) / span) * (rMax - rMin));
      const rawEl = previewBodyEl.querySelector(`#${cssEscape(range.dataset.targetRaw || '')}`);
      if (rawEl) rawEl.textContent = `Raw ${rMin}..${rMax} -> ${raw}`;
    }
  });

  // Preview Action Bar delegation
  actionBarEl.addEventListener('change', (ev) => {
    if (ev.target?.id === 'daiApplyModeSel') {
      controller.setApplyMode(ev.target.value);
    }
  });

  actionBarEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest?.('button');
    if (!btn || btn.disabled) return;
    if (btn.id === 'daiApplySceneBtn') controller.applyPreview();
    else if (btn.id === 'daiSaveLibraryBtn') controller.saveToLibrary();
    else if (btn.id === 'daiSaveTemplateBtn') controller.saveToTemplate();
    else if (btn.dataset.dlFmt) controller.downloadPreview(btn.dataset.dlFmt);
  });

  // Platform Control Plane delegation
  platformInnerEl.addEventListener('click', async (ev) => {
    const btn = ev.target.closest?.('button');
    if (!btn || btn.disabled) return;

    if (btn.id === 'daiBackToChatBtn') {
      controller.setCenterTab('chat');
      return;
    }
    if (btn.id === 'daiRefreshPlatformBtn') {
      controller.clearPlatformNote();
      await controller.loadPlatformInspector({ force: true });
      return;
    }
    if (btn.id === 'daiProbeHealthBtn') {
      await controller.probeModelsHealth();
      return;
    }
    if (btn.id === 'daiSaveProfileBtn') {
      const sel = platformInnerEl.querySelector('#daiDefaultProfileSel');
      if (sel?.value) await controller.updateDefaultProfile(sel.value);
      return;
    }
    if (btn.id === 'daiSaveOllamaBtn') {
      const urlEl = platformInnerEl.querySelector('#daiOllamaUrlInput');
      const modelEl = platformInnerEl.querySelector('#daiOllamaModelInput');
      await controller.updateOllamaConfig({
        apiBase: urlEl?.value?.trim() || '',
        defaultModel: modelEl?.value?.trim() || '',
      });
      return;
    }
    if (btn.dataset.secretSave) {
      const pid = btn.dataset.secretSave;
      const inp = platformInnerEl.querySelector(`[data-secret-input="${cssEscape(pid)}"]`);
      const keyVal = inp?.value?.trim() || '';
      const ok = await controller.setProviderSecret(pid, keyVal);
      if (ok && inp) inp.value = '';
      return;
    }
    if (btn.dataset.secretClear) {
      await controller.clearProviderSecret(btn.dataset.secretClear);
      return;
    }
    if (btn.id === 'daiReloadSkillsBtn') {
      await controller.reloadSkills();
      return;
    }
    if (btn.id === 'daiReloadRulesBtn') {
      await controller.reloadRules();
    }
  });

  // Mount once into container & subscribe to persistent controller
  containerEl.innerHTML = '';
  containerEl.appendChild(root);

  const unsubscribe = controller.subscribe(render);
  render(controller.getState(), { reason: 'mount' });

  function focusComposer() {
    if (disposed) return;
    if (controller.getState().activeCenterTab === 'chat') {
      composerInputEl.focus();
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    disposeActivePreviewWidgets();
    currentPreviewRef = null;
    currentGlbSources = [];
    unsubscribe();
    root.remove();
  }

  return {
    root,
    focusComposer,
    dispose,
  };
}
