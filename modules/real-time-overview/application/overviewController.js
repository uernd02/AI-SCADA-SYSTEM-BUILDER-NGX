// Frontend Application Layer controller for Real-Time Overview live SCADA cards.
// Orchestrates always-live Telemetry SSE streaming + auto-live safety-net refresh,
// Alarms SSE/CustomEvent sync, Ack draft preservation, sparkline merging, filters,
// and pagination via domain/cardDomain.js and infrastructure/overviewApi.js.
// STRICTLY APPLICATION LAYER: zero HTML template strings, zero DOM queries,
// zero cross-module imports.

import { createOverviewApi } from '../infrastructure/overviewApi.js';
import {
  buildPaginationModel,
  buildSparklineGeometry,
  classifyTagKind,
  computeLevelScale,
  mergeSparklineSeries,
  resolveCardAlarmPresentation,
  validateAckComment,
} from '../domain/cardDomain.js';

const AUTO_LIVE_FAST_MS = 1000;
const AUTO_LIVE_HEARTBEAT_MS = 2000;
const TELEMETRY_SYNC_DEBOUNCE_MS = 180;
const SEARCH_DEBOUNCE_MS = 180;
const ALARM_SYNC_DEBOUNCE_MS = 80;
const MAX_SPARKLINE_POINTS = 24;
const MAX_SPARKLINE_CACHE_TAGS = 2000;

/**
 * Create a clean default Ack draft object.
 *
 * @returns {{ comment: string, submitting: boolean, error: string }}
 */
function emptyAckDraft() {
  return {
    comment: '',
    submitting: false,
    error: '',
  };
}

/**
 * Create the Real-Time Overview application controller.
 *
 * @param {{
 *   projectId?: string,
 *   projectName?: string,
 *   apiBase?: string,
 *   alarmsApiBase?: string,
 *   actor?: string,
 *   canOperate?: boolean,
 *   defaultLimit?: number,
 *   onStateChange?: (viewModel: any) => void,
 * }} [options]
 */
