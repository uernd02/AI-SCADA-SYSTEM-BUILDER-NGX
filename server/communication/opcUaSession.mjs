/** Session, certificate pinning, cancellation, endpoint pooling and namespace rebasing adapted from NGX AutoComm. */
import fs from "node:fs/promises";
import path from "node:path";
import { X509Certificate, createHash } from "node:crypto";

const failure = message => new Error("OPC UA: " + message);
const sharedPool = new Map();
const MAX_CONCURRENT_OPS_PER_ENDPOINT = 4;
const MAX_CONCURRENT_WRITES_PER_ENDPOINT = 8;
const OVERFLOW_CHUNK_SIZE = 24;
const OVERFLOW_OVERLOAD_CHUNK_SIZE = 16;
const OVERFLOW_CHUNK_GAP_MS = 250;
const OVERFLOW_OVERLOAD_GAP_MS = 450;
const WRITE_QUIET_WINDOW_MS = 3000;
const ACCESS_CACHE_TTL_MS = 5 * 60 * 1000;
const SUBSCRIPTION_UNSUPPORTED_RE = /Bad(?:TooManySubscriptions|ServiceUnsupported|NotImplemented|MaxSubscriptions|NotSupported|SubscriptionIdInvalid)/i;
const SESSION_FATAL_RE = /Bad(?:Session|SecureChannel|Connection|ServerNotConnected|CommunicationError)/i;

function endpointPoolKey(settings) {
    return createHash("sha256").update(JSON.stringify([
        settings.endpointUrl || "",
        settings.securityMode || "None",
        settings.securityPolicy || "None",
        settings.authentication || "anonymous",
        settings.username || "",
        settings.passwordEnv || "",
        settings.certificateFile || "",
        settings.privateKeyFile || "",
        settings.serverCertificateFile || "",
    ])).digest("hex");
}

