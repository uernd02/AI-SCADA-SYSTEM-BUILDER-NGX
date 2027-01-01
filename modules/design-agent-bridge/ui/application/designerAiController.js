// Application Layer — Persistent Non-Blocking Designer AI Controller & Stream Orchestrator.
// Lives independently of whether the Designer AI view is currently visible:
//   - Switching away (`deactivate()`) NEVER aborts active SSE streams or clears thread state.
//   - Publishes background activity rollups via `subscribeActivity()` for WinCC left-rail badges.
//   - Enforces MEDIUM-2 race guards: per-thread stream detachment on re-submit, stale-task event
//     filtering (`taskId !== thread.activeTaskId`), submit sequence guards, and coalesced refreshes.
//   - Zero DOM dependencies (100% unit-testable in Node.js and browsers).

import {
  DEFAULT_THREAD_TITLE,
  deriveAutoTitle,
  isDefaultThreadTitle,
  makeClientThreadId,
  partitionThreads,
  sortThreadsPinnedFirst,
  summarizeBackgroundActivity,
} from '../domain/threadState.js';
import defaultApi from '../adapters/designAgentApi.js';

function cleanOptionalId(val) {
  const s = String(val ?? '').trim();
  return s || null;
}

function normalizeProjectContext(ctx = {}) {
  const src = ctx && typeof ctx === 'object' ? ctx : {};
  const projectId = cleanOptionalId(src.projectId);
  const sceneId = cleanOptionalId(src.sceneId);
  const activeZoneId = cleanOptionalId(src.activeZoneId ?? src.zoneId);
  const activeZoneName = cleanOptionalId(src.activeZoneName ?? src.zoneName);
  return {
    projectId,
    projectName: String(src.projectName ?? '').trim() || projectId || 'Active SCADA Project',
    sceneId,
    sceneName: String(src.sceneName ?? '').trim() || sceneId || 'Default Scene',
    activeZoneId,
    activeZoneName,
  };
}

function isUnsupportedRouteError(err) {
  const status = Number(err?.status || 0);
  return status === 404 || status === 405 || status === 501;
}

/**
 * Create a persistent non-blocking Designer AI controller.
 *
 * @param {{
 *   api?: ReturnType<import('../adapters/designAgentApi.js').createDesignAgentApi>,
 *   projectContext?: Record<string, any>,
 *   toast?: (msg: string) => void,
 *   onApplied?: (res: any) => Promise<void> | void,
 *   onDownload?: (info: { blob: Blob, filename: string, contentType: string }) => void,
 * }} [options]
 */