export function createOverviewController({
  projectId = '',
  projectName = '',
  apiBase = '/api/modules/real-time-overview',
  alarmsApiBase = '/api/modules/alarms',
  actor = 'operator',
  canOperate = true,
  defaultLimit = 24,
  onStateChange = null,
} = {}) {
  const api = createOverviewApi({ apiBase, alarmsApiBase });
  const initialProjectId = String(projectId || '').trim();
  const initialLimit =
    Number.isInteger(Number(defaultLimit)) && Number(defaultLimit) >= 1
      ? Math.min(Number(defaultLimit), 1000)
      : 24;

  const state = {
    mounted: false,
    projectId: initialProjectId,
    projectName: String(projectName || '').trim(),
    actor: String(actor || 'operator').trim() || 'operator',
    canOperate: Boolean(canOperate),
    filters: {
      q: '',
      deviceId: '',
      quality: '',
      alarmFilter: '',
      pinnedOnly: false,
      page: 1,
      limit: initialLimit,
    },
    snapshot: null,
    error: '',
    loading: Boolean(initialProjectId),
    telemetryStreamConnected: false,
    streamConnected: false,
    alarmsAvailable: true,
    /** @type {Map<string, number[]>} */
    sparklines: new Map(),
    /** @type {Map<string, { comment: string, submitting: boolean, error: string }>} */
    ackDrafts: new Map(),
    /** @type {any[]} */
    cardModels: [],
  };

  /** @type {ReturnType<typeof setInterval> | null} */
  let autoLiveTimer = null;
  let activeAutoLiveIntervalMs = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let searchDebounceTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let telemetrySyncDebounceTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let alarmSyncDebounceTimer = null;
  /** @type {AbortController | null} */
  let abortController = null;
  /** @type {(() => void) | null} */
  let disposeTelemetrySync = null;
  /** @type {(() => void) | null} */
  let disposeAlarmSync = null;

  let inFlight = false;
  let pendingRefresh = false;

  /**
   * Build the immutable-style view model consumed by the presentation renderer.
   */
  function getViewModel() {
    const tagsPage = state.snapshot?.tags || {
      items: [],
      total: 0,
      totalUnfiltered: 0,
      page: state.filters.page,
      limit: state.filters.limit,
      totalPages: 1,
      startIndex: 0,
      endIndex: 0,
    };

    const page = Number(tagsPage.page || state.filters.page || 1);
    const totalPages = Math.max(1, Number(tagsPage.totalPages || 1));

    return {
      mounted: state.mounted,
      projectId: state.projectId,
      projectName:
        state.projectName ||
        state.snapshot?.projectName ||
        state.projectId ||
        'Active Project',
      canOperate: state.canOperate,
      loading: state.loading,
      error: state.error,
      telemetryStreamConnected: state.telemetryStreamConnected,
      streamConnected: state.streamConnected,
      liveStatus: state.error ? 'reconnecting' : 'live',
      alarmsAvailable: state.alarmsAvailable,
      alarmSummary: state.snapshot?.alarmSummary || null,
      filters: { ...state.filters },
      snapshot: state.snapshot,
      kpis: state.snapshot?.kpis || null,
      devices: Array.isArray(state.snapshot?.devices) ? state.snapshot.devices : [],
      availableFilters: state.snapshot?.availableFilters || {
        devices: [],
        protocols: [],
      },
      tagsMeta: {
        total: Number(tagsPage.total || 0),
        totalUnfiltered: Number(tagsPage.totalUnfiltered || 0),
        page,
        limit: Number(tagsPage.limit || state.filters.limit),
        totalPages,
        startIndex: Number(tagsPage.startIndex || 0),
        endIndex: Number(tagsPage.endIndex || 0),
      },
      pagination: buildPaginationModel(page, totalPages, 5),
      cardModels: state.cardModels,
    };
  }

  function emitStateChange() {
    if (!state.mounted || typeof onStateChange !== 'function') return;
    onStateChange(getViewModel());
  }

  /**
   * Synchronize `ackDraft` snapshots onto existing `cardModels` without refetching.
   */
  function syncDraftsToCardModels() {
    for (let i = 0; i < state.cardModels.length; i++) {
      const card = state.cardModels[i];
      const draft = state.ackDrafts.get(card.tag);
      card.ackDraft = draft ? { ...draft } : emptyAckDraft();
    }
  }

  /**
   * Prune sparkline cache if it exceeds the memory safety cap while keeping current page tags.
   *
   * @param {Set<string>} activePageTags
   */
  function pruneSparklineCache(activePageTags) {
    if (state.sparklines.size <= MAX_SPARKLINE_CACHE_TAGS) return;
    for (const key of state.sparklines.keys()) {
      if (state.sparklines.size <= MAX_SPARKLINE_CACHE_TAGS) break;
      if (!activePageTags.has(key)) {
        state.sparklines.delete(key);
      }
    }
  }

  /**
   * Enrich raw snapshot tag rows into card models, merging sparklines and preserving active Ack drafts.
   *
   * @param {any} data
   */
  function applySnapshotData(data) {
    state.snapshot = data;
    if (data?.projectName) {
      state.projectName = String(data.projectName);
    }

    const alarmsAvail = data?.alarmsAvailable !== false;
    state.alarmsAvailable = alarmsAvail;
    if (data?.alarmsAvailable === true) {
      if (!disposeAlarmSync && state.projectId && state.mounted) {
        startAlarmSync();
      }
    } else if (data?.alarmsAvailable === false) {
      stopAlarmSync();
      state.streamConnected = false;
    }

    // Do not clobber a newly requested page when a follow-up refresh is already queued
    if (!pendingRefresh && data?.tags?.page) {
      state.filters.page = Math.max(1, Number(data.tags.page) || 1);
    }

    const rawItems = Array.isArray(data?.tags?.items) ? data.tags.items : [];
    const activePageTags = new Set();

    // If project-wide unack count is explicitly 0, clear any residual drafts
    if (data?.alarmSummary && Number(data.alarmSummary.unackCount || 0) === 0) {
      state.ackDrafts.clear();
    }

    const nextModels = new Array(rawItems.length);
    for (let i = 0; i < rawItems.length; i++) {
      const tag = rawItems[i];
      const tagName = String(tag?.tag || '');
      if (tagName) activePageTags.add(tagName);

      const alarmPres = resolveCardAlarmPresentation(tag);

      // Clean up Ack drafts ONLY for tags whose alarmDisplayState is not TRIGGERED_UNACK
      if (tagName && alarmPres.mode !== 'TRIGGERED_UNACK' && state.ackDrafts.has(tagName)) {
        state.ackDrafts.delete(tagName);
      }

      const prevSeries = tagName ? state.sparklines.get(tagName) : [];
      const sparkline = mergeSparklineSeries(
        prevSeries,
        tag?.sparkline,
        tag?.value,
        tag?.quality,
        MAX_SPARKLINE_POINTS
      );
      if (tagName) {
        state.sparklines.set(tagName, sparkline);
      }

      const sparklineGeom = buildSparklineGeometry(sparkline);
      const tagKind = classifyTagKind(tag);
      const levelScale = computeLevelScale(tag);
      const existingDraft = tagName ? state.ackDrafts.get(tagName) : null;

      nextModels[i] = {
        ...tag,
        sparkline,
        sparklineGeom,
        alarmPres,
        tagKind,
        levelScale,
        ackDraft: existingDraft ? { ...existingDraft } : emptyAckDraft(),
      };
    }

    pruneSparklineCache(activePageTags);
    state.cardModels = nextModels;
  }

  function stopTelemetrySync() {
    if (telemetrySyncDebounceTimer) {
      clearTimeout(telemetrySyncDebounceTimer);
      telemetrySyncDebounceTimer = null;
    }
    if (typeof disposeTelemetrySync === 'function') {
      try {
        disposeTelemetrySync();
      } catch {
        // Non-fatal teardown
      }
      disposeTelemetrySync = null;
    }
    state.telemetryStreamConnected = false;
  }

  function startTelemetrySync() {
    stopTelemetrySync();
    if (!state.mounted || !state.projectId) return;

    disposeTelemetrySync = api.subscribeTelemetryStream(state.projectId, {
      onTelemetryChange: () => {
        if (!state.mounted) return;
        if (telemetrySyncDebounceTimer) {
          clearTimeout(telemetrySyncDebounceTimer);
        }
        telemetrySyncDebounceTimer = setTimeout(() => {
          telemetrySyncDebounceTimer = null;
          if (state.mounted) {
            refreshNow();
          }
        }, TELEMETRY_SYNC_DEBOUNCE_MS);
      },
      onStreamStateChange: (connected) => {
        if (!state.mounted) return;
        const nextConnected = Boolean(connected);
        const changed = state.telemetryStreamConnected !== nextConnected;
        state.telemetryStreamConnected = nextConnected;
        startAutoLiveTimer();
        if (changed) {
          emitStateChange();
        }
      },
    });
  }

  function stopAlarmSync() {
    if (alarmSyncDebounceTimer) {
      clearTimeout(alarmSyncDebounceTimer);
      alarmSyncDebounceTimer = null;
    }
    if (typeof disposeAlarmSync === 'function') {
      try {
        disposeAlarmSync();
      } catch {
        // Non-fatal teardown
      }
      disposeAlarmSync = null;
    }
  }

  function startAlarmSync() {
    stopAlarmSync();
    if (!state.mounted || !state.projectId) return;

    disposeAlarmSync = api.subscribeAlarmSync(state.projectId, {
      onMutated: () => {
        if (!state.mounted) return;
        if (alarmSyncDebounceTimer) {
          clearTimeout(alarmSyncDebounceTimer);
        }
        alarmSyncDebounceTimer = setTimeout(() => {
          alarmSyncDebounceTimer = null;
          if (state.mounted) {
            refreshNow();
          }
        }, ALARM_SYNC_DEBOUNCE_MS);
      },
      onStreamStateChange: (connected) => {
        if (!state.mounted) return;
        const nextConnected = Boolean(connected);
        if (state.streamConnected !== nextConnected) {
          state.streamConnected = nextConnected;
          emitStateChange();
        }
      },
    });
  }

  function getAutoLiveIntervalMs() {
    return state.telemetryStreamConnected
      ? AUTO_LIVE_HEARTBEAT_MS
      : AUTO_LIVE_FAST_MS;
  }

  function stopAutoLiveTimer() {
    if (autoLiveTimer) {
      clearInterval(autoLiveTimer);
      autoLiveTimer = null;
    }
    activeAutoLiveIntervalMs = 0;
  }

  function startAutoLiveTimer() {
    if (!state.mounted || !state.projectId) {
      stopAutoLiveTimer();
      return;
    }
    const targetIntervalMs = getAutoLiveIntervalMs();
    if (autoLiveTimer && activeAutoLiveIntervalMs === targetIntervalMs) {
      return;
    }
    stopAutoLiveTimer();
    activeAutoLiveIntervalMs = targetIntervalMs;
    autoLiveTimer = setInterval(() => {
      if (state.mounted) {
        loadSnapshot();
      }
    }, targetIntervalMs);
  }

  /**
   * Execute a snapshot fetch. If a request is already in flight, queues one immediate follow-up
   * refresh so operator actions and live push events are never dropped.
   *
   * @param {boolean} [queueIfInFlight=false]
   * @returns {Promise<void>}
   */
  async function loadSnapshot(queueIfInFlight = false) {
    if (!state.mounted) return;

    if (inFlight) {
      if (queueIfInFlight) {
        pendingRefresh = true;
      }
      return;
    }

    if (!state.projectId) {
      state.loading = false;
      state.error =
        'No active project selected. Open or select a project to view live telemetry.';
      emitStateChange();
      return;
    }

    inFlight = true;
    const wasLoading = state.loading;
    state.loading = state.snapshot === null;
    if (!wasLoading && state.loading) {
      emitStateChange();
    }
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortController = ac;

    try {
      const res = await api.fetchSnapshot(
        state.projectId,
        { ...state.filters },
        ac?.signal
      );
      if (!state.mounted || res.aborted) return;

      if (!res.ok) {
        state.loading = false;
        state.error = res.error || `Failed to load live snapshot (HTTP ${res.status}).`;
        emitStateChange();
        return;
      }

      state.loading = false;
      state.error = '';
      applySnapshotData(res.data);
      emitStateChange();
    } finally {
      inFlight = false;
      state.loading = false;
      if (abortController === ac) {
        abortController = null;
      }
      if (pendingRefresh && state.mounted) {
        pendingRefresh = false;
        loadSnapshot(false);
      }
    }
  }

  /**
   * Trigger an immediate refresh; if a poll is currently in flight, guarantees one immediate follow-up.
   */
  function refreshNow() {
    return loadSnapshot(true);
  }

  /**
   * Start live telemetry SSE streaming, trigger the initial snapshot load, and run the
   * always-on auto-live safety-net timer.
   * Live alarm SSE sync starts only after a snapshot confirms `alarmsAvailable === true`.
   */
  function start() {
    if (state.mounted) return refreshNow();
    state.mounted = true;
    startTelemetrySync();
    const initialLoad = loadSnapshot(true);
    startAutoLiveTimer();
    return initialLoad;
  }

  /**
   * Stop all timers, abort in-flight fetches, and unsubscribe from telemetry and alarm SSE sync.
   */
  function dispose() {
    state.mounted = false;
    pendingRefresh = false;

    stopAutoLiveTimer();
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (abortController) {
      try {
        abortController.abort();
      } catch {
        // Ignore abort errors
      }
      abortController = null;
    }
    stopTelemetrySync();
    stopAlarmSync();
    state.streamConnected = false;
  }

  /**
   * Update the debounced search query (180ms) and reset to page 1.
   *
   * @param {string} q
   */
  function setSearchQuery(q) {
    if (!state.mounted) return;
    state.filters.q = typeof q === 'string' ? q.trim() : '';
    state.filters.page = 1;
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
    }
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      if (state.mounted) {
        refreshNow();
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  /**
   * Patch one or more filter fields, reset to page 1, and refresh immediately.
   *
   * @param {{
   *   q?: string,
   *   deviceId?: string,
   *   quality?: string,
   *   alarmFilter?: string,
   *   pinnedOnly?: boolean,
   *   limit?: number,
   * }} patch
   */
  function setFilter(patch = {}) {
    if (!state.mounted) return;
    if (!patch || typeof patch !== 'object') return;
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if ('q' in patch) {
      state.filters.q = typeof patch.q === 'string' ? patch.q.trim() : '';
    }
    if ('deviceId' in patch) {
      state.filters.deviceId = String(patch.deviceId || '');
    }
    if ('quality' in patch) {
      state.filters.quality = String(patch.quality || '');
    }
    if ('alarmFilter' in patch) {
      state.filters.alarmFilter = String(patch.alarmFilter || '');
    }
    if ('pinnedOnly' in patch) {
      state.filters.pinnedOnly = Boolean(patch.pinnedOnly);
    }
    if ('limit' in patch) {
      const lim = Number(patch.limit);
      if (Number.isInteger(lim) && lim >= 1) {
        state.filters.limit = Math.min(lim, 1000);
      }
    }
    state.filters.page = 1;
    emitStateChange();
    refreshNow();
  }

  /**
   * Toggle the Favorites/Pinned-only filter and refresh immediately.
   */
  function togglePinnedOnly() {
    if (!state.mounted) return;
    state.filters.pinnedOnly = !state.filters.pinnedOnly;
    state.filters.page = 1;
    emitStateChange();
    refreshNow();
  }

  /**
   * Navigate to a specific page (clamped to valid range) and refresh immediately.
   *
   * @param {number} page
   */
  function goToPage(page) {
    if (!state.mounted) return;
    const totalPages = Math.max(1, Number(state.snapshot?.tags?.totalPages || 1));
    const parsed = Math.floor(Number(page) || 1);
    const target = Math.min(totalPages, Math.max(1, parsed));
    state.filters.page = target;
    refreshNow();
  }

  /**
   * Toggle a tag's Favorite/Pinned watch status via API and refresh immediately on success.
   *
   * @param {string} tagName
   * @param {boolean} nextPinned
   * @returns {Promise<{ ok: boolean, error: string, data: any }>}
   */
  async function toggleFavorite(tagName, nextPinned) {
    if (!state.mounted) {
      return { ok: false, error: 'Overview controller is unmounted.', data: null };
    }
    const cleanTag = String(tagName || '').trim();
    if (!cleanTag || !state.projectId) {
      return { ok: false, error: 'Tag name and projectId are required.', data: null };
    }
    const res = await api.setPin({
      projectId: state.projectId,
      tagName: cleanTag,
      pinned: Boolean(nextPinned),
      actor: state.actor,
    });
    if (res.ok && state.mounted) {
      refreshNow();
    }
    return {
      ok: res.ok,
      error: res.error,
      data: res.data,
    };
  }

  /**
   * Update the inline Ack audit comment draft for a tag without triggering a full re-render.
   * Clears any previous field-level validation error on the draft.
   *
   * @param {string} tagName
   * @param {string} text
   */
  function setAckDraftComment(tagName, text) {
    if (!state.mounted) return;
    const cleanTag = String(tagName || '').trim();
    if (!cleanTag) return;
    const prev = state.ackDrafts.get(cleanTag) || emptyAckDraft();
    const nextDraft = {
      comment: String(text ?? ''),
      submitting: prev.submitting,
      error: '',
    };
    state.ackDrafts.set(cleanTag, nextDraft);

    for (let i = 0; i < state.cardModels.length; i++) {
      if (state.cardModels[i].tag === cleanTag) {
        state.cardModels[i].ackDraft = { ...nextDraft };
        break;
      }
    }
  }

  /**
   * Validate and submit an inline ISA-18.2 alarm acknowledgment for an active unacked card.
   * Synchronizes with Alarm Popup and Alarms UI via `ngx-alarms-mutated` and refreshes immediately.
   *
   * @param {string} tagName
   * @returns {Promise<{ ok: boolean, error: string, data?: any }>}
   */
  async function submitAck(tagName) {
    if (!state.mounted) {
      return { ok: false, error: 'Overview controller is unmounted.' };
    }
    const cleanTag = String(tagName || '').trim();
    const prevDraft = state.ackDrafts.get(cleanTag) || emptyAckDraft();
    if (prevDraft.submitting) {
      return { ok: false, error: 'Acknowledgment is already in progress.' };
    }

    const card = state.cardModels.find((c) => c.tag === cleanTag);
    if (!card || !card.alarm) {
      const errMsg = 'Active unacknowledged alarm event was not found for this tag.';
      state.ackDrafts.set(cleanTag, {
        comment: prevDraft.comment,
        submitting: false,
        error: errMsg,
      });
      syncDraftsToCardModels();
      emitStateChange();
      return { ok: false, error: errMsg };
    }

    const validation = validateAckComment(prevDraft.comment);
    if (!validation.ok) {
      state.ackDrafts.set(cleanTag, {
        comment: prevDraft.comment,
        submitting: false,
        error: validation.error,
      });
      syncDraftsToCardModels();
      emitStateChange();
      return { ok: false, error: validation.error };
    }

    state.ackDrafts.set(cleanTag, {
      comment: validation.comment,
      submitting: true,
      error: '',
    });
    syncDraftsToCardModels();
    emitStateChange();

    const unackIds = Array.isArray(card.alarm.unackEventIds)
      ? card.alarm.unackEventIds.filter(Boolean)
      : [];
    const primaryEventId = card.alarm.eventId || unackIds[0] || '';

    const res = await api.acknowledgeAlarm({
      projectId: state.projectId,
      eventId: primaryEventId,
      eventIds: unackIds.length > 0 ? unackIds : (primaryEventId ? [primaryEventId] : []),
      comment: validation.comment,
      actor: state.actor,
    });

    if (!state.mounted) {
      return { ok: res.ok, error: res.error, data: res.data };
    }

    if (res.ok) {
      const ackedCount = res.data?.acknowledgedCount;
      const skippedCount = Number(res.data?.skippedCount || 0);
      if (typeof ackedCount === 'number' && ackedCount === 0 && skippedCount > 0) {
        const skipped = Array.isArray(res.data?.skipped) ? res.data.skipped : [];
        const benignReasons = new Set(['STATE_ACTIVE_ACK', 'STATE_CLEARED']);
        const extractReason = (item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            return String(item.reason || item.code || item.error || '').trim();
          }
          return '';
        };
        const reasons = skipped.map(extractReason).filter(Boolean);
        const allBenign =
          skipped.length > 0 &&
          skipped.every((item) => benignReasons.has(extractReason(item).toUpperCase()));

        if (!allBenign) {
          const uniqueReasons = [...new Set(reasons)];
          const errMsg =
            uniqueReasons.length > 0
              ? `Alarm could not be acknowledged: ${uniqueReasons.join(', ')}`
              : 'Alarm could not be acknowledged (all events were skipped).';
          state.ackDrafts.set(cleanTag, {
            comment: validation.comment,
            submitting: false,
            error: errMsg,
          });
          syncDraftsToCardModels();
          emitStateChange();
          return { ok: false, error: errMsg, data: res.data };
        }
      }

      state.ackDrafts.delete(cleanTag);
      syncDraftsToCardModels();
      api.notifyAlarmsMutated(state.projectId);
      refreshNow();
      return { ok: true, error: '', data: res.data };
    }

    const errMsg = res.error || 'Failed to acknowledge alarm.';
    state.ackDrafts.set(cleanTag, {
      comment: validation.comment,
      submitting: false,
      error: errMsg,
    });
    syncDraftsToCardModels();
    emitStateChange();
    return { ok: false, error: errMsg, data: res.data };
  }

  /**
   * Submit a safety-bounded live write command and trigger an immediate refresh on success.
   *
   * @param {{ mappingId: string, value: any, priority?: number }} payload
   * @returns {Promise<{ ok: boolean, error: string, result: any }>}
   */
  async function submitWrite({ mappingId, value, priority }) {
    if (!state.mounted) {
      return { ok: false, error: 'Overview controller is unmounted.', result: null };
    }
    const res = await api.writeTag({
      projectId: state.projectId,
      mappingId,
      value,
      priority,
      actor: state.actor,
    });
    if (res.ok && state.mounted) {
      refreshNow();
    }
    return {
      ok: res.ok,
      error: res.error,
      result: res.data?.result ?? res.data ?? null,
    };
  }

  /**
   * Return the live CSV export URL for the active project.
   *
   * @returns {string}
   */
  function getExportCsvUrl() {
    if (!state.projectId) return '';
    return api.getExportCsvUrl(state.projectId);
  }

  /**
   * Look up a live tag row / card model by its mappingId.
   *
   * @param {string} mappingId
   * @returns {any | null}
   */
  function getTagByMappingId(mappingId) {
    const target = String(mappingId || '').trim();
    if (!target) return null;
    const fromCards = state.cardModels.find((c) => c.mappingId === target);
    if (fromCards) return fromCards;
    const rawItems = Array.isArray(state.snapshot?.tags?.items)
      ? state.snapshot.tags.items
      : [];
    return rawItems.find((t) => t.mappingId === target) || null;
  }

  return {
    start,
    dispose,
    refreshNow,
    setSearchQuery,
    setFilter,
    togglePinnedOnly,
    goToPage,
    toggleFavorite,
    setAckDraftComment,
    submitAck,
    submitWrite,
    getExportCsvUrl,
    getTagByMappingId,
    getViewModel,
  };
}