class RawOpcUaSession {
    cleanup = new Set();
    constructor(poolKey, timeoutMs, settings, onDrop) {
        this.settings = settings;
        this.timeoutMs = timeoutMs;
        this.deviceKey = poolKey;
        this.onDrop = onDrop;
        this.namespacePromise = undefined;
    }
    drop() {
        const client = this.client;
        const manager = this.certificateManager;
        const hadSession = Boolean(this.session || client || manager);
        this.client = undefined;
        this.session = undefined;
        this.namespaceArray = undefined;
        this.namespacePromise = undefined;
        this.certificateManager = undefined;
        if (hadSession)
            this.onDrop?.();
        if (!client && !manager)
            return;
        // disconnect cancels in-flight requests and deletes sessions. It also releases
        // the manager reference; dispose an unclaimed manager only on setup failure.
        const task = (async () => {
            if (client)
                await client.disconnect().catch(() => { });
            else if (manager)
                await manager.dispose().catch(() => { });
        })();
        this.cleanup.add(task);
        void task.finally(() => this.cleanup.delete(task));
    }
    bounded(work, signal, operation, timeoutMs = this.timeoutMs, { dropOnAbort = true, dropOnTimeout = true } = {}) {
        if (signal.aborted)
            return Promise.reject(failure("request cancelled", "cancelled"));
        return new Promise((resolve, reject) => {
            let finished = false;
            const finish = (error, value) => {
                if (finished)
                    return;
                finished = true;
                clearTimeout(timer);
                signal.removeEventListener("abort", abort);
                error ? reject(error) : resolve(value);
            };
            const abort = () => {
                if (dropOnAbort)
                    this.drop();
                finish(failure("request cancelled", "cancelled"));
            };
            const timer = setTimeout(() => {
                finish(failure(operation ? operation + " timed out after " + timeoutMs + " ms" : "response timeout"));
                if (dropOnTimeout)
                    this.drop();
            }, timeoutMs);
            signal.addEventListener("abort", abort, { once: true });
            void work().then((value) => finish(undefined, value), (error) => {
                if (SESSION_FATAL_RE.test(String(error?.message || error)))
                    this.drop();
                finish(error);
            });
            if (signal.aborted)
                abort();
        });
    }
    async open(signal) {
        if (this.session)
            return this.session;
        const settings = this.settings;
        const sdk = await import("node-opcua");
        signal.throwIfAborted();
        const password = settings.authentication === "username"
            ? process.env[settings.passwordEnv]
            : undefined;
        if (settings.authentication === "username" && !password)
            throw failure("configured password environment variable is missing");
        const secure = settings.securityMode !== "None";
        if (secure &&
            (!settings.certificateFile ||
                !settings.privateKeyFile ||
                !settings.serverCertificateFile))
            throw failure("secure endpoints require client certificate, private key and approved server certificate files");
        let pinnedCertificate;
        if (settings.serverCertificateFile) {
            try {
                pinnedCertificate = new X509Certificate(await fs.readFile(settings.serverCertificateFile)).raw;
            }
            catch {
                throw failure("approved server certificate file cannot be read or is not a certificate");
            }
        }
        for (const file of [settings.certificateFile, settings.privateKeyFile])
            if (file) {
                try {
                    await fs.access(file);
                }
                catch {
                    throw failure("configured client certificate or private key file cannot be read");
                }
            }
        signal.throwIfAborted();
        let applicationUri;
        if (settings.certificateFile) {
            try {
                const certificate = new X509Certificate(await fs.readFile(settings.certificateFile));
                const uri = /(?:^|,\s*)URI:("(?:[^"\\]|\\.)*"|[^,]+)/.exec(certificate.subjectAltName ?? "")?.[1];
                if (!uri)
                    throw new Error("URI missing");
                applicationUri = uri.startsWith('"') ? JSON.parse(uri) : uri;
            }
            catch {
                throw failure("client certificate must contain its actual ApplicationUri in a URI subject alternative name");
            }
        }
        const manager = new sdk.OPCUACertificateManager({
            rootFolder: path.resolve(process.env.DATA_DIR || "data", "opcua", "pki", this.deviceKey),
            automaticallyAcceptUnknownCertificate: false,
            disableFileWatchers: true,
        });
        this.certificateManager = manager;
        await manager.initialize();
        signal.throwIfAborted();
        if (pinnedCertificate)
            await manager.trustCertificate(pinnedCertificate);
        signal.throwIfAborted();
        if (this.certificateManager !== manager)
            throw failure("connection cancelled", "cancelled");
        const client = sdk.OPCUAClient.create({
            applicationName: "NGX AutoComm OPC UA",
            applicationUri,
            clientName: "NGX-" + this.deviceKey,
            securityMode: sdk.MessageSecurityMode[settings.securityMode],
            securityPolicy: sdk.SecurityPolicy[settings.securityPolicy],
            certificateFile: settings.certificateFile,
            privateKeyFile: settings.privateKeyFile,
            serverCertificate: pinnedCertificate,
            clientCertificateManager: manager,
            endpointMustExist: false,
            keepSessionAlive: true,
            connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 100 },
            defaultTransactionTimeout: Math.max(this.timeoutMs, 15_000),
            transportTimeout: Math.max(this.timeoutMs, 15_000),
            requestedSessionTimeout: 120_000,
        });
        this.client = client;
        client.on("connection_lost", () => {
            if (this.client === client)
                this.drop();
        });
        try {
            await this.bounded(() => client.connect(settings.endpointUrl), signal, "Endpoint connection (TCP / OPC UA secure channel)");
            if (this.client !== client || signal.aborted)
                throw failure("connection cancelled", "cancelled");
            if (pinnedCertificate) {
                const endpoints = await this.bounded(() => client.getEndpoints(), signal, "Endpoint discovery");
                const selected = endpoints.find((endpoint) => endpoint.securityMode ===
                    sdk.MessageSecurityMode[settings.securityMode] &&
                    endpoint.securityPolicyUri ===
                        sdk.SecurityPolicy[settings.securityPolicy] &&
                    endpoint.endpointUrl === settings.endpointUrl) ||
                    endpoints.find((endpoint) => endpoint.securityMode ===
                        sdk.MessageSecurityMode[settings.securityMode] &&
                        endpoint.securityPolicyUri ===
                            sdk.SecurityPolicy[settings.securityPolicy]);
                if (!selected?.serverCertificate ||
                    new X509Certificate(selected.serverCertificate).fingerprint256 !==
                        new X509Certificate(pinnedCertificate).fingerprint256)
                    throw failure("server certificate does not match the approved certificate", "validation");
            }
            const session = await this.bounded(() => settings.authentication === "username"
                ? client.createSession({
                    type: sdk.UserTokenType.UserName,
                    userName: settings.username,
                    password: password,
                })
                : client.createSession({ type: sdk.UserTokenType.Anonymous }), signal, "Session creation and authentication");
            if (this.client !== client || signal.aborted) {
                await session.close(true).catch(() => { });
                throw failure("session cancelled", "cancelled");
            }
            this.session = session;
            return session;
        }
        catch (error) {
            if (this.client === client)
                this.drop();
            throw error;
        }
    }
    async readNamespaceArray(session, signal, timeoutMs) {
        if (this.namespaceArray)
            return this.namespaceArray;
        if (!this.namespacePromise) {
            this.namespacePromise = this.bounded(() => session.readNamespaceArray(), signal, "Read namespace array", timeoutMs, { dropOnAbort: false })
                .then((arr) => {
                this.namespaceArray = arr;
                return arr;
            })
                .finally(() => {
                this.namespacePromise = undefined;
            });
        }
        return this.namespacePromise;
    }
}

