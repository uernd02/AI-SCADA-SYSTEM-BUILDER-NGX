// Browser I/O transport adapter for Real-Time Overview module.
// STRICTLY INFRASTRUCTURE: HTTP fetch, Telemetry SSE EventSource, Alarms Ack POST,
// Alarms SSE EventSource, and window CustomEvent sync ONLY. Zero DOM creation,
// zero business logic, zero cross-module imports.

const ALARMS_MUTATED_EVENT = 'ngx-alarms-mutated';
const MODULE_EVENT_SOURCE = 'real-time-overview';

/**
 * Safely parse a fetch Response as JSON and normalize its result envelope.
 *
 * @param {Response} res
 * @returns {Promise<{ ok: boolean, status: number, data: any, error: string }>}
 */
async function readJsonResponse(res) {
  const data = await res.json().catch(() => ({
    ok: false,
    error: `HTTP ${res.status}`,
  }));
  const ok = Boolean(res.ok && data && data.ok !== false);
  const error = ok
    ? ''
    : String(data?.error || `Request failed (HTTP ${res.status}).`);
  return {
    ok,
    status: res.status,
    data,
    error,
  };
}

/**
 * Create the browser transport adapter for Real-Time Overview and Alarms REST/SSE endpoints.
 *
 * @param {{
 *   apiBase?: string,
 *   alarmsApiBase?: string,
 * }} [options]
 */