export function createDesignerAiController({
  api = defaultApi,
  projectContext: initialProjectContext = {},
  toast = undefined,
  onApplied = undefined,
  onDownload = undefined,
} = {}) {
  let disposed = false;
  let initialized = false;
  let initializingPromise = null;
  let isVisible = false;

  // Multi-thread & workspace UI state
  /** @type {Map<string, any>} */
  const threads = new Map();
  let activeThreadId = null;
  let sidebarCollapsed = false;
  let previewOpen = true;
  let activeCenterTab = 'chat'; // 'chat' | 'platform'
  let activePreviewTab = 'preview'; // 'preview' | 'faceplate' | 'scorecard'
  let editingThreadId = null;

  let selectedProfile = 'balanced';
  let userSelectedProfile = false;
  let availableProfiles = ['balanced', 'local_first', 'openai_first'];
  let applyMode = 'merge';
  let sidecarHealth = null;
  let actionFeedback = null; // { kind: 'ok'|'err', text: string } | null
  let actionBusy = false;

  let projectContext = normalizeProjectContext(initialProjectContext);

  // Active non-blocking background SSE streams & coalesced refreshes
  /** @type {Map<string, { controller: AbortController, threadId: string, taskId: string }>} */
  const activeStreams = new Map();
  /** @type {Map<string, Promise<void>>} */
  const pendingThreadRefreshes = new Map();

  // Platform Control Plane cache
  const platformState = {
    loading: false,
    loaded: false,
    models: null,
    modelsHealth: null,
    probingHealth: false,
    skills: [],
    rules: [],
    routes: [],
    tools: [],
    protocols: [],
    channels: [],
    statusNote: null,
  };

  // Subscribers
  /** @type {Set<(snapshot: any, meta?: { reason: string }) => void>} */
  const listeners = new Set();
  /** @type {Set<(activity: { runningCount: number, readyCount: number, hasRunning: boolean, hasReady: boolean }) => void>} */
  const activityListeners = new Set();
  let lastActivityKey = '';

  // -------------------------------------------------------------------------
  // State Helpers & Subscription Broadcast
  // -------------------------------------------------------------------------

  function getActiveThread() {
    if (!activeThreadId || !threads.has(activeThreadId)) return null;
    return threads.get(activeThreadId);
  }

  function getActivePreview(thread = getActiveThread()) {
    if (!thread || !Array.isArray(thread.previews) || thread.previews.length === 0) return null;
    if (thread.selectedPreviewId) {
      const found = thread.previews.find((p) => p.preview_id === thread.selectedPreviewId);
      if (found) return found;
    }
    return thread.previews[0] || null;
  }

  function getActivity() {
    return summarizeBackgroundActivity(threads, activeStreams);
  }

  function emitActivityIfChanged(force = false) {
    if (disposed) return;
    const act = getActivity();
    const key = `${act.runningCount}:${act.readyCount}:${act.hasRunning}:${act.hasReady}`;
    if (!force && key === lastActivityKey) return;
    lastActivityKey = key;
    for (const fn of Array.from(activityListeners)) {
      try {
        fn(act);
      } catch {
        // Isolate listener failures
      }
    }
  }

  function getState() {
    const sortedThreads = sortThreadsPinnedFirst(threads.values());
    const { pinned, recent } = partitionThreads(sortedThreads);
    const activeThread = getActiveThread();
    const activePreview = getActivePreview(activeThread);
    return {
      initialized,
      isVisible,
      threads,
      sortedThreads,
      pinnedThreads: pinned,
      recentThreads: recent,
      activeThreadId,
      activeThread,
      activePreview,
      sidebarCollapsed,
      previewOpen,
      activeCenterTab,
      activePreviewTab,
      editingThreadId,
      selectedProfile,
      availableProfiles: availableProfiles.slice(),
      applyMode,
      sidecarHealth,
      actionFeedback,
      actionBusy,
      activeStreams,
      projectContext: { ...projectContext },
      platformState: { ...platformState },
      activity: getActivity(),
    };
  }

  function notify(reason = 'update') {
    if (disposed) return;
    emitActivityIfChanged(false);
    const snap = getState();
    for (const fn of Array.from(listeners)) {
      try {
        fn(snap, { reason });
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function subscribeActivity(listener) {
    if (typeof listener !== 'function') return () => {};
    activityListeners.add(listener);
    try {
      listener(getActivity());
    } catch {
      // ignore initial callback error
    }
    return () => {
      activityListeners.delete(listener);
    };
  }

  function ensureThreadState(threadId, patch = {}) {
    const id = String(threadId || '').trim() || makeClientThreadId();
    let t = threads.get(id);
    if (!t) {
      t = {
        thread_id: id,
        title: patch.title || DEFAULT_THREAD_TITLE,
        is_pinned: Boolean(patch.is_pinned ?? patch.isPinned ?? false),
        project_id: patch.project_id ?? projectContext.projectId,
        scene_id: patch.scene_id ?? projectContext.sceneId,
        updated_at: patch.updated_at || new Date().toISOString(),
        message_count: Number(patch.message_count || 0),
        messages: [],
        events: [],
        eventIds: new Set(),
        activeTaskId: null,
        taskStatus: 'idle',
        routeInfo: null,
        hillClimbSteps: [],
        previews: [],
        selectedPreviewId: null,
        draftPrompt: '',
        loaded: false,
        isLocalOnly: Boolean(patch.isLocalOnly),
        submitSeq: 0,
      };
      threads.set(id, t);
    } else {
      if (patch.title && (isDefaultThreadTitle(t.title) || !patch.preserveExistingTitle)) {
        t.title = patch.title;
      }
      if (patch.is_pinned !== undefined || patch.isPinned !== undefined) {
        t.is_pinned = Boolean(patch.is_pinned ?? patch.isPinned);
      }
      if (patch.project_id !== undefined) t.project_id = patch.project_id;
      if (patch.scene_id !== undefined) t.scene_id = patch.scene_id;
      if (patch.updated_at) t.updated_at = patch.updated_at;
      if (patch.message_count !== undefined) t.message_count = Number(patch.message_count);
      if (patch.isLocalOnly === false) t.isLocalOnly = false;
    }
    return t;
  }

  function syncProfilesFromModels(modelsConfig, { preferDefault = false } = {}) {
    const rawProfiles =
      modelsConfig &&
      typeof modelsConfig.routing_profiles === 'object' &&
      modelsConfig.routing_profiles !== null
        ? Object.keys(modelsConfig.routing_profiles).filter((k) => String(k || '').trim())
        : [];
    availableProfiles =
      rawProfiles.length > 0 ? rawProfiles : ['balanced', 'local_first', 'openai_first'];
    const serverDefault = String(modelsConfig?.default_profile || '').trim();

    if (preferDefault && serverDefault && availableProfiles.includes(serverDefault)) {
      selectedProfile = serverDefault;
    } else if (!availableProfiles.includes(selectedProfile)) {
      selectedProfile =
        serverDefault && availableProfiles.includes(serverDefault)
          ? serverDefault
          : availableProfiles[0];
    }
  }

  // -------------------------------------------------------------------------
  // Non-Blocking SSE Stream & MEDIUM-2 Race Guards
  // -------------------------------------------------------------------------

  function detachThreadStreams(threadId, { keepTaskId = null } = {}) {
    let detached = false;
    for (const [tid, entry] of Array.from(activeStreams.entries())) {
      if (entry.threadId === threadId && tid !== keepTaskId) {
        try {
          entry.controller.abort();
        } catch {
          // ignore
        }
        activeStreams.delete(tid);
        detached = true;
      }
    }
    if (detached) {
      notify('streams-detached');
    }
  }

  async function refreshThreadData(threadId, { quiet = true } = {}) {
    const t = threads.get(threadId);
    if (!t || t.isLocalOnly || disposed) return;
    if (pendingThreadRefreshes.has(threadId)) {
      return pendingThreadRefreshes.get(threadId);
    }

    const reqPromise = (async () => {
      try {
        const [msgRes, prvRes] = await Promise.all([
          api.getThreadMessages(threadId, { limit: 120 }),
          api.listPreviews(threadId, { limit: 30 }),
        ]);
        if (disposed || !threads.has(threadId)) return;

        if (Array.isArray(msgRes?.messages)) {
          t.messages = msgRes.messages;
          t.message_count = msgRes.messages.length;
        }
        if (Array.isArray(prvRes?.previews)) {
          t.previews = prvRes.previews;
          if (
            t.previews.length > 0 &&
            (!t.selectedPreviewId || !t.previews.some((p) => p.preview_id === t.selectedPreviewId))
          ) {
            t.selectedPreviewId = t.previews[0].preview_id;
          }
          if (t.previews.length > 0 && t.taskStatus === 'idle') {
            t.taskStatus = 'preview_ready';
          }
        }
        t.loaded = true;
        notify('thread-refreshed');
      } catch (err) {
        if (!quiet) toast?.(`Could not load thread ${threadId}: ${err.message}`);
      } finally {
        pendingThreadRefreshes.delete(threadId);
      }
    })();

    pendingThreadRefreshes.set(threadId, reqPromise);
    return reqPromise;
  }

  function handleIncomingAgentEvent(threadId, taskId, evt) {
    if (disposed || !evt || typeof evt !== 'object') return;
    const t = threads.get(threadId);
    if (!t) return;

    // MEDIUM-2 guard: ignore stale events from an older/superseded task on the same thread
    if (t.activeTaskId && taskId && taskId !== t.activeTaskId) return;

    const eventId = String(
      evt.event_id || `${taskId}_${evt.kind}_${evt.timestamp}_${t.events.length}`
    );
    if (t.eventIds.has(eventId)) return;
    t.eventIds.add(eventId);
    t.events.push(evt);
    t.updated_at = evt.timestamp || new Date().toISOString();

    const kind = String(evt.kind || '');
    const data = evt.data && typeof evt.data === 'object' ? evt.data : {};

    if (kind === 'task_started') {
      t.taskStatus = 'running';
    } else if (kind === 'routed' && data.route) {
      t.routeInfo = data.route;
    } else if (kind === 'review' && data.score !== undefined) {
      const iter = Number(data.iteration ?? t.hillClimbSteps.length + 1);
      const existingIdx = t.hillClimbSteps.findIndex((s) => s.iteration === iter);
      const stepObj = {
        iteration: iter,
        score: Number(data.score),
        passed: Boolean(data.passed),
        accepted: Boolean(data.accepted),
        issueCount: Array.isArray(data.issue_codes) ? data.issue_codes.length : 0,
      };
      if (existingIdx >= 0) t.hillClimbSteps[existingIdx] = stepObj;
      else t.hillClimbSteps.push(stepObj);
    } else if (kind === 'preview_ready') {
      t.taskStatus = 'preview_ready';
      if (data.preview_id) {
        t.selectedPreviewId = String(data.preview_id);
      }
      if (activeThreadId === threadId && isVisible) {
        previewOpen = true;
      }
    } else if (kind === 'completed') {
      t.taskStatus = String(data.status || 'preview_ready');
      if (data.preview_id) {
        t.selectedPreviewId = String(data.preview_id);
      }
      if (t.activeTaskId === taskId) {
        t.activeTaskId = null;
      }
    } else if (kind === 'error') {
      t.taskStatus = data.cancelled ? 'cancelled' : 'failed';
      if (t.activeTaskId === taskId) {
        t.activeTaskId = null;
      }
    }

    notify('agent-event');
  }

  function attachTaskEventStream(threadId, taskId) {
    if (!taskId || activeStreams.has(taskId) || disposed) return;

    // MEDIUM-2 guard: detach any older stream on this thread before attaching new one
    detachThreadStreams(threadId, { keepTaskId: taskId });

    const controller = new AbortController();
    activeStreams.set(taskId, { controller, threadId, taskId });
    notify('stream-attached');

    api.streamTaskEvents(taskId, {
      signal: controller.signal,
      onEvent: (evt) => {
        handleIncomingAgentEvent(threadId, taskId, evt);
      },
      onClose: async ({ aborted, error }) => {
        if (error && !disposed && !aborted) {
          handleIncomingAgentEvent(threadId, taskId, {
            event_id: `err_${taskId}_${Date.now()}`,
            thread_id: threadId,
            task_id: taskId,
            kind: 'error',
            agent: 'stream_client',
            message: error.message || 'Event stream disconnected.',
            data: { error: error.message || 'stream error' },
            timestamp: new Date().toISOString(),
          });
        }

        if (activeStreams.get(taskId)?.controller === controller) {
          activeStreams.delete(taskId);
        }

        const t = threads.get(threadId);
        const superseded =
          aborted || !t || Boolean(t.activeTaskId && t.activeTaskId !== taskId);

        if (!disposed && !superseded) {
          // Reconcile final task status once on terminal close and perform single coalesced refresh
          try {
            const st = await api.getTask(taskId);
            if (!disposed && t && (!t.activeTaskId || t.activeTaskId === taskId) && st?.status) {
              t.taskStatus = st.status;
              if (st.preview_id) t.selectedPreviewId = st.preview_id;
              if (t.activeTaskId === taskId && !['running', 'queued'].includes(st.status)) {
                t.activeTaskId = null;
              }
            }
          } catch {
            // ignore reconciliation errors
          }

          if (!disposed && (!t.activeTaskId || t.activeTaskId === taskId)) {
            await refreshThreadData(threadId);
          }

          if (!disposed && !isVisible && t.taskStatus === 'preview_ready') {
            toast?.(`Design Builder AI preview ready: "${t.title}"`);
          }
          notify('stream-closed');
        } else if (!disposed) {
          notify('stream-superseded');
        }
      },
    });
  }

  // -------------------------------------------------------------------------
  // Initialization & Lifecycle (Non-Blocking Activate / Deactivate)
  // -------------------------------------------------------------------------

  async function init() {
    if (disposed) return;
    if (initializingPromise) return initializingPromise;

    initializingPromise = (async () => {
      try {
        const [healthRes, threadsRes, tasksRes, modelsRes] = await Promise.all([
          api.getHealth().catch(() => null),
          api.listThreads(projectContext.projectId, { limit: 60 }).catch(() => ({ threads: [] })),
          api.listTasks().catch(() => ({ tasks: [] })),
          api.getModels().catch(() => null),
        ]);
        if (disposed) return;

        sidecarHealth = healthRes;
        if (modelsRes) {
          platformState.models = modelsRes;
          syncProfilesFromModels(modelsRes, { preferDefault: !userSelectedProfile });
        }

        const serverThreads = Array.isArray(threadsRes?.threads) ? threadsRes.threads : [];
        for (const st of serverThreads) {
          ensureThreadState(st.thread_id, {
            title: st.title,
            is_pinned: st.is_pinned,
            project_id: st.project_id,
            scene_id: st.scene_id,
            updated_at: st.updated_at,
            message_count: st.message_count,
            isLocalOnly: false,
          });
        }

        // Re-attach SSE streams for running/queued tasks; never resurrect terminal tasks for deleted threads
        const serverTasks = Array.isArray(tasksRes?.tasks) ? tasksRes.tasks : [];
        for (const tk of serverTasks) {
          const isActiveTask = tk.status === 'running' || tk.status === 'queued';
          if (!isActiveTask && !threads.has(tk.thread_id)) continue;
          const t = ensureThreadState(tk.thread_id, { isLocalOnly: false });
          if (isActiveTask) {
            t.activeTaskId = tk.task_id;
            t.taskStatus = tk.status;
            attachTaskEventStream(tk.thread_id, tk.task_id);
          } else if (t.taskStatus === 'idle' && tk.status) {
            t.taskStatus = tk.status;
            if (tk.preview_id && !t.selectedPreviewId) t.selectedPreviewId = tk.preview_id;
          }
        }

        initialized = true;
        if (threads.size === 0) {
          await newConversation({ silentCreate: true });
        } else if (!activeThreadId || !threads.has(activeThreadId)) {
          const sorted = sortThreadsPinnedFirst(threads.values());
          selectThread(sorted[0].thread_id);
        } else {
          notify('init-complete');
        }
      } catch (err) {
        if (!disposed) {
          initialized = true;
          toast?.(`Design Builder AI initialization warning: ${err.message}`);
          if (threads.size === 0) {
            ensureLocalDraftConversation();
          }
          notify('init-warning');
        }
      } finally {
        initializingPromise = null;
      }
    })();

    return initializingPromise;
  }

  function ensureLocalDraftConversation() {
    const id = makeClientThreadId();
    ensureThreadState(id, {
      title: DEFAULT_THREAD_TITLE,
      is_pinned: false,
      project_id: projectContext.projectId,
      scene_id: projectContext.sceneId,
      isLocalOnly: true,
    });
    activeThreadId = id;
    activeCenterTab = 'chat';
    actionFeedback = null;
    editingThreadId = null;
    return id;
  }

  function hasActiveStreamForThread(threadId) {
    for (const entry of activeStreams.values()) {
      if (entry.threadId === threadId) return true;
    }
    return false;
  }

  let threadsRefreshSeq = 0;

  function syncProjectContext(nextCtx) {
    if (!nextCtx || typeof nextCtx !== 'object') return false;
    const merged = { ...projectContext, ...nextCtx };
    if ('zoneId' in nextCtx && !('activeZoneId' in nextCtx)) {
      merged.activeZoneId = nextCtx.zoneId;
    }
    if ('zoneName' in nextCtx && !('activeZoneName' in nextCtx)) {
      merged.activeZoneName = nextCtx.zoneName;
    }
    const normalized = normalizeProjectContext(merged);
    const projectSwitched = normalized.projectId !== projectContext.projectId;
    const changed =
      projectSwitched ||
      normalized.projectName !== projectContext.projectName ||
      normalized.sceneId !== projectContext.sceneId ||
      normalized.sceneName !== projectContext.sceneName ||
      normalized.activeZoneId !== projectContext.activeZoneId ||
      normalized.activeZoneName !== projectContext.activeZoneName;

    if (changed) {
      projectContext = normalized;
      notify('project-context');
      if (initialized && projectSwitched) {
        refreshThreads({ switchProject: true });
      }
    }
    return changed;
  }

  function activate(nextCtx = null) {
    if (disposed) return;
    // HIGH-1: idempotent when already visible — sync context only, never emit redundant 'activated'
    if (isVisible) {
      if (nextCtx) syncProjectContext(nextCtx);
      return;
    }
    isVisible = true;
    if (nextCtx) {
      syncProjectContext(nextCtx);
    }
    if (!initialized) {
      init();
    } else {
      notify('activated');
    }
  }

  /**
   * Hide/deactivate view WITHOUT cancelling any running SSE streams or clearing state!
   */
  function deactivate() {
    if (disposed) return;
    isVisible = false;
    editingThreadId = null;
    notify('deactivated');
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of activeStreams.values()) {
      try {
        entry.controller.abort();
      } catch {
        // ignore
      }
    }
    activeStreams.clear();
    pendingThreadRefreshes.clear();
    listeners.clear();
    activityListeners.clear();
  }

  // -------------------------------------------------------------------------
  // Thread Lifecycle Actions
  // -------------------------------------------------------------------------

  async function newConversation({ silentCreate = false } = {}) {
    if (disposed) return null;
    const localId = ensureLocalDraftConversation();
    notify('new-conversation');

    if (silentCreate) return localId;

    // Best-effort server-side creation (degrades gracefully if sidecar is offline or lacks POST /threads)
    try {
      const res = await api.createThread({
        projectId: projectContext.projectId,
        sceneId: projectContext.sceneId,
        title: DEFAULT_THREAD_TITLE,
      });
      const created = res?.thread || res;
      const serverId = created?.thread_id;
      if (disposed) return localId;

      if (serverId && serverId !== localId) {
        const draft = threads.get(localId);
        // Only migrate if user hasn't already submitted a task on the optimistic local thread
        if (draft && draft.isLocalOnly && draft.messages.length === 0 && !draft.activeTaskId) {
          threads.delete(localId);
          const next = ensureThreadState(serverId, {
            title: created.title || draft.title,
            is_pinned: Boolean(created.is_pinned),
            project_id: created.project_id ?? projectContext.projectId,
            scene_id: created.scene_id ?? projectContext.sceneId,
            updated_at: created.updated_at || draft.updated_at,
            isLocalOnly: false,
          });
          next.draftPrompt = draft.draftPrompt;
          next.loaded = true;
          if (activeThreadId === localId) {
            activeThreadId = serverId;
          }
          notify('conversation-persisted');
          return serverId;
        }
      } else if (serverId && threads.has(serverId)) {
        threads.get(serverId).isLocalOnly = false;
        notify('conversation-persisted');
      }
    } catch (err) {
      if (!isUnsupportedRouteError(err)) {
        // Silent fallback to local-only thread until first prompt submits
      }
    }
    return activeThreadId;
  }

  function selectThread(threadId) {
    if (disposed || !threadId || !threads.has(threadId)) return;
    if (editingThreadId && editingThreadId !== threadId) {
      editingThreadId = null;
    }
    activeThreadId = threadId;
    actionFeedback = null;
    activeCenterTab = 'chat';
    notify('select-thread');

    const next = threads.get(threadId);
    if (next && !next.loaded && !next.isLocalOnly) {
      refreshThreadData(threadId);
    }
  }

  function startRenameThread(threadId) {
    if (!threadId || !threads.has(threadId)) return;
    editingThreadId = threadId;
    notify('start-rename');
  }

  function cancelRenameThread() {
    if (!editingThreadId) return;
    editingThreadId = null;
    notify('cancel-rename');
  }

  async function renameThread(threadId, newTitle) {
    const t = threads.get(threadId);
    if (!t) return;
    const trimmed = String(newTitle ?? '').trim().slice(0, 120);
    editingThreadId = null;
    if (!trimmed || trimmed === t.title) {
      notify('rename-noop');
      return;
    }

    const prevTitle = t.title;
    t.title = trimmed;
    t.updated_at = new Date().toISOString();
    notify('rename-thread');

    if (t.isLocalOnly) return;
    try {
      const res = await api.updateThread(threadId, { title: trimmed });
      const updated = res?.thread || res;
      if (updated?.title) t.title = updated.title;
      notify('rename-thread-synced');
    } catch (err) {
      if (!isUnsupportedRouteError(err)) {
        t.title = prevTitle;
        toast?.(`Could not rename conversation: ${err.message}`);
        notify('rename-thread-reverted');
      }
    }
  }

  async function togglePinThread(threadId) {
    const t = threads.get(threadId);
    if (!t) return;
    const nextPinned = !Boolean(t.is_pinned);
    t.is_pinned = nextPinned;
    notify('toggle-pin');

    if (t.isLocalOnly) return;
    try {
      const res = await api.updateThread(threadId, { is_pinned: nextPinned });
      const updated = res?.thread || res;
      if (updated && updated.is_pinned !== undefined) {
        t.is_pinned = Boolean(updated.is_pinned);
      }
      notify('toggle-pin-synced');
    } catch (err) {
      if (!isUnsupportedRouteError(err)) {
        t.is_pinned = !nextPinned;
        toast?.(`Could not update pin state: ${err.message}`);
        notify('toggle-pin-reverted');
      }
    }
  }

  async function deleteThread(threadId) {
    const t = threads.get(threadId);
    if (!t) return false;

    // HIGH-4: for server-backed threads, await server DELETE FIRST so 403/500 never falsely deletes locally
    if (!t.isLocalOnly) {
      try {
        await api.deleteThread(threadId);
      } catch (err) {
        if (!isUnsupportedRouteError(err)) {
          toast?.(`Failed to delete conversation: ${err.message}`);
          return false;
        }
      }
      if (disposed || !threads.has(threadId)) return false;
    }

    // Abort any running SSE stream on this thread once deletion is confirmed
    detachThreadStreams(threadId);
    if (t.activeTaskId && !t.isLocalOnly) {
      api.cancelTask(t.activeTaskId).catch(() => {});
    }

    threads.delete(threadId);
    if (editingThreadId === threadId) editingThreadId = null;

    if (activeThreadId === threadId) {
      const remaining = sortThreadsPinnedFirst(threads.values());
      if (remaining.length > 0) {
        activeThreadId = remaining[0].thread_id;
        const next = remaining[0];
        if (!next.loaded && !next.isLocalOnly) {
          refreshThreadData(next.thread_id);
        }
      } else {
        ensureLocalDraftConversation();
      }
    }
    notify('delete-thread');
    return true;
  }

  async function refreshThreads({ switchProject = false } = {}) {
    const seq = ++threadsRefreshSeq;
    const targetProjectId = projectContext.projectId;
    try {
      const [threadsRes, tasksRes] = await Promise.all([
        api.listThreads(targetProjectId, { limit: 60 }),
        api.listTasks().catch(() => ({ tasks: [] })),
      ]);
      if (disposed || seq !== threadsRefreshSeq) return;

      const serverList = Array.isArray(threadsRes?.threads) ? threadsRes.threads : [];
      const serverThreadIds = new Set();

      for (const st of serverList) {
        if (!st?.thread_id) continue;
        serverThreadIds.add(st.thread_id);
        ensureThreadState(st.thread_id, {
          title: st.title,
          is_pinned: st.is_pinned,
          project_id: st.project_id,
          scene_id: st.scene_id,
          updated_at: st.updated_at,
          message_count: st.message_count,
          isLocalOnly: false,
          preserveExistingTitle: false,
        });
      }

      // HIGH-2 & HIGH-3: reconcile removed server threads (or old project threads) while keeping active streams alive
      for (const [tid, t] of Array.from(threads.entries())) {
        if (hasActiveStreamForThread(tid)) continue;
        if (!t.isLocalOnly && !serverThreadIds.has(tid)) {
          threads.delete(tid);
          if (editingThreadId === tid) editingThreadId = null;
        } else if (
          switchProject &&
          t.isLocalOnly &&
          t.messages.length === 0 &&
          !t.draftPrompt &&
          t.project_id !== targetProjectId
        ) {
          threads.delete(tid);
          if (editingThreadId === tid) editingThreadId = null;
        }
      }

      // HIGH-2: only hydrate tasks that are actively running/queued OR belong to an existing thread
      for (const tk of tasksRes?.tasks || []) {
        const isActiveTask = tk.status === 'running' || tk.status === 'queued';
        if (!isActiveTask && !threads.has(tk.thread_id)) continue;
        const t = ensureThreadState(tk.thread_id, { isLocalOnly: false });
        if (isActiveTask && !activeStreams.has(tk.task_id)) {
          t.activeTaskId = tk.task_id;
          t.taskStatus = tk.status;
          attachTaskEventStream(tk.thread_id, tk.task_id);
        } else if (!isActiveTask && t.taskStatus === 'idle' && tk.status) {
          t.taskStatus = tk.status;
          if (tk.preview_id && !t.selectedPreviewId) t.selectedPreviewId = tk.preview_id;
        }
      }

      if (!activeThreadId || !threads.has(activeThreadId)) {
        const sorted = sortThreadsPinnedFirst(threads.values());
        if (sorted.length > 0) {
          activeThreadId = sorted[0].thread_id;
          actionFeedback = null;
        } else {
          ensureLocalDraftConversation();
        }
      }

      notify(switchProject ? 'project-threads-loaded' : 'threads-refreshed');
      if (activeThreadId) {
        const active = threads.get(activeThreadId);
        if (active && !active.isLocalOnly) {
          await refreshThreadData(activeThreadId);
        }
      }
    } catch (err) {
      toast?.(`Refresh conversations failed: ${err.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // Layout & View Preferences
  // -------------------------------------------------------------------------

  function toggleSidebar(force = undefined) {
    sidebarCollapsed = typeof force === 'boolean' ? force : !sidebarCollapsed;
    notify('toggle-sidebar');
  }

  function togglePreviewPane(force = undefined) {
    previewOpen = typeof force === 'boolean' ? force : !previewOpen;
    notify('toggle-preview');
  }

  function setCenterTab(tab) {
    const next = tab === 'platform' ? 'platform' : 'chat';
    activeCenterTab = next;
    notify('center-tab');
    if (next === 'platform' && !platformState.loaded) {
      loadPlatformInspector();
    }
  }

  function setPreviewTab(tab) {
    if (tab === 'preview' || tab === 'faceplate' || tab === 'scorecard') {
      activePreviewTab = tab;
      notify('preview-tab');
    }
  }

  function selectPreview(previewId) {
    const t = getActiveThread();
    if (!t || !previewId) return;
    t.selectedPreviewId = String(previewId);
    actionFeedback = null;
    notify('select-preview');
  }

  function setDraftPrompt(text) {
    const t = getActiveThread();
    if (t) {
      t.draftPrompt = String(text ?? '');
    }
  }

  function setSelectedProfile(profile) {
    const next = String(profile || '').trim();
    if (!next) return;
    selectedProfile = next;
    userSelectedProfile = true;
    notify('profile-change');
  }

  function setApplyMode(mode) {
    applyMode = mode === 'replace' ? 'replace' : 'merge';
    notify('apply-mode');
  }

  // -------------------------------------------------------------------------
  // Prompt Submission & Task Cancellation (Non-Blocking + MEDIUM-2 Guards)
  // -------------------------------------------------------------------------

  async function submitPrompt(rawPrompt) {
    const prompt = String(rawPrompt ?? getActiveThread()?.draftPrompt ?? '').trim();
    if (!prompt || disposed) return null;

    let thread = getActiveThread();
    if (!thread) {
      const id = ensureLocalDraftConversation();
      thread = threads.get(id);
    }

    const threadId = thread.thread_id;

    // MEDIUM-2 guard: detach/abort any older active SSE stream on this same thread
    detachThreadStreams(threadId);
    thread.activeTaskId = null;
    const submitSeq = (thread.submitSeq || 0) + 1;
    thread.submitSeq = submitSeq;

    if (isDefaultThreadTitle(thread.title)) {
      thread.title = deriveAutoTitle(prompt);
    }
    thread.draftPrompt = '';
    actionFeedback = null;
    activeCenterTab = 'chat';

    // Optimistic user message & queued state — non-blocking, user may switch threads immediately
    thread.messages.push({
      role: 'user',
      content: prompt,
      timestamp: new Date().toISOString(),
    });
    thread.message_count = thread.messages.length;
    thread.events = [];
    thread.eventIds = new Set();
    thread.hillClimbSteps = [];
    thread.routeInfo = null;
    thread.taskStatus = 'queued';
    thread.updated_at = new Date().toISOString();
    notify('prompt-submitted');

    try {
      const res = await api.submitTask({
        prompt,
        thread_id: threadId,
        project_id: projectContext.projectId,
        scene_id: projectContext.sceneId,
        zone_id: projectContext.activeZoneId,
        channel: 'web_studio',
        model_profile: selectedProfile || 'balanced',
        metadata: {
          projectName: projectContext.projectName,
          sceneName: projectContext.sceneName,
          ...(projectContext.activeZoneId ? { activeZoneId: projectContext.activeZoneId } : {}),
        },
      });

      // MEDIUM-2 guard: ignore stale submit response if a newer submit superseded this one
      if (disposed || thread.submitSeq !== submitSeq) return null;

      thread.isLocalOnly = false;
      thread.activeTaskId = res.task_id || null;
      thread.taskStatus = res.status || 'queued';
      // HIGH-5: sync server-canonical auto-title when returned by POST /api/v1/tasks
      if (typeof res.thread_title === 'string' && res.thread_title.trim()) {
        thread.title = res.thread_title.trim();
      }
      notify('task-accepted');

      if (res.task_id) {
        attachTaskEventStream(threadId, res.task_id);
      }
      return res;
    } catch (err) {
      if (disposed || thread.submitSeq !== submitSeq) return null;
      thread.taskStatus = 'failed';
      thread.events.push({
        event_id: `submit_err_${Date.now()}`,
        thread_id: threadId,
        task_id: 'submit',
        kind: 'error',
        agent: 'transport',
        message: err?.message || 'Failed to submit task to Design Builder AI.',
        data: {},
        timestamp: new Date().toISOString(),
      });
      toast?.(`Design Builder AI submit failed: ${err.message}`);
      notify('submit-failed');
      return null;
    }
  }

  async function cancelActiveTask(threadId = activeThreadId) {
    const thread = threadId ? threads.get(threadId) : getActiveThread();
    const taskId = thread?.activeTaskId;
    if (!thread || !taskId) return;

    try {
      await api.cancelTask(taskId);
      const streamEntry = activeStreams.get(taskId);
      if (streamEntry) {
        streamEntry.controller.abort();
        activeStreams.delete(taskId);
      }
      thread.taskStatus = 'cancelled';
      thread.activeTaskId = null;
      toast?.(`Cancelled task ${taskId}.`);
      notify('task-cancelled');
    } catch (err) {
      toast?.(`Cancel failed: ${err.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // Preview Actions: Apply / Library / Template / Download
  // -------------------------------------------------------------------------

  async function applyPreview() {
    const preview = getActivePreview();
    if (!preview || actionBusy) return;
    actionBusy = true;
    actionFeedback = null;
    notify('action-busy');

    try {
      const res = await api.applyPreview(preview.preview_id, {
        mode: applyMode,
        project_id: projectContext.projectId,
        scene_id: projectContext.sceneId,
        comment: `Applied from Design Builder AI preview ${preview.preview_id} (${applyMode})`,
      });
      if (disposed) return;
      if (res?.ok === false) {
        throw new Error(res.error || 'Apply to scene returned failure.');
      }
      preview.status = res.status || 'applied';
      actionFeedback = {
        kind: 'ok',
        text: `Applied "${preview.title}" to scene (${applyMode}). Reloading Design Studio 2D+3D…`,
      };
      toast?.(`Design Builder AI applied "${preview.title}" to live scene.`);
      notify('preview-applied');
      await onApplied?.({ ...res, activeZoneId: projectContext.activeZoneId });
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Apply failed: ${err.message}` };
      toast?.(`Apply to Scene failed: ${err.message}`);
    } finally {
      actionBusy = false;
      if (!disposed) notify('action-done');
    }
  }

  async function saveToLibrary() {
    const preview = getActivePreview();
    if (!preview || actionBusy) return;
    actionBusy = true;
    actionFeedback = null;
    notify('action-busy');

    try {
      const res = await api.saveToLibrary(preview.preview_id, {
        component_name: preview.title || 'AI SCADA Component',
        category: 'ai-generated',
      });
      if (disposed) return;
      if (res?.ok === false) {
        throw new Error(res.error || 'Failed to save to Design Library.');
      }
      preview.status = res.status || 'saved_library';
      actionFeedback = {
        kind: 'ok',
        text: `Saved "${res.component_name || preview.title}" to Design Component Library.`,
      };
      toast?.(`Saved "${res.component_name || preview.title}" to Design Library.`);
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Save Library failed: ${err.message}` };
      toast?.(`Save to Design Library failed: ${err.message}`);
    } finally {
      actionBusy = false;
      if (!disposed) notify('action-done');
    }
  }

  async function saveToTemplate() {
    const preview = getActivePreview();
    if (!preview || actionBusy) return;
    actionBusy = true;
    actionFeedback = null;
    notify('action-busy');

    try {
      const res = await api.saveToTemplate(preview.preview_id, {
        template_name: preview.title || 'AI SCADA Template',
        category: 'ai-generated',
      });
      if (disposed) return;
      if (res?.ok === false) {
        throw new Error(res.error || 'Failed to save to Template Library.');
      }
      preview.status = res.status || 'saved_template';
      actionFeedback = {
        kind: 'ok',
        text: `Saved "${res.template_name || preview.title}" to Plant Template Library.`,
      };
      toast?.(`Saved "${res.template_name || preview.title}" to Template Library.`);
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Save Template failed: ${err.message}` };
      toast?.(`Save to Template Library failed: ${err.message}`);
    } finally {
      actionBusy = false;
      if (!disposed) notify('action-done');
    }
  }

  async function downloadPreview(fmt = 'zip') {
    const preview = getActivePreview();
    if (!preview) return null;
    const normFmt = String(fmt || 'zip').toLowerCase();
    try {
      const result = await api.downloadPreview(preview.preview_id, normFmt);
      onDownload?.(result);
      actionFeedback = { kind: 'ok', text: `Downloaded ${result.filename}` };
      notify('preview-downloaded');
      return result;
    } catch (err) {
      actionFeedback = { kind: 'err', text: `Download (${normFmt}) failed: ${err.message}` };
      toast?.(`Download failed: ${err.message}`);
      notify('preview-download-error');
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Platform Control Plane (Models, RAM-Only Secrets, Health, Skills, Rules)
  // -------------------------------------------------------------------------

  async function loadPlatformInspector({ force = false } = {}) {
    if (platformState.loading && !force) return;
    platformState.loading = true;
    notify('platform-loading');

    try {
      const [models, skills, rules, routes, tools, protocols, channels] = await Promise.all([
        api.getModels(),
        api.getSkills(),
        api.getRules(),
        api.getRoutes(),
        api.getTools(),
        api.getProtocols(),
        api.getChannels(),
      ]);
      if (disposed) return;
      platformState.models = models;
      platformState.skills = Array.isArray(skills?.skills) ? skills.skills : [];
      platformState.rules = Array.isArray(rules?.rules) ? rules.rules : [];
      platformState.routes = Array.isArray(routes?.routes) ? routes.routes : [];
      platformState.tools = Array.isArray(tools?.tools) ? tools.tools : [];
      platformState.protocols = Array.isArray(protocols?.protocols) ? protocols.protocols : [];
      platformState.channels = Array.isArray(channels?.channels) ? channels.channels : [];
      platformState.loaded = true;
      syncProfilesFromModels(models, { preferDefault: !userSelectedProfile });
    } catch (err) {
      platformState.statusNote = {
        kind: 'err',
        text: `Failed to load platform control plane: ${err.message}`,
      };
    } finally {
      platformState.loading = false;
      if (!disposed) notify('platform-loaded');
    }
  }

  async function probeModelsHealth() {
    platformState.probingHealth = true;
    notify('platform-probing');
    try {
      platformState.modelsHealth = await api.probeModelsHealth();
      const ready = (platformState.modelsHealth?.ready_providers || []).join(', ') || 'none';
      platformState.statusNote = {
        kind: 'ok',
        text: `Health probe complete (${platformState.modelsHealth?.status || 'ok'}). Ready: ${ready}.`,
      };
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Health probe failed: ${err.message}` };
    } finally {
      platformState.probingHealth = false;
      if (!disposed) notify('platform-probed');
    }
  }

  async function updateDefaultProfile(profile) {
    const prof = String(profile || '').trim();
    if (!prof) return;
    try {
      const res = await api.updateModelConfig({ default_profile: prof });
      platformState.models = res;
      userSelectedProfile = false;
      syncProfilesFromModels(res, { preferDefault: true });
      platformState.statusNote = { kind: 'ok', text: `Default model profile updated to "${prof}".` };
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Update profile failed: ${err.message}` };
    }
    notify('platform-profile');
  }

  async function updateOllamaConfig({ apiBase = '', defaultModel = '' } = {}) {
    const patch = {};
    if (String(apiBase || '').trim()) patch.api_base = String(apiBase).trim();
    if (String(defaultModel || '').trim()) patch.default_model = String(defaultModel).trim();
    try {
      const res = await api.updateModelConfig({ provider_id: 'ollama_local', patch });
      platformState.models = res;
      platformState.statusNote = {
        kind: 'ok',
        text: `Updated Ollama LAN config (${patch.api_base || ''} · ${patch.default_model || ''}).`,
      };
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Ollama config update failed: ${err.message}` };
    }
    notify('platform-ollama');
  }

  async function setProviderSecret(providerId, apiKey) {
    const pid = String(providerId || '').trim();
    const keyVal = String(apiKey || '').trim();
    if (!pid) return false;
    if (!keyVal) {
      platformState.statusNote = {
        kind: 'err',
        text: `Enter an API key for ${pid} first, or click Clear.`,
      };
      notify('platform-secret-empty');
      return false;
    }
    try {
      await api.setModelSecret({ provider_id: pid, api_key: keyVal });
      platformState.models = await api.getModels();
      platformState.statusNote = {
        kind: 'ok',
        text: `Stored ${pid} API key in server process RAM only.`,
      };
      notify('platform-secret-set');
      return true;
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Set secret failed (${pid}): ${err.message}` };
      notify('platform-secret-error');
      return false;
    }
  }

  async function clearProviderSecret(providerId) {
    const pid = String(providerId || '').trim();
    if (!pid) return;
    try {
      await api.setModelSecret({ provider_id: pid, api_key: '' });
      platformState.models = await api.getModels();
      platformState.statusNote = { kind: 'ok', text: `Cleared runtime RAM secret for ${pid}.` };
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Clear secret failed (${pid}): ${err.message}` };
    }
    notify('platform-secret-cleared');
  }

  async function reloadSkills() {
    try {
      const res = await api.reloadSkills();
      platformState.skills = Array.isArray(res?.skills) ? res.skills : [];
      platformState.statusNote = {
        kind: 'ok',
        text: `Hot-reloaded ${platformState.skills.length} skill(s).`,
      };
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Skills reload failed: ${err.message}` };
    }
    notify('platform-skills');
  }

  async function reloadRules() {
    try {
      const res = await api.reloadRules();
      platformState.rules = Array.isArray(res?.rules) ? res.rules : [];
      platformState.statusNote = {
        kind: 'ok',
        text: `Hot-reloaded ${platformState.rules.length} rule(s).`,
      };
    } catch (err) {
      platformState.statusNote = { kind: 'err', text: `Rules reload failed: ${err.message}` };
    }
    notify('platform-rules');
  }

  function clearPlatformNote() {
    platformState.statusNote = null;
    notify('platform-note-cleared');
  }

  /**
   * Resolve and cache a Design Library component's metadata & asset URLs via the injected adapter.
   * Keeps presentation components strictly free of direct HTTP/fetch logic.
   *
   * @param {string} idOrSlug
   * @returns {Promise<Record<string, any> | null>}
   */
  function getLibraryComponent(idOrSlug) {
    if (typeof api?.getLibraryComponent !== 'function') {
      return Promise.resolve(null);
    }
    return api.getLibraryComponent(idOrSlug);
  }

  return {
    init,
    activate,
    deactivate,
    dispose,
    syncProjectContext,
    getState,
    getActivity,
    subscribe,
    subscribeActivity,
    // Thread lifecycle
    newConversation,
    selectThread,
    startRenameThread,
    cancelRenameThread,
    renameThread,
    togglePinThread,
    deleteThread,
    refreshThreads,
    refreshThreadData,
    // Layout & preferences
    toggleSidebar,
    togglePreviewPane,
    setCenterTab,
    setPreviewTab,
    selectPreview,
    setDraftPrompt,
    setSelectedProfile,
    setApplyMode,
    // Task execution
    submitPrompt,
    cancelActiveTask,
    // Preview actions
    applyPreview,
    saveToLibrary,
    saveToTemplate,
    downloadPreview,
    getLibraryComponent,
    // Platform control plane
    loadPlatformInspector,
    probeModelsHealth,
    updateDefaultProfile,
    updateOllamaConfig,
    setProviderSecret,
    clearProviderSecret,
    reloadSkills,
    reloadRules,
    clearPlatformNote,
  };
}
