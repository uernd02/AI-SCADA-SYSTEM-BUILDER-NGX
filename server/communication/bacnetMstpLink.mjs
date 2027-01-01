// Adapted from NGX_BACnet_MSTP_Addon/src/communication/mstp-link.ts.
import { SerialPort } from "serialport";
import { claimExclusivePort, portKey } from "./serialBus.mjs";
const frameType = {
    token: 0,
    poll: 1,
    pollReply: 2,
    test: 3,
    testReply: 4,
    request: 5,
    data: 6,
    postponed: 7,
};
const preamble = Buffer.from([0x55, 0xff]);
const empty = Buffer.alloc(0);
const maxPayload = 501;
const usageTimeout = 35;
// Node receives USB driver batches, not timestamped UART octets. In particular,
// two parts of a single wire frame can arrive on opposite sides of a 16 ms USB
// latency timer. Keep this allowance separate from MS/TP turnaround on the wire.
const hostReceiveGapMs = 64;
const replyTimeout = 255;
const tokenTimeout = 500;
const slotTime = 10;
function crc(bytes, initial, reversedPolynomial) {
    let value = initial;
    for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++)
            value = (value >>> 1) ^ (value & 1 ? reversedPolynomial : 0);
    }
    return initial ^ value;
}
export function mstpFrame(type, destination, source, payload = empty) {
    if (payload.length > maxPayload)
        throw new Error("MS/TP payload exceeds the classic frame limit");
    const result = Buffer.alloc(8 + payload.length + (payload.length ? 2 : 0));
    preamble.copy(result);
    result.set([type, destination, source], 2);
    result.writeUInt16BE(payload.length, 5);
    result[7] = crc(result.subarray(2, 7), 0xff, 0x81);
    if (payload.length) {
        payload.copy(result, 8);
        result.writeUInt16LE(crc(payload, 0xffff, 0x8408), 8 + payload.length);
    }
    return result;
}
export class MstpFrameReader {
    buffer = empty;
    reset() {
        this.buffer = empty;
    }
    get incomplete() {
        return this.buffer.length > 0;
    }
    push(chunk) {
        const result = [];
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length) {
            const start = this.buffer.indexOf(preamble);
            if (start < 0) {
                this.buffer = this.buffer.at(-1) === 0x55 ? Buffer.from([0x55]) : empty;
                break;
            }
            this.buffer = this.buffer.subarray(start);
            if (this.buffer.length < 8)
                break;
            const b = this.buffer;
            if (crc(b.subarray(2, 7), 0xff, 0x81) !== b[7]) {
                this.buffer = b.subarray(1);
                continue;
            }
            const length = b.readUInt16BE(5);
            if (b[2] <= frameType.postponed &&
                (length > maxPayload ||
                    ((b[2] < frameType.test || b[2] === frameType.postponed) && length))) {
                this.buffer = b.subarray(1);
                continue;
            }
            const end = 8 + length + (length ? 2 : 0);
            if (b.length < end)
                break;
            this.buffer = b.subarray(end);
            // Unimplemented extended/proprietary frames are consumed as whole frames.
            if (b[2] > frameType.postponed || length > maxPayload || b[4] === 255)
                continue;
            const payload = b.subarray(8, 8 + length);
            if (length && crc(payload, 0xffff, 0x8408) !== b.readUInt16LE(8 + length))
                continue;
            result.push({ type: b[2], destination: b[3], source: b[4], payload });
        }
        return result;
    }
}
function bounded(value, low, high, label) {
    if (!Number.isInteger(value) || value < low || value > high)
        throw new Error(label + " must be " + low + "–" + high);
}
function validate(options) {
    bounded(options.localMac, 0, 127, "Local MS/TP MAC");
    bounded(options.maxMaster ?? 127, options.localMac, 127, "Max Master");
    bounded(options.maxInfoFrames ?? 1, 1, 255, "Max Info Frames");
    if (![9600, 19200, 38400, 57600, 76800, 115200].includes(options.baudRate))
        throw new Error("Unsupported MS/TP baud rate");
}
/** Classic MS/TP manager for a direct, auto-direction RS-485 adapter. */
export class MstpManager {
    serial;
    settings;
    release;
    phase = "idle";
    next;
    poll;
    sole = false;
    passes = 0;
    retries = 0;
    frames = 0;
    expected;
    passOctets = 0;
    lastActivity = performance.now();
    lastReceive = -Infinity;
    deadline = 0;
    timer;
    writeTimer;
    scheduled;
    writing;
    echoes = [];
    queue = [];
    parser = new MstpFrameReader();
    listeners = new Set();
    failures = new Set();
    counts = {
        rxBytes: 0,
        rxFrames: 0,
        rxTokens: 0,
        localTokens: 0,
        txFrames: 0,
    };
    turnaround;
    frameAbort;
    maxMaster;
    maxInfo;
    failure;
    closing;
    constructor(serial, settings, release) {
        this.serial = serial;
        this.settings = settings;
        this.release = release;
        validate(settings);
        this.maxMaster = settings.maxMaster ?? 127;
        this.maxInfo = settings.maxInfoFrames ?? 1;
        this.poll = settings.localMac;
        this.turnaround = Math.max(1, Math.ceil(40000 / settings.baudRate));
        this.frameAbort = Math.max(hostReceiveGapMs, Math.ceil(600000 / settings.baudRate));
        serial.on("data", this.receive);
        serial.on("error", this.portFailed);
        serial.on("close", this.portClosed);
        this.idle();
    }
    get station() {
        return this.settings.localMac;
    }
    increment(mac) {
        return (mac + 1) % (this.maxMaster + 1);
    }
    arm(at) {
        clearTimeout(this.timer);
        if (this.failure)
            return;
        this.deadline = Math.max(at, performance.now());
        this.timer = setTimeout(() => this.tick(), Math.max(0, Math.ceil(at - performance.now())));
    }
    idle() {
        this.phase = "idle";
        this.scheduled = undefined;
        this.arm(this.lastActivity + tokenTimeout + this.station * slotTime);
    }
    hold() {
        this.phase = "holding";
        const job = this.queue[0];
        if (job && this.frames < this.maxInfo)
            this.plan(job.expectReply ? frameType.request : frameType.data, job.destination, job.payload, job);
        else
            this.done();
    }
    plan(type, destination, payload = empty, job) {
        this.phase = "turnaround";
        this.scheduled = { type, destination, payload, job };
        this.arm(this.lastActivity + this.turnaround);
    }
    pass() {
        if (this.next === undefined)
            return this.pollNext();
        this.plan(frameType.token, this.next);
    }
    pollNext() {
        this.poll = this.increment(this.poll);
        if (this.next !== undefined &&
            (this.poll === this.next || this.poll === this.station)) {
            this.poll = this.station;
            this.pass();
        }
        else if (this.poll === this.station) {
            this.sole = true;
            this.frames = 0;
            this.hold();
        }
        else {
            this.plan(frameType.poll, this.poll);
        }
    }
    done() {
        if (this.next === undefined) {
            if (this.sole && this.queue.length === 0) {
                this.phase = "alone";
                this.arm(performance.now() + usageTimeout);
            }
            else {
                this.pollNext();
            }
        }
        else if (++this.passes >= 50) {
            this.passes = 0;
            this.pollNext();
        }
        else
            this.pass();
    }
    tick() {
        if (this.failure)
            return;
        const now = performance.now();
        if (now < this.deadline)
            return this.arm(this.deadline);
        if (this.writing)
            return; // the drain callback restarts the clock
        // The host may resume after a long event-loop stall. The other managers will
        // already have recovered the token. Listen again before putting bytes on the bus.
        if (this.phase !== "idle" && now - this.deadline > usageTimeout) {
            this.next = undefined;
            this.sole = false;
            this.lastActivity = now;
            this.idle();
            return;
        }
        if (this.parser.incomplete) {
            if (now < this.lastReceive + this.frameAbort)
                return this.arm(this.lastReceive + this.frameAbort);
            this.parser.reset();
        }
        switch (this.phase) {
            case "idle": {
                // A late event-loop wake must not claim another manager's generation slot.
                const first = this.lastActivity + tokenTimeout + this.station * slotTime;
                const cycle = 128 * slotTime;
                if ((now - first) % cycle >= slotTime)
                    return this.arm(first + (Math.floor((now - first) / cycle) + 1) * cycle);
                this.sole = false;
                this.next = undefined;
                this.poll = this.station;
                this.frames = 0;
                this.pollNext();
                // The bus has already been silent for at least Tno_token. Do not
                // schedule a second host timer which could wake in another MAC's slot.
                if (this.scheduled?.type === frameType.poll)
                    this.transmit(this.scheduled);
                break;
            }
            case "holding":
                this.hold();
                break;
            case "turnaround":
                if (now < this.lastActivity + this.turnaround)
                    this.arm(this.lastActivity + this.turnaround);
                else if (this.scheduled)
                    this.transmit(this.scheduled);
                break;
            case "passing":
                if (this.retries++ < 1)
                    this.pass();
                else {
                    this.poll = this.next ?? this.station;
                    this.next = undefined;
                    this.sole = false;
                    this.pollNext();
                }
                break;
            case "polling":
                if (this.next !== undefined)
                    this.pass();
                else if (this.sole) {
                    this.frames = 0;
                    this.hold();
                }
                else
                    this.pollNext();
                break;
            case "reply":
                this.frames = this.maxInfo;
                this.hold();
                break;
            case "alone":
                this.pollNext();
                break;
        }
    }
    transmit(tx) {
        clearTimeout(this.timer);
        this.scheduled = undefined;
        this.writing = tx;
        const job = tx.job;
        if (job) {
            this.queue.shift();
            job.cleanup();
            this.frames++;
        }
        switch (tx.type) {
            case frameType.token:
                this.phase = "passing";
                this.passOctets = 0;
                break;
            case frameType.poll:
                this.phase = "polling";
                break;
            case frameType.request:
                this.phase = "reply";
                this.expected = tx.destination;
                break;
            case frameType.data:
                this.phase = job ? "holding" : "idle";
                break;
            default:
                this.phase = "idle";
        }
        const waitPhase = this.phase;
        const bytes = mstpFrame(tx.type, tx.destination, this.station, tx.payload);
        const echo = { tx, until: Infinity };
        const rxFramesAtWrite = this.counts.rxFrames;
        const now = performance.now();
        this.echoes = this.echoes.filter((entry) => entry.until >= now);
        this.echoes.push(echo);
        const maxDrainMs = Math.ceil((bytes.length * 10000) / this.settings.baudRate) + 1000;
        this.writeTimer = setTimeout(() => this.portFailed(new Error("MS/TP serial transmit did not drain; outcome unknown.")), maxDrainMs);
        const drained = (error) => {
            clearTimeout(this.writeTimer);
            if (this.failure)
                return;
            if (error)
                return this.portFailed(error);
            this.writing = undefined;
            const drainedAt = performance.now();
            echo.until = drainedAt + hostReceiveGapMs;
            // A Windows driver can report drain after the peer has already used the
            // medium. In that case its newer RX event determines our turnaround.
            if (rxFramesAtWrite === this.counts.rxFrames)
                this.lastActivity = drainedAt;
            job?.resolve();
            if (this.phase !== waitPhase) {
                if (this.phase === "idle")
                    this.idle();
                else
                    this.arm(this.deadline);
            }
            else if (this.phase === "passing" || this.phase === "polling")
                this.arm(this.lastActivity + usageTimeout);
            else if (this.phase === "reply")
                this.arm(this.lastActivity + replyTimeout);
            else if (this.phase === "holding")
                this.hold();
            else
                this.idle();
        };
        try {
            this.counts.txFrames++;
            this.serial.write(bytes, (error) => {
                if (this.failure)
                    return;
                if (error)
                    this.portFailed(error);
                else
                    this.serial.drain(drained);
            });
        }
        catch (e) {
            this.portFailed(e instanceof Error ? e : new Error(String(e)));
        }
    }
    receive = (bytes) => {
        if (this.failure || !bytes.length)
            return;
        const now = performance.now();
        this.counts.rxBytes += bytes.length;
        if (now - this.lastReceive > this.frameAbort)
            this.parser.reset();
        this.lastReceive = now;
        if (!this.parser.incomplete)
            this.echoes = this.echoes.filter((entry) => entry.until >= now);
        this.lastActivity = now;
        const frames = this.parser.push(bytes);
        // A fragmented local echo cannot serve as evidence that the next manager took the token.
        if (!this.echoes.length) {
            if (this.phase === "passing" && (this.passOctets += bytes.length) >= 4)
                this.idle();
        }
        for (const frame of frames) {
            if (this.failure)
                break;
            const match = frame.source === this.station
                ? this.echoes.findIndex(({ tx }) => frame.type === tx.type &&
                    frame.destination === tx.destination &&
                    frame.payload.equals(tx.payload))
                : -1;
            if (match >= 0) {
                // Serial RX preserves order. Any older outstanding echo would already have arrived.
                this.echoes.splice(0, match + 1);
                continue;
            }
            this.echoes = [];
            this.handleFrame(frame);
        }
        if (this.phase === "idle")
            this.idle();
    };
    handleFrame(f) {
        if (f.source === this.station)
            return this.portFailed(new Error(`Duplicate local MS/TP MAC or unexpected transmit echo: received source MAC ${this.station} (frame type ${f.type}, destination ${f.destination}) on ${this.settings.port}. Verify that NGX has a unique local MAC.`));
        const local = f.destination === this.station;
        const data = f.type === frameType.request || f.type === frameType.data;
        const validManagement = f.source <= 127 && f.destination <= 127;
        this.counts.rxFrames++;
        this.counts.lastPeer = f.source;
        if (validManagement && f.type === frameType.token) {
            this.counts.rxTokens++;
            if (local)
                this.counts.localTokens++;
        }
        if (this.phase === "polling" &&
            local &&
            validManagement &&
            f.type === frameType.pollReply &&
            f.source === this.poll) {
            this.next = f.source;
            this.poll = this.station;
            this.sole = false;
            this.retries = this.passes = 0;
            this.pass();
            return;
        }
        if (this.phase === "reply" &&
            local &&
            this.expected === f.source &&
            (f.type === frameType.data || f.type === frameType.postponed)) {
            this.hold();
        }
        else {
            // Another valid frame shows that the medium is in use. Relinquish any pending transmission.
            this.idle();
            if (local && validManagement && f.type === frameType.token) {
                this.sole = false;
                this.retries = this.frames = 0;
                this.hold();
            }
            else if (local && validManagement && f.type === frameType.poll) {
                this.plan(frameType.pollReply, f.source);
            }
            else if (local && f.type === frameType.test) {
                this.plan(frameType.testReply, f.source, f.payload);
            }
            else if (local && f.type === frameType.request) {
                // Client-only station; never interpret unsolicited confirmed requests as commands.
                const n = f.payload;
                if (n.length >= 6 &&
                    n[0] === 1 &&
                    (n[1] & 0xa8) === 0 &&
                    (n[2] & 0xf0) === 0)
                    this.plan(frameType.data, f.source, Buffer.from([1, n[1] & 3, 0x60, n[4], 9]));
                else
                    this.plan(frameType.postponed, f.source);
            }
        }
        if (data && (local || f.destination === 255))
            for (const listener of this.listeners)
                listener(f.source, f.payload);
    }
    send(destination, npdu, expectReply, signal) {
        return new Promise((resolve, reject) => {
            if (this.failure)
                throw this.failure;
            signal?.throwIfAborted();
            bounded(destination, 0, 255, "Destination MS/TP MAC");
            if (destination === this.station)
                throw new Error(`Target MAC ${destination} equals the NGX local MAC on ${this.settings.port}. Assign NGX a different unused local MAC.`);
            if (destination === 255 && expectReply)
                throw new Error("Invalid MS/TP destination");
            if (!npdu.length || npdu.length > maxPayload)
                throw new Error("Invalid classic MS/TP NPDU length");
            if (this.queue.length >= 64)
                throw new Error("MS/TP transmit queue is full");
            const abort = () => {
                const index = this.queue.indexOf(job);
                if (index >= 0)
                    this.queue.splice(index, 1);
                if (this.scheduled?.job === job) {
                    this.scheduled = undefined;
                    this.hold();
                }
                job.cleanup();
                reject(signal?.reason ?? new Error("MS/TP transmit cancelled"));
            };
            const job = {
                destination,
                expectReply,
                payload: Buffer.from(npdu),
                resolve,
                reject,
                cleanup: () => signal?.removeEventListener("abort", abort),
            };
            signal?.addEventListener("abort", abort, { once: true });
            this.queue.push(job);
            if (this.phase === "alone") {
                this.frames = 0;
                this.hold();
            }
        });
    }
    onData(handler) {
        this.listeners.add(handler);
        return () => {
            this.listeners.delete(handler);
        };
    }
    onFailure(handler) {
        if (this.failure)
            handler(this.failure);
        else
            this.failures.add(handler);
        return () => {
            this.failures.delete(handler);
        };
    }
    diagnostics() {
        return {
            ...this.counts,
            ...(this.failure && { failure: this.failure.message }),
        };
    }
    describe() {
        const c = this.counts;
        const last = c.lastPeer === undefined ? "" : ", last peer MAC " + c.lastPeer;
        return `${this.settings.port} at ${this.settings.baudRate}, NGX MAC ${this.station}: RX ${c.rxBytes} bytes, ${c.rxFrames} valid remote frames, ${c.localTokens}/${c.rxTokens} received tokens addressed to NGX, TX ${c.txFrames} frames${last}.`;
    }
    stop(error) {
        if (this.failure)
            return;
        this.failure = error;
        clearTimeout(this.timer);
        clearTimeout(this.writeTimer);
        this.scheduled = undefined;
        this.writing?.job?.reject(error);
        for (const job of this.queue.splice(0)) {
            job.cleanup();
            job.reject(error);
        }
        this.listeners.clear();
        this.serial.removeListener("data", this.receive);
        for (const handler of this.failures)
            handler(error);
        this.failures.clear();
    }
    portFailed = (e) => {
        this.stop(e);
        void this.close().catch(() => { });
    };
    portClosed = (error) => {
        const detail = error?.message ? ": " + error.message : "";
        this.stop(new Error("MS/TP serial port disconnected" + detail));
        this.release();
    };
    close() {
        if (this.closing)
            return this.closing;
        this.stop(new Error("MS/TP serial port closed"));
        this.closing = closeSerial(this.serial, this.release);
        return this.closing;
    }
}
function closeSerial(serial, release) {
    return new Promise((resolve, reject) => {
        if (!serial.isOpen) {
            release();
            resolve();
            return;
        }
        // Keep the claim after an unacknowledged close. A late callback/event can
        // release it, even if the application has already reported a timeout.
        const timer = setTimeout(() => reject(new Error("MS/TP serial close timed out. Port ownership is still reserved.")), 3000);
        const closed = () => {
            clearTimeout(timer);
            serial.removeListener("close", closed);
            release();
            resolve();
        };
        serial.once("close", closed);
        try {
            serial.close((error) => {
                if (!error)
                    closed();
                else {
                    clearTimeout(timer);
                    reject(error);
                }
            });
        }
        catch (error) {
            clearTimeout(timer);
            reject(error);
        }
    });
}
export function activateMstpPort(settings, serial, release, signal) {
    return new Promise((resolve, reject) => {
        let abandoned = false;
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
        };
        const stopWaiting = (reason) => {
            abandoned = true;
            cleanup();
            reject(reason);
        };
        const abort = () => stopWaiting(signal?.reason ?? new Error("MS/TP serial open cancelled"));
        const timer = setTimeout(() => stopWaiting(new Error("MS/TP serial open timed out. Inspect the adapter before retrying.")), 5000);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) {
            release();
            abort();
            return;
        }
        serial.on("error", stopWaiting);
        const opened = (error) => {
            cleanup();
            if (abandoned || error) {
                // A native open may succeed after cancellation. Never start the token
                // manager in this case, and keep the claim until the handle is closed.
                if (error)
                    reject(error);
                if (serial.isOpen)
                    void closeSerial(serial, release).catch(() => { });
                else
                    release();
                return;
            }
            const link = new MstpManager(serial, settings, release);
            serial.removeListener("error", stopWaiting);
            resolve(link);
        };
        try {
            serial.open(opened);
        }
        catch (error) {
            opened(error instanceof Error ? error : new Error(String(error)));
        }
    });
}
export async function openMstpLink(settings, signal) {
    validate(settings);
    signal?.throwIfAborted();
    const path = portKey(settings.port);
    const serial = new SerialPort({
        path,
        baudRate: settings.baudRate,
        dataBits: 8,
        parity: "none",
        stopBits: 1,
        autoOpen: false,
        lock: true,
        rtscts: false,
        xon: false,
        xoff: false,
    });
    const release = claimExclusivePort(path, signal);
    return activateMstpPort(settings, serial, release, signal);
}