export function createOverviewApi({
  apiBase = '/api/modules/real-time-overview',
  alarmsApiBase = '/api/modules/alarms',
} = {}) {
  const base = String(apiBase || '/api/modules/real-time-overview').replace(/\/+$/, '');
  const alarmBase = String(alarmsApiBase || '/api/modules/alarms').replace(/\/+$/, '');

  /**
   * Fetch a filtered, paginated live telemetry + alarm snapshot.
   *
   * @param {string} projectId
   * @param {{
   *   q?: string,
   *   deviceId?: string,
   *   protocol?: string,
   *   quality?: string,
   *   alarmFilter?: string,
   *   pinnedOnly?: boolean,
   *   page?: number,
   *   limit?: number,
   * }} [filters]
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ ok: boolean, status: number, data: any, error: string, aborted?: boolean }>}
   */
  async function fetchSnapshot(projectId, filters = {}, signal = undefined) {
    const pid = String(projectId || '').trim();
    const qs = new URLSearchParams({
      projectId: pid,
      page: String(filters?.page || 1),
      limit: String(filters?.limit || 24),
    });
    if (filters?.q) qs.set('q', String(filters.q));
    if (filters?.deviceId) qs.set('deviceId', String(filters.deviceId));
    if (filters?.protocol) qs.set('protocol', String(filters.protocol));
    if (filters?.quality) qs.set('quality', String(filters.quality));
    if (filters?.alarmFilter) qs.set('alarmFilter', String(filters.alarmFilter));
    if (filters?.pinnedOnly) qs.set('pinnedOnly', '1');

    try {
      const res = await fetch(`${base}/snapshot?${qs.toString()}`, {
        method: 'GET',
        signal,
        headers: { Accept: 'application/json' },
      });
      return await readJsonResponse(res);
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: false, status: 0, data: null, error: '', aborted: true };
      }
      return {
        ok: false,
        status: 0,
        data: null,
        error: `Telemetry fetch error: ${err?.message || 'network failure'}`,
      };
    }
  }

  /**
   * Pin or unpin a favorite watch tag.
   *
   * @param {{ projectId: string, tagName: string, pinned: boolean, actor?: string }} payload
   * @returns {Promise<{ ok: boolean, status: number, data: any, error: string }>}
   */
  async function setPin({ projectId, tagName, pinned, actor = 'operator' }) {
    try {
      const res = await fetch(`${base}/pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          projectId: String(projectId || '').trim(),
          tagName: String(tagName || '').trim(),
          pinned: Boolean(pinned),
          actor: String(actor || 'operator').trim() || 'operator',
        }),
      });
      return await readJsonResponse(res);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: `Pin request error: ${err?.message || 'network failure'}`,
      };
    }
  }

  /**
   * Submit a safety-bounded live write command for a writable tag.
   *
   * @param {{ projectId: string, mappingId: string, value: any, priority?: number, actor?: string }} payload
   * @returns {Promise<{ ok: boolean, status: number, data: any, error: string }>}
   */
  async function writeTag({ projectId, mappingId, value, priority, actor = 'operator' }) {
    try {
      const body = {
        projectId: String(projectId || '').trim(),
        mappingId: String(mappingId || '').trim(),
        value,
        actor: String(actor || 'operator').trim() || 'operator',
      };
      if (priority !== undefined && priority !== null && priority !== '') {
        body.priority = priority;
      }
      const res = await fetch(`${base}/write`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      });
      return await readJsonResponse(res);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: `Write request error: ${err?.message || 'network failure'}`,
      };
    }
  }

  /**
   * Build the live snapshot CSV export URL.
   *
   * @param {string} projectId
   * @returns {string}
   */
  function getExportCsvUrl(projectId) {
    const pid = String(projectId || '').trim();
    return `${base}/export.csv?projectId=${encodeURIComponent(pid)}`;
  }

  /**
   * Acknowledge one or multiple alarm events via the Alarms module REST API.
   * Uses POST /events/ack-bulk when >1 eventIds are provided; otherwise POST /events/:eventId/ack.
   *
   * @param {{
   *   projectId: string,
   *   eventId?: string,
   *   eventIds?: string[],
   *   comment: string,
   *   actor?: string,
   * }} payload
   * @returns {Promise<{ ok: boolean, status: number, data: any, error: string }>}
   */
  async function acknowledgeAlarm({
    projectId,
    eventId,
    eventIds,
    comment,
    actor = 'operator',
  }) {
    const pid = String(projectId || '').trim();
    const actorName = String(actor || 'operator').trim() || 'operator';
    const cleanIds = Array.isArray(eventIds)
      ? eventIds.map((id) => String(id || '').trim()).filter(Boolean)
      : [];

    const isBulk = cleanIds.length > 1;
    let url;
    let body;

    if (isBulk) {
      url = `${alarmBase}/events/ack-bulk`;
      body = {
        projectId: pid,
        eventIds: cleanIds,
        comment: String(comment ?? ''),
        actor: actorName,
      };
    } else {
      const targetId = String(eventId || cleanIds[0] || '').trim();
      if (!targetId) {
        return {
          ok: false,
          status: 400,
          data: null,
          error: 'Alarm eventId is required.',
        };
      }
      url = `${alarmBase}/events/${encodeURIComponent(targetId)}/ack`;
      body = {
        projectId: pid,
        comment: String(comment ?? ''),
        actor: actorName,
      };
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      });
      return await readJsonResponse(res);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: `Alarm acknowledgment error: ${err?.message || 'network failure'}`,
      };
    }
  }

  /**
   * Broadcast an alarm mutation CustomEvent to synchronize Alarm Popup and Alarms UI.
   *
   * @param {string} projectId
   */
  function notifyAlarmsMutated(projectId) {
    if (
      typeof window === 'undefined' ||
      typeof window.dispatchEvent !== 'function' ||
      typeof CustomEvent !== 'function'
    ) {
      return;
    }
    try {
      window.dispatchEvent(
        new CustomEvent(ALARMS_MUTATED_EVENT, {
          detail: {
            projectId: String(projectId || '').trim(),
            source: MODULE_EVENT_SOURCE,
          },
        })
      );
    } catch {
      // Non-fatal in constrained browser environments
    }
  }

  /**
   * Subscribe to real-time alarm synchronization via window CustomEvent and Alarms SSE stream.
   * Degrades cleanly without console noise if the Alarms module is disabled or unavailable.
   *
   * @param {string} projectId
   * @param {{
   *   onMutated?: (payload: any) => void,
   *   onStreamStateChange?: (connected: boolean) => void,
   * }} [handlers]
   * @returns {() => void} dispose function
   */
  function subscribeAlarmSync(projectId, { onMutated, onStreamStateChange } = {}) {
    const pid = String(projectId || '').trim();
    let disposed = false;
    /** @type {EventSource | null} */
    let eventSource = null;

    const handleWindowMutated = (evt) => {
      if (disposed) return;
      const detail = evt?.detail && typeof evt.detail === 'object' ? evt.detail : {};
      if (detail.source === MODULE_EVENT_SOURCE) return;
      const evtPid = String(detail.projectId || '').trim();
      if (evtPid && pid && evtPid !== pid) return;
      if (typeof onMutated === 'function') {
        onMutated({ type: 'window-event', detail });
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(ALARMS_MUTATED_EVENT, handleWindowMutated);
    }

    if (pid && typeof EventSource !== 'undefined') {
      try {
        eventSource = new EventSource(
          `${alarmBase}/stream?projectId=${encodeURIComponent(pid)}`
        );
        eventSource.addEventListener('connected', () => {
          if (disposed) return;
          if (typeof onStreamStateChange === 'function') {
            onStreamStateChange(true);
          }
        });
        eventSource.addEventListener('alarm-change', (evt) => {
          if (disposed) return;
          let payload = null;
          if (evt && typeof evt.data === 'string' && evt.data.length > 0) {
            try {
              payload = JSON.parse(evt.data);
            } catch {
              payload = null;
            }
          }
          if (typeof onMutated === 'function') {
            onMutated(payload);
          }
        });
        eventSource.addEventListener('error', () => {
          if (disposed) return;
          if (typeof onStreamStateChange === 'function') {
            onStreamStateChange(false);
          }
        });
      } catch {
        if (typeof onStreamStateChange === 'function') {
          onStreamStateChange(false);
        }
      }
    }

    return function dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(ALARMS_MUTATED_EVENT, handleWindowMutated);
      }
      if (eventSource) {
        try {
          eventSource.close();
        } catch {
          // Ignore close errors
        }
        eventSource = null;
      }
    };
  }

  /**
   * Subscribe to real-time telemetry updates via the Real-Time Overview SSE stream.
   * Relies on native EventSource auto-reconnect on transient errors.
   *
   * @param {string} projectId
   * @param {{
   *   onTelemetryChange?: (payload: any) => void,
   *   onStreamStateChange?: (connected: boolean) => void,
   * }} [handlers]
   * @returns {() => void} idempotent dispose function
   */
  function subscribeTelemetryStream(
    projectId,
    { onTelemetryChange, onStreamStateChange } = {}
  ) {
    const pid = String(projectId || '').trim();
    if (!pid || typeof EventSource === 'undefined') {
      return function dispose() {};
    }

    let disposed = false;
    /** @type {EventSource | null} */
    let eventSource = null;

    try {
      eventSource = new EventSource(
        `${base}/stream?projectId=${encodeURIComponent(pid)}`
      );
      eventSource.addEventListener('connected', () => {
        if (disposed) return;
        if (typeof onStreamStateChange === 'function') {
          onStreamStateChange(true);
        }
      });
      eventSource.addEventListener('telemetry-change', (evt) => {
        if (disposed) return;
        let payload = null;
        if (evt && typeof evt.data === 'string' && evt.data.length > 0) {
          try {
            payload = JSON.parse(evt.data);
          } catch {
            payload = null;
          }
        }
        if (typeof onTelemetryChange === 'function') {
          onTelemetryChange(payload);
        }
      });
      eventSource.addEventListener('error', () => {
        if (disposed) return;
        if (typeof onStreamStateChange === 'function') {
          onStreamStateChange(false);
        }
      });
    } catch {
      if (typeof onStreamStateChange === 'function') {
        onStreamStateChange(false);
      }
    }

    return function dispose() {
      if (disposed) return;
      disposed = true;
      if (eventSource) {
        try {
          eventSource.close();
        } catch {
          // Ignore close errors
        }
        eventSource = null;
      }
    };
  }

  return {
    fetchSnapshot,
    setPin,
    writeTag,
    getExportCsvUrl,
    acknowledgeAlarm,
    notifyAlarmsMutated,
    subscribeAlarmSync,
    subscribeTelemetryStream,
  };
}