class SharedOpcUaEntry {
    refs = new Set();
    controller = new AbortController();
    opening = null;
    closed = false;
    activeOps = 0;
    writeActiveOps = 0;
    priorityQueue = [];
    normalQueue = [];
    writeQueue = [];
    accessLevelCache = new Map();
    nodeIdCache = new Map();
    subscription = null;
    subscriptionPromise = null;
    subscriptionUnsupported = false;
    subscriptionAlive = false;
    monitoredItemsCapped = false;
    subscriptionTerminatedListeners = new Set();
    overflowRegistrations = new Map();
    overflowTimer = null;
    overflowRunning = false;
    overloadUntil = 0;
    lastWriteAt = 0;
    constructor(poolKey, timeoutMs, settings) {
        this.poolKey = poolKey;
        this.base = new RawOpcUaSession(poolKey, timeoutMs, settings, () => this.handleBaseDropped());
    }
    notifyOverload() {
        this.overloadUntil = Math.max(this.overloadUntil, Date.now() + 30_000);
    }
    noteWriteActivity() {
        this.lastWriteAt = Date.now();
    }
    notifySubscriptionTerminated() {
        for (const fn of [...this.subscriptionTerminatedListeners]) {
            try { fn(); } catch { }
        }
    }
    terminateSubscription() {
        const sub = this.subscription;
        this.subscription = null;
        this.subscriptionAlive = false;
        this.subscriptionPromise = null;
        if (sub) {
            void sub.terminate().catch(() => { });
        }
    }
    clearOverflowReader() {
        if (this.overflowTimer) {
            clearTimeout(this.overflowTimer);
            this.overflowTimer = null;
        }
        this.overflowRegistrations.clear();
        this.overflowRunning = false;
        this.monitoredItemsCapped = false;
    }
    registerOverflow(ownerKey, intervalMs, items) {
        if (!ownerKey) return;
        if (!items || !items.length) {
            this.unregisterOverflow(ownerKey);
            return;
        }
        this.overflowRegistrations.set(ownerKey, {
            intervalMs: Math.max(1500, Math.min(15000, Number(intervalMs) || 2500)),
            items,
        });
        this.scheduleOverflowCycle(20);
    }
    unregisterOverflow(ownerKey) {
        if (!ownerKey) return;
        this.overflowRegistrations.delete(ownerKey);
        if (this.overflowRegistrations.size === 0 && this.overflowTimer) {
            clearTimeout(this.overflowTimer);
            this.overflowTimer = null;
        }
    }
    scheduleOverflowCycle(delayMs) {
        if (this.closed || this.overflowRunning || this.overflowRegistrations.size === 0) return;
        if (this.overflowTimer) {
            if (delayMs >= 500) return;
            clearTimeout(this.overflowTimer);
            this.overflowTimer = null;
        }
        this.overflowTimer = setTimeout(() => {
            this.overflowTimer = null;
            void this.runOverflowCycle();
        }, Math.max(20, delayMs));
        this.overflowTimer.unref?.();
    }
    async runOverflowCycle() {
        if (this.closed || this.overflowRunning || !this.base.session || this.overflowRegistrations.size === 0) return;
        this.overflowRunning = true;
        let nextIntervalMs = 3000;
        try {
            const allItems = [];
            let minInterval = Infinity;
            for (const reg of this.overflowRegistrations.values()) {
                if (reg.intervalMs < minInterval) minInterval = reg.intervalMs;
                for (const item of reg.items) allItems.push(item);
            }
            if (Number.isFinite(minInterval)) nextIntervalMs = Math.max(2000, minInterval);
            const overloaded = Date.now() < this.overloadUntil;
            if (overloaded) nextIntervalMs = Math.max(nextIntervalMs, 8000);
            if (!allItems.length) return;

            const chunkSize = overloaded ? OVERFLOW_OVERLOAD_CHUNK_SIZE : OVERFLOW_CHUNK_SIZE;
            const chunkGapMs = overloaded ? OVERFLOW_OVERLOAD_GAP_MS : OVERFLOW_CHUNK_GAP_MS;

            for (let offset = 0; offset < allItems.length; offset += chunkSize) {
                if (this.closed || !this.base.session || this.overflowRegistrations.size === 0) break;
                // Always yield to active writes AND keep a quiet window after a write so small PLCs (S7-1200)
                // can forward VFD writes over RS-485 without OPC UA read contention.
                let waitCount = 0;
                while (!this.closed && waitCount < 40 && (this.writeActiveOps > 0 || this.writeQueue.length > 0 || (Date.now() - this.lastWriteAt) < WRITE_QUIET_WINDOW_MS)) {
                    await new Promise(r => setTimeout(r, 100));
                    waitCount++;
                }
                if (this.closed || !this.base.session) break;
                const chunk = allItems.slice(offset, offset + chunkSize);
                const session = this.base.session;
                const tChunk = Date.now();
                try {
                    await this.acquireSlot(this.controller.signal, false);
                    let reply;
                    try {
                        if (this.closed || this.base.session !== session) break;
                        reply = await this.base.bounded(
                            () => session.read(chunk.map(c => c.readItem)),
                            this.controller.signal,
                            "OPC UA coalesced overflow read",
                            Math.max(this.base.timeoutMs, 15000),
                            { dropOnAbort: false, dropOnTimeout: false }
                        );
                    } finally {
                        this.releaseSlot();
                    }
                    if (Date.now() - tChunk > 2000) this.notifyOverload();
                    if (Array.isArray(reply)) {
                        for (let i = 0; i < chunk.length && i < reply.length; i++) {
                            try { chunk[i].applyDataValue(reply[i]); } catch {}
                        }
                    }
                } catch (err) {
                    const msg = String(err?.message || err);
                    if (SESSION_FATAL_RE.test(msg) || /session disconnected/i.test(msg)) break;
                    for (const c of chunk) {
                        try { c.applyError(msg); } catch {}
                    }
                }
                if (offset + chunkSize < allItems.length && !this.closed) {
                    await new Promise(r => setTimeout(r, chunkGapMs));
                }
            }
        } finally {
            this.overflowRunning = false;
            if (!this.closed && this.overflowRegistrations.size > 0) {
                this.scheduleOverflowCycle(nextIntervalMs);
            }
        }
    }
    handleBaseDropped() {
        if (this.closed)
            return;
        this.closed = true;
        if (sharedPool.get(this.poolKey) === this)
            sharedPool.delete(this.poolKey);
        this.clearOverflowReader();
        this.terminateSubscription();
        this.notifySubscriptionTerminated();
        this.subscriptionTerminatedListeners.clear();
        this.accessLevelCache.clear();
        this.nodeIdCache.clear();
        this.controller.abort();
        for (const handle of this.refs) {
            handle.session = undefined;
            handle.entry = undefined;
        }
        this.refs.clear();
        this.drainQueues(failure("OPC UA session disconnected."));
    }
    drainQueues(error) {
        const waiters = [...this.writeQueue, ...this.priorityQueue, ...this.normalQueue];
        this.writeQueue.length = 0;
        this.priorityQueue.length = 0;
        this.normalQueue.length = 0;
        for (const waiter of waiters)
            waiter.reject(error);
    }
    dropAll() {
        this.handleBaseDropped();
        this.base.drop();
    }
    acquireSlot(signal, priority = false) {
        if (signal.aborted)
            return Promise.reject(failure("request cancelled", "cancelled"));
        if (this.closed)
            return Promise.reject(failure("OPC UA session disconnected."));
        if (this.activeOps < MAX_CONCURRENT_OPS_PER_ENDPOINT) {
            this.activeOps++;
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            const queue = priority ? this.priorityQueue : this.normalQueue;
            const waiter = {
                resolve: () => {
                    signal.removeEventListener("abort", onAbort);
                    resolve();
                },
                reject: (err) => {
                    signal.removeEventListener("abort", onAbort);
                    reject(err);
                },
            };
            const onAbort = () => {
                const idx = queue.indexOf(waiter);
                if (idx >= 0)
                    queue.splice(idx, 1);
                reject(failure("request cancelled", "cancelled"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            queue.push(waiter);
        });
    }
    releaseSlot() {
        this.activeOps = Math.max(0, this.activeOps - 1);
        while (this.activeOps < MAX_CONCURRENT_OPS_PER_ENDPOINT) {
            const next = this.priorityQueue.shift() || this.normalQueue.shift();
            if (!next)
                break;
            this.activeOps++;
            next.resolve();
        }
    }
    acquireWriteSlot(signal) {
        if (signal.aborted)
            return Promise.reject(failure("request cancelled", "cancelled"));
        if (this.closed)
            return Promise.reject(failure("OPC UA session disconnected."));
        if (this.writeActiveOps < MAX_CONCURRENT_WRITES_PER_ENDPOINT) {
            this.writeActiveOps++;
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            const waiter = {
                resolve: () => {
                    signal.removeEventListener("abort", onAbort);
                    resolve();
                },
                reject: (err) => {
                    signal.removeEventListener("abort", onAbort);
                    reject(err);
                },
            };
            const onAbort = () => {
                const idx = this.writeQueue.indexOf(waiter);
                if (idx >= 0)
                    this.writeQueue.splice(idx, 1);
                reject(failure("request cancelled", "cancelled"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            this.writeQueue.push(waiter);
        });
    }
    releaseWriteSlot() {
        this.writeActiveOps = Math.max(0, this.writeActiveOps - 1);
        while (this.writeActiveOps < MAX_CONCURRENT_WRITES_PER_ENDPOINT) {
            const next = this.writeQueue.shift();
            if (!next)
                break;
            this.writeActiveOps++;
            next.resolve();
        }
    }
    async ensureSubscription(session, signal, requestedPublishingInterval = 250) {
        if (this.closed || !this.base.session || this.base.session !== session)
            throw failure("OPC UA session disconnected.");
        if (this.subscriptionUnsupported)
            return null;
        if (this.subscription && this.subscriptionAlive && this.subscription.isActive)
            return this.subscription;
        if (!this.subscriptionPromise) {
            const publishingInterval = Math.max(100, Math.min(500, Number(requestedPublishingInterval) || 250));
            const creating = (async () => {
                try {
                    const sub = await this.base.bounded(
                        () => session.createSubscription2({
                            requestedPublishingInterval: publishingInterval,
                            requestedLifetimeCount: 120,
                            requestedMaxKeepAliveCount: 10,
                            maxNotificationsPerPublish: 1000,
                            publishingEnabled: true,
                            priority: 10,
                        }),
                        this.controller.signal,
                        "Create OPC UA subscription",
                        this.base.timeoutMs,
                        { dropOnAbort: false, dropOnTimeout: false }
                    );
                    if (this.closed || this.base.session !== session) {
                        void sub.terminate().catch(() => { });
                        return null;
                    }
                    this.subscription = sub;
                    this.subscriptionAlive = true;
                    sub.on("error", () => { });
                    sub.on("internal_error", () => { });
                    sub.on("terminated", () => {
                        if (this.subscription === sub) {
                            this.subscription = null;
                            this.subscriptionAlive = false;
                            this.notifySubscriptionTerminated();
                        }
                    });
                    return sub;
                }
                catch (err) {
                    const msg = String(err?.message || err);
                    if (SUBSCRIPTION_UNSUPPORTED_RE.test(msg)) {
                        this.subscriptionUnsupported = true;
                        return null;
                    }
                    throw err;
                }
                finally {
                    if (this.subscriptionPromise === creating)
                        this.subscriptionPromise = null;
                }
            })();
            this.subscriptionPromise = creating;
        }
        return await new Promise((resolve, reject) => {
            const onAbort = () => reject(failure("request cancelled", "cancelled"));
            if (signal.aborted)
                return onAbort();
            signal.addEventListener("abort", onAbort, { once: true });
            this.subscriptionPromise.then((sub) => {
                signal.removeEventListener("abort", onAbort);
                resolve(sub);
            }, (err) => {
                signal.removeEventListener("abort", onAbort);
                reject(err);
            });
        });
    }
    getCachedWriteAccess(nodeId) {
        const key = String(nodeId || "");
        const rec = this.accessLevelCache.get(key);
        if (!rec)
            return undefined;
        if (Date.now() > rec.expiresAt) {
            this.accessLevelCache.delete(key);
            return undefined;
        }
        return rec.writable;
    }
    setCachedWriteAccess(nodeId, writable) {
        const key = String(nodeId || "");
        if (!key)
            return;
        if (this.accessLevelCache.size > 5000)
            this.accessLevelCache.clear();
        this.accessLevelCache.set(key, { writable: Boolean(writable), expiresAt: Date.now() + ACCESS_CACHE_TTL_MS });
    }
}

export class OpcUaSession {
    cleanup = new Set();
    constructor(device, settings) {
        this.settings = settings;
        this.timeoutMs = device.timeoutMs;
        this.poolKey = endpointPoolKey(settings);
        this.deviceKey = this.poolKey;
    }
    drop() {
        const entry = this.entry;
        this.entry = undefined;
        this.session = undefined;
        if (!entry)
            return;
        entry.refs.delete(this);
        if (entry.refs.size === 0) {
            entry.dropAll();
            for (const task of entry.base.cleanup) {
                this.cleanup.add(task);
                void task.finally(() => this.cleanup.delete(task));
            }
        }
    }
    async open(signal) {
        if (this.session && this.entry && !this.entry.closed && this.entry.base.session === this.session)
            return this.session;
        signal.throwIfAborted();
        let entry = sharedPool.get(this.poolKey);
        if (!entry || entry.closed || (!entry.base.session && !entry.opening)) {
            entry = new SharedOpcUaEntry(this.poolKey, this.timeoutMs, this.settings);
            sharedPool.set(this.poolKey, entry);
        }
        entry.refs.add(this);
        this.entry = entry;
        try {
            let session;
            if (entry.base.session) {
                session = entry.base.session;
            }
            else {
                if (!entry.opening) {
                    const openingPromise = entry.base.open(entry.controller.signal);
                    entry.opening = openingPromise;
                    void openingPromise.catch(() => { }).finally(() => {
                        if (entry.opening === openingPromise)
                            entry.opening = null;
                    });
                }
                session = await new Promise((resolve, reject) => {
                    const onAbort = () => reject(failure("connection cancelled", "cancelled"));
                    if (signal.aborted)
                        return onAbort();
                    signal.addEventListener("abort", onAbort, { once: true });
                    entry.opening.then((s) => {
                        signal.removeEventListener("abort", onAbort);
                        resolve(s);
                    }, (err) => {
                        signal.removeEventListener("abort", onAbort);
                        reject(err);
                    });
                });
            }
            if (signal.aborted || this.entry !== entry || entry.closed || entry.base.session !== session) {
                throw failure("connection cancelled", "cancelled");
            }
            this.session = session;
            return session;
        }
        catch (error) {
            this.drop();
            throw error;
        }
    }
    async bounded(work, signal, operation, { priority = false, write = false, dropOnTimeout = false } = {}) {
        const entry = this.entry;
        if (!entry || entry.closed || !entry.base.session)
            return Promise.reject(failure("OPC UA session disconnected."));
        if (write)
            await entry.acquireWriteSlot(signal);
        else
            await entry.acquireSlot(signal, priority);
        try {
            if (signal.aborted)
                throw failure("request cancelled", "cancelled");
            if (this.entry !== entry || entry.closed || !entry.base.session)
                throw failure("OPC UA session disconnected.");
            const combined = AbortSignal.any([signal, entry.controller.signal]);
            return await entry.base.bounded(work, combined, operation, this.timeoutMs, { dropOnAbort: false, dropOnTimeout });
        }
        finally {
            if (write)
                entry.releaseWriteSlot();
            else
                entry.releaseSlot();
        }
    }
    async ensureSubscription(session, signal, requestedPublishingInterval = 250) {
        const entry = this.entry;
        if (!entry || entry.closed || !entry.base.session)
            throw failure("OPC UA session disconnected.");
        return entry.ensureSubscription(session, signal, requestedPublishingInterval);
    }
    onSubscriptionTerminated(listener) {
        const entry = this.entry;
        if (!entry || typeof listener !== "function")
            return () => { };
        entry.subscriptionTerminatedListeners.add(listener);
        return () => entry.subscriptionTerminatedListeners.delete(listener);
    }
    getCachedWriteAccess(nodeId) {
        return this.entry?.getCachedWriteAccess(nodeId);
    }
    setCachedWriteAccess(nodeId, writable) {
        this.entry?.setCachedWriteAccess(nodeId, writable);
    }
    isMonitoredItemsCapped() {
        return Boolean(this.entry?.monitoredItemsCapped);
    }
    setMonitoredItemsCapped(flag) {
        if (this.entry) this.entry.monitoredItemsCapped = Boolean(flag);
    }
    registerOverflow(ownerKey, intervalMs, items) {
        this.entry?.registerOverflow(ownerKey, intervalMs, items);
    }
    unregisterOverflow(ownerKey) {
        this.entry?.unregisterOverflow(ownerKey);
    }
    notifyOverload() {
        this.entry?.notifyOverload();
    }
    noteWriteActivity() {
        this.entry?.noteWriteActivity();
    }
    isConnected() {
        return Boolean(this.session && this.entry && !this.entry.closed && this.entry.base.session === this.session);
    }
    async nodeId(register, session, signal) {
        if (!register.namespaceUri)
            return register.nodeId;
        const entry = this.entry;
        if (!entry || entry.closed || !entry.base.session)
            throw failure("OPC UA session disconnected.");
        const cacheKey = register.namespaceUri + "\0" + register.nodeId;
        const cached = entry.nodeIdCache.get(cacheKey);
        if (cached)
            return cached;
        let namespaces = entry.base.namespaceArray;
        if (!namespaces) {
            await entry.acquireSlot(signal, true);
            try {
                const nsWork = entry.base.readNamespaceArray(session, entry.controller.signal, this.timeoutMs);
                namespaces = await new Promise((resolve, reject) => {
                    const onAbort = () => reject(failure("request cancelled", "cancelled"));
                    if (signal.aborted)
                        return onAbort();
                    signal.addEventListener("abort", onAbort, { once: true });
                    nsWork.then((arr) => {
                        signal.removeEventListener("abort", onAbort);
                        resolve(arr);
                    }, (err) => {
                        signal.removeEventListener("abort", onAbort);
                        reject(err);
                    });
                });
            }
            finally {
                entry.releaseSlot();
            }
        }
        const namespace = namespaces.indexOf(register.namespaceUri);
        if (namespace < 0)
            throw failure("configured namespace URI is not present on this server");
        const resolved = "ns=" + namespace + ";" + register.nodeId.replace(/^ns=\d+;/, "");
        if (entry.nodeIdCache.size > 10000)
            entry.nodeIdCache.clear();
        entry.nodeIdCache.set(cacheKey, resolved);
        return resolved;
    }
}
