// Adapted from NGX_BACnet_MSTP_Addon/src/communication/mstp-client.ts.
import { setTimeout as sleep } from "node:timers/promises";
const deviceType = 8;
const wildcardInstance = 0x3fffff;
const readProperty = 12;
const writeProperty = 15;
const presentValue = 85;
const inputTypes = new Set([0, 3, 13]);
const multiStateTypes = new Set([13, 14, 19]);
const standardTags = new Map([[0,4], [1,4], [2,4], [3,9], [4,9], [5,9],
    [13,2], [14,2], [19,2], [39,8], [40,7], [41,10], [42,10], [43,"dateTime"], [44,"dateTime"],
    [45,3], [46,5], [47,6], [48,2], [49,11], [50,11]]);
const textTags = new Set([6,7,8,10,11,12,"dateTime"]);
export const usesBacnetText = tag => textTags.has(tag) || tag === "structure" || tag === "nullValue";
const scalarTags = new Set([1,2,3,4,5,9,...textTags]);
export class MstpRequestError extends Error {
    errorClass;
    errorCode;
    outcome;
    constructor(message, outcome, errorClass, errorCode) {
        super(message);
        this.errorClass = errorClass;
        this.errorCode = errorCode;
        this.outcome = outcome;
    }
}
class ReplyTimeout extends Error {
}
const propertyNames = new Map([
    [70, "Model_Name"],
    [74, "Number_Of_States"],
    [75, "Object_Identifier"],
    [76, "Object_List"],
    [77, "Object_Name"],
    [85, "Present_Value"],
    [87, "Priority_Array"],
    [104, "Relinquish_Default"],
    [117, "Units"],
    [120, "Vendor_Identifier"],
    [121, "Vendor_Name"],
]);
function targetDescription(mac, obj, prop, index) {
    const name = propertyNames.get(prop) ?? "property";
    return (`MAC ${mac}, object ${obj.type}:${obj.instance}, ${name} (${prop})` +
        (index === undefined ? "" : `[${index}]`));
}
function range(value, max, label, min = 0) {
    if (!Number.isSafeInteger(value) || value < min || value > max)
        throw new Error(label + " must be an integer from " + min + " to " + max);
    return value;
}
function objectId(value) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(range(value.type, 1023, "Object type") * 0x400000 +
        range(value.instance, wildcardInstance, "Object instance"));
    return bytes;
}
function unsigned(value) {
    range(value, 0xffffffff, "Unsigned value");
    const size = value <= 0xff ? 1 : value <= 0xffff ? 2 : value <= 0xffffff ? 3 : 4;
    const data = Buffer.alloc(size);
    data.writeUIntBE(value, 0, size);
    return data;
}
function tagged(number, context, data) {
    const tag = (number << 4) | (context ? 8 : 0);
    const header = data.length <= 4 ? [tag | data.length] : data.length < 254
        ? [tag | 5, data.length] : [tag | 5, 254, data.length >>> 8, data.length & 255];
    return Buffer.concat([Buffer.from(header), data]);
}
function targetFields(target, prop, index) {
    const head = [
        tagged(0, true, objectId(target)),
        tagged(1, true, unsigned(prop)),
    ];
    if (index !== undefined)
        head.push(tagged(2, true, unsigned(index)));
    return Buffer.concat(head);
}
function npduApdu(npdu) {
    if (npdu.length < 4 || npdu[0] !== 1)
        return;
    const control = npdu[1];
    // Only local traffic. I-Am announcements may carry a global broadcast DNET.
    if (control & 0xd8)
        return;
    let offset = 2;
    if (control & 0x20) {
        if (npdu.length < 8 || npdu.readUInt16BE(2) !== 65535 || npdu[4] !== 0)
            return;
        offset = 6;
    }
    return npdu.subarray(offset);
}
class Reader {
    input;
    offset = 0;
    constructor(input) {
        this.input = input;
    }
    get done() {
        return this.offset === this.input.length;
    }
    peek() {
        if (this.offset >= this.input.length)
            throw new Error("Truncated BACnet response");
        return this.input[this.offset];
    }
    byte() {
        const result = this.peek();
        this.offset++;
        return result;
    }
    expect(b) {
        if (this.byte() !== b)
            throw new Error("Unexpected BACnet context tag");
    }
    bytes(len) {
        if (this.offset + len > this.input.length)
            throw new Error("Truncated BACnet property");
        const result = this.input.subarray(this.offset, this.offset + len);
        this.offset += len;
        return result;
    }
    contents(n) {
        let len = n;
        if (len === 5) {
            len = this.byte();
            if (len === 254)
                len = this.bytes(2).readUInt16BE();
            else if (len === 255)
                len = this.bytes(4).readUInt32BE();
        }
        else if (len > 5)
            throw new Error("Unexpected constructed BACnet property");
        return this.bytes(len);
    }
    context(num) {
        const header = this.byte();
        if (header >> 3 !== ((num << 1) | 1))
            throw new Error("BACnet response address mismatch");
        return this.contents(header & 7);
    }
    // Context field types are defined by each object's schema. Keep their bytes
    // and tag numbers for display, and never feed these structures into WriteProperty.
    structure(closingTag, depth = 0) {
        if (depth > 32) throw new Error("BACnet constructed property nesting exceeds 32 levels");
        const items = [];
        for (;;) {
            if (!(this.peek() & 8)) {
                const {tag, value} = this.primitive();
                items.push({applicationTag:tag,value});
                continue;
            }
            const header = this.byte(), length = header & 7;
            const tag = (header >> 4) === 15 ? this.byte() : header >> 4;
            if (length === 7) {
                if (tag !== closingTag) throw new Error("Mismatched BACnet constructed property tag");
                return items;
            }
            if (length === 6) items.push({contextTag:tag,fields:this.structure(tag,depth+1)});
            else items.push({contextTag:tag,hex:this.contents(length).toString("hex")});
        }
    }
    primitive() {
        const header = this.byte();
        const tag = header >> 4;
        const len = header & 7;
        if (header & 8)
            throw new Error("Expected BACnet primitive");
        if (tag === 1) {
            if (len > 1)
                throw new Error("Invalid BACnet Boolean");
            return { tag, value: len === 1 };
        }
        const data = this.contents(len);
        switch (tag) {
            case 0:
                if (!data.length)
                    return { tag, value: null };
                break;
            case 2:
            case 9:
                return { tag, value: integer(data) };
            case 3:
                if (data.length >= 1 && data.length <= 4)
                    return { tag, value: data.readIntBE(0, data.length) };
                break;
            case 4:
                if (data.length === 4)
                    return { tag, value: data.readFloatBE(0) };
                break;
            case 5:
                if (data.length === 8)
                    return { tag, value: data.readDoubleBE(0) };
                break;
            case 6:
                return {tag, value:"0x" + data.toString("hex")};
            case 7:
                return { tag, value: decodeText(data) };
            case 8: {
                const unused = data[0];
                if (!data.length || unused > 7 || (data.length === 1 && unused) ||
                    (data.at(-1) & ((1 << unused) - 1))) break;
                const bits = [...data.subarray(1)].map(byte => byte.toString(2).padStart(8,"0")).join("");
                return {tag, value:"0b" + bits.slice(0, bits.length - unused)};
            }
            case 10:
            case 11:
                return {tag, value:formatTemporal(tag, data)};
            case 12:
                if (data.length === 4) {
                    const id = data.readUInt32BE();
                    return {
                        tag,
                        value: { type: id >>> 22, instance: id & wildcardInstance },
                    };
                }
                break;
        }
        throw new Error("Unsupported or malformed BACnet application tag " + tag);
    }
}
const months = {13:"odd",14:"even"}, days = {32:"last",33:"odd",34:"even"};
function temporalField(n, min, max, label, width = 2, specials = {}) {
    if (n === 255) return "*";
    if (specials[n]) return specials[n];
    return String(range(n, max, label, min)).padStart(width,"0");
}
function formatTemporal(tag, data) {
    if (data.length !== 4) throw new Error("Expected four BACnet Date or Time octets");
    const [a,b,c,d] = data;
    if (tag === 11) return temporalField(a,0,23,"Hour") + ":" + temporalField(b,0,59,"Minute") +
        ":" + temporalField(c,0,59,"Second") + "." + temporalField(d,0,99,"Hundredth");
    return (a === 255 ? "*" : 1900 + a) + "-" + temporalField(b,1,12,"Month",2,months) +
        "-" + temporalField(c,1,31,"Day",2,days) + "/" + temporalField(d,1,7,"Weekday",1);
}
function temporalBytes(tag, text) {
    const format = tag === 10 ? /^(\*|\d{4})-(\*|\d{2}|odd|even)-(\*|\d{2}|last|odd|even)\/(\*|[1-7])$/
        : /^(\*|\d{2}):(\*|\d{2}):(\*|\d{2})\.(\*|\d{2})$/;
    const fields = format.exec(text)?.slice(1);
    if (!fields) throw new Error(tag === 10 ? "Use YYYY-MM-DD/weekday for BACnet Date" : "Use HH:MM:SS.hh for BACnet Time");
    const bytes = fields.map((v, i) => {
        if (v === "*") return 255;
        if (tag === 10) {
            if (i === 0) return range(Number(v),2154,"BACnet year",1900) - 1900;
            const alias = Object.entries(i === 1 ? months : i === 2 ? days : {}).find(([,name]) => name === v);
            if (alias) return Number(alias[0]);
        }
        return Number(v);
    });
    // Formatting validates field ranges, reserved bytes and canonical spellings.
    if (formatTemporal(tag, bytes) !== text) throw new Error("Invalid BACnet date or time");
    if (tag === 10 && bytes[1] <= 12 && bytes[2] <= 31) {
        // A wildcard year may include leap years.
        const year = bytes[0] === 255 ? 2000 : 1900 + bytes[0];
        const date = new Date(Date.UTC(year,bytes[1]-1,bytes[2]));
        if (date.getUTCMonth() !== bytes[1]-1 ||
            (bytes[0] !== 255 && bytes[3] !== 255 && (date.getUTCDay() || 7) !== bytes[3]))
            throw new Error("Invalid BACnet calendar date or weekday");
    }
    return Buffer.from(bytes);
}
function decodeText(value) {
    if (!value.length)
        throw new Error("Missing BACnet character set");
    const data = value.subarray(1);
    switch (value[0]) {
        case 0:
            return data.toString("utf8");
        case 4:
            return new TextDecoder("utf-16be").decode(data);
        case 5:
            return data.toString("latin1");
        case 3: {
            if (data.length % 4)
                break;
            let text = "";
            for (let offset = 0; offset < data.length; offset += 4)
                text += String.fromCodePoint(data.readUInt32BE(offset));
            return text;
        }
    }
    throw new Error("Unsupported BACnet character set " + value[0]);
}
function integer(bytes) {
    if (!bytes.length || bytes.length > 4)
        throw new Error("Invalid BACnet unsigned integer");
    return bytes.readUIntBE(0, bytes.length);
}
function parseProperty(result, target, prop, index) {
    const reader = new Reader(result.subarray(3));
    const oid = reader.context(0);
    if (oid.length !== 4)
        throw new Error("Invalid BACnet response object ID");
    const got = oid.readUInt32BE();
    const wildcard = target.type === deviceType &&
        target.instance === wildcardInstance &&
        prop === 75;
    if (got >>> 22 !== target.type ||
        (!wildcard && (got & wildcardInstance) !== target.instance))
        throw new Error("BACnet response identifies a different object");
    if (integer(reader.context(1)) !== prop)
        throw new Error("BACnet response identifies a different property");
    if (index !== undefined && integer(reader.context(2)) !== index)
        throw new Error("BACnet response array index mismatch");
    reader.expect(0x3e);
    const valueOffset = reader.offset;
    let value;
    const dateTime = standardTags.get(target.type) === "dateTime";
    const slot = prop === 87 && index > 0;
    if (dateTime && (prop === presentValue || prop === 104 || (slot && reader.peek() !== 0))) {
        if (slot) reader.expect(0x1e);
        const date = reader.primitive(), time = reader.primitive();
        if (date.tag !== 10 || time.tag !== 11) throw new Error("Expected BACnet DateTime");
        if (slot) reader.expect(0x1f);
        value = {tag:"dateTime", value:date.value + "T" + time.value};
    } else if (prop !== presentValue || !(reader.peek() & 8)) value = reader.primitive();
    if (prop === presentValue && (!value || reader.peek() !== 0x3f)) {
        reader.offset = valueOffset;
        value = {tag:"structure",value:JSON.stringify(reader.structure(3))};
    } else reader.expect(0x3f);
    if (!reader.done)
        throw new Error("Trailing data in BACnet property response");
    if (prop === presentValue && value.tag === 0) return {tag:"nullValue",value:"NULL"};
    return value;
}
function decodeIAm(apdu, mac) {
    const r = new Reader(apdu.subarray(2));
    const id = r.primitive(), max = r.primitive(), seg = r.primitive(), vendor = r.primitive();
    if (!r.done ||
        id.tag !== 12 ||
        !id.value ||
        typeof id.value !== "object" ||
        id.value.type !== deviceType ||
        id.value.instance === wildcardInstance ||
        max.tag !== 2 ||
        seg.tag !== 9 ||
        vendor.tag !== 2 ||
        typeof vendor.value !== "number" ||
        vendor.value > 65535)
        throw new Error("Malformed BACnet I-Am");
    return { mac, instance: id.value.instance, vendorId: vendor.value };
}
function scalar(value) {
    if (value.tag === "structure" || value.tag === "nullValue") return value.value;
    if (value.tag === 12 && typeof value.value === "object" && value.value !== null)
        return value.value.type + ":" + value.value.instance;
    if (scalarTags.has(value.tag) &&
        (typeof value.value === "boolean" || typeof value.value === "string" ||
            (typeof value.value === "number" && Number.isFinite(value.value))))
        return value.value;
    throw new Error("BACnet property is not a supported finite scalar");
}
function encodeScalar(point, value) {
    if (value === null)
        return Buffer.from([0]);
    if (textTags.has(point.tag)) {
        if (typeof value !== "string") throw new Error("A BACnet text representation is required");
        let data;
        switch (point.tag) {
            case 6:
                if (!/^0x(?:[\da-f]{2})*$/u.test(value)) throw new Error("Use 0x followed by lowercase hex byte pairs");
                data = Buffer.from(value.slice(2),"hex");
                break;
            case 7:
                data = Buffer.concat([Buffer.from([0]), Buffer.from(value,"utf8")]);
                break;
            case 8: {
                if (!/^0b[01]*$/u.test(value)) throw new Error("Use 0b followed by binary digits");
                const bits = value.slice(2);
                data = Buffer.alloc(1 + Math.ceil(bits.length / 8));
                data[0] = (8 - bits.length % 8) % 8;
                for (let i = 0; i < bits.length; i++)
                    if (bits[i] === "1") data[1 + (i >> 3)] |= 1 << (7 - (i % 8));
                break;
            }
            case 10:
            case 11:
                data = temporalBytes(point.tag, value);
                break;
            case 12: {
                const match = /^(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(value);
                if (!match) throw new Error("Use type:instance for a BACnet ObjectIdentifier");
                data = objectId({type:Number(match[1]), instance:Number(match[2])});
                break;
            }
            case "dateTime": {
                const parts = value.split("T");
                if (parts.length !== 2) throw new Error("Use YYYY-MM-DD/weekdayTHH:MM:SS.hh for BACnet DateTime");
                return Buffer.concat([tagged(10,false,temporalBytes(10,parts[0])), tagged(11,false,temporalBytes(11,parts[1]))]);
            }
        }
        if (data.length > 480) throw new Error("BACnet value exceeds the unsegmented frame size");
        return tagged(point.tag, false, data);
    }
    const num = Number(value);
    if ((typeof value !== "number" && typeof value !== "boolean") ||
        !Number.isFinite(num))
        throw new Error("A finite BACnet scalar value is required");
    if (point.type === 4 || point.type === 5 || point.tag === 1)
        range(num, 1, "Binary value");
    if (point.type === 14 || point.type === 19)
        range(num, point.states ?? 0xffffffff, "Multi-state value", 1);
    switch (point.tag) {
        case 1:
            return Buffer.from([0x10 | num]);
        case 2:
        case 9:
            return tagged(point.tag, false, unsigned(num));
        case 3: {
            range(num, 0x7fffffff, "Signed value", -0x80000000);
            const b = Buffer.alloc(4);
            b.writeInt32BE(num);
            return tagged(3, false, b);
        }
        case 4:
        case 5: {
            const b = Buffer.alloc(point.tag === 4 ? 4 : 8);
            if (point.tag === 4) {
                if (!Number.isFinite(Math.fround(num)))
                    throw new Error("Value exceeds BACnet REAL range");
                b.writeFloatBE(num);
            }
            else
                b.writeDoubleBE(num);
            return tagged(point.tag, false, b);
        }
        default:
            throw new Error("Unsupported BACnet value encoding");
    }
}
function remoteError(apdu) {
    if (apdu[0] === 0x50) {
        try {
            const r = new Reader(apdu.subarray(3));
            const cl = r.primitive(), code = r.primitive();
            if (cl.tag === 9 &&
                code.tag === 9 &&
                typeof cl.value === "number" &&
                typeof code.value === "number" &&
                r.done)
                return new MstpRequestError("BACnet Error class " + cl.value + ", code " + code.value, "rejected", cl.value, code.value);
        }
        catch {
            /* Malformed errors do not establish write outcome. */
        }
    }
    else if (apdu[0] === 0x60 && apdu.length === 3) {
        return new MstpRequestError("BACnet Reject, reason " + apdu[2], "rejected");
    }
    else if (apdu[0] === 0x71 && apdu.length === 3) {
        return new MstpRequestError("BACnet server Abort, reason " + apdu[2], "unknown");
    }
    return new MstpRequestError("Malformed BACnet response", "unknown");
}
export class MstpClient {
    link;
    timeoutMs;
    nextId = 0;
    pending = new Map();
    retired = new Map();
    lifetime = new AbortController();
    unsubscribe;
    unsubscribeFailure;
    discoveries = new Set();
    constructor(link, timeoutMs = 3000) {
        this.link = link;
        this.timeoutMs = timeoutMs;
        range(timeoutMs, 30000, "BACnet timeout", 50);
        this.unsubscribeFailure = link.onFailure?.((error) => this.lifetime.abort(error));
        this.unsubscribe = link.onData((mac, npdu) => {
            const apdu = npduApdu(npdu);
            if (!apdu)
                return;
            if (apdu[0] === 0x10 && apdu[1] === 0) {
                for (const h of this.discoveries)
                    h(mac, apdu);
                return;
            }
            if (apdu.length < 3)
                return;
            const p = this.pending.get(apdu[1]);
            if (!p || p.mac !== mac)
                return;
            if (apdu[0] === 0x60 || apdu[0] === 0x71) {
                p.fail(remoteError(apdu));
                return;
            }
            const kind = apdu[0] >> 4;
            if (kind === 3 && apdu[0] & 8) {
                if (apdu.length >= 5 && apdu[4] === p.service)
                    p.fail(new Error("Segmented BACnet response unsupported"));
                return;
            }
            if (apdu[2] !== p.service)
                return;
            if (apdu[0] === 0x50)
                p.fail(remoteError(apdu));
            else if (apdu[0] === 0x20 &&
                p.service === writeProperty &&
                apdu.length === 3)
                p.accept(apdu);
            else if (apdu[0] === 0x30 && p.service === readProperty)
                p.accept(apdu);
        });
    }
    diagnostics() {
        return this.link.diagnostics?.();
    }
    sendTimeout(operation, ms) {
        const status = this.link.describe?.();
        return new Error(`${operation}: serial transmission did not complete within ${ms} ms. Check MS/TP token circulation and the serial port.` +
            (status ? " " + status : ""));
    }
    signal(signal) {
        return signal
            ? AbortSignal.any([signal, this.lifetime.signal])
            : this.lifetime.signal;
    }
    invokeId() {
        for (let i = 0; i < 256; i++) {
            const id = this.nextId++ & 255;
            if (this.pending.has(id) || (this.retired.get(id) ?? 0) > Date.now())
                continue;
            this.retired.delete(id);
            return id;
        }
        throw new Error("BACnet transaction IDs are busy; wait before retrying");
    }
    async request(mac, service, data, target, signal) {
        range(mac, 254, "Target MS/TP MAC");
        const life = this.signal(signal);
        life.throwIfAborted();
        const id = this.invokeId();
        const timeout = new AbortController();
        const active = AbortSignal.any([life, timeout.signal]);
        const operation = (service === readProperty ? "ReadProperty" : "WriteProperty") +
            " to " +
            target;
        const sendWaitMs = Math.max(15000, this.timeoutMs);
        let timer = setTimeout(() => timeout.abort(this.sendTimeout(operation, sendWaitMs)), sendWaitMs);
        let reject;
        const response = new Promise((accept, fail) => {
            reject = fail;
            this.pending.set(id, { mac, service, accept, fail });
        });
        const abort = () => reject(active.reason);
        active.addEventListener("abort", abort, { once: true });
        try {
            const frame = Buffer.concat([
                Buffer.from([1, 4, 0, 3, id, service]),
                data,
            ]);
            const sent = this.link.send(mac, frame, true, active).then(() => {
                if (!active.aborted && this.pending.has(id)) {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        const status = this.link.describe?.();
                        timeout.abort(new ReplyTimeout(`${operation} was transmitted. No matching BACnet reply within ${this.timeoutMs} ms.` +
                            (status ? " " + status : "")));
                    }, this.timeoutMs);
                }
            });
            // A valid response may arrive before the serial driver reports its drain.
            void sent.catch(reject);
            return await response;
        }
        catch (e) {
            if (!(e instanceof MstpRequestError) || e.outcome !== "rejected")
                this.retired.set(id, Date.now() + Math.max(15000, 2 * this.timeoutMs));
            if (service === writeProperty && !(e instanceof MstpRequestError))
                throw new MstpRequestError("Write outcome unknown. " +
                    (e instanceof Error ? e.message : String(e)), "unknown");
            throw e;
        }
        finally {
            this.pending.delete(id);
            clearTimeout(timer);
            active.removeEventListener("abort", abort);
            // Cancel a still queued frame if an unexpected early response settled the request.
            timeout.abort();
        }
    }
    async discover(windowMs = 5500, signal) {
        range(windowMs, 60000, "Discovery window", 50);
        const life = this.signal(signal);
        life.throwIfAborted();
        const found = new Map();
        const listen = (mac, apdu) => {
            try {
                const d = decodeIAm(apdu, mac);
                if (found.size < 512)
                    found.set(mac + ":" + d.instance, d);
            }
            catch {
                /* Ignore malformed, unrelated announcements. */
            }
        };
        this.discoveries.add(listen);
        const timeout = new AbortController();
        const sendWaitMs = 15000;
        const timer = setTimeout(() => timeout.abort(this.sendTimeout("Who-Is broadcast", sendWaitMs)), sendWaitMs);
        try {
            await this.link.send(255, Buffer.from([1, 0, 0x10, 8]), false, AbortSignal.any([life, timeout.signal]));
            clearTimeout(timer);
            await sleep(windowMs, undefined, { signal: life });
            return [...found.values()].sort((a, b) => a.mac - b.mac || a.instance - b.instance);
        }
        catch (error) {
            life.throwIfAborted();
            throw error;
        }
        finally {
            clearTimeout(timer);
            this.discoveries.delete(listen);
        }
    }
    async property(mac, obj, prop, index, signal, retryLostReply = true) {
        const address = targetFields(obj, prop, index);
        const target = targetDescription(mac, obj, prop, index);
        const read = () => this.request(mac, readProperty, address, target, signal);
        let reply;
        try {
            reply = await read();
        }
        catch (error) {
            if (!retryLostReply || !(error instanceof ReplyTimeout))
                throw error;
            // A timed-out invoke ID is retired, so a late first ACK cannot satisfy the new request.
            reply = await read();
        }
        return parseProperty(reply, obj, prop, index);
    }
    async optional(mac, obj, prop, index, signal) {
        try {
            return await this.property(mac, obj, prop, index, signal, false);
        } catch (error) {
            this.signal(signal).throwIfAborted();
            if (error instanceof MstpRequestError || error instanceof ReplyTimeout ||
                error.message.startsWith("Unsupported BACnet character set")) return;
            throw error;
        }
    }
    async commandAccess(mac, target, signal) {
        if (inputTypes.has(target.type)) return false;
        const length = await this.optional(mac, target, 87, 0, signal);
        return length?.tag === 2 && length.value === 16;
    }
    async stateCount(mac, target, signal) {
        if (!multiStateTypes.has(target.type)) return;
        const count = await this.optional(mac, target, 74, undefined, signal);
        if (count?.tag === 2 && count.value > 0) return count.value;
    }
    async identity(mac, instance, signal) {
        const id = await this.property(mac, { type: deviceType, instance }, 75, undefined, signal);
        if (id.tag !== 12 ||
            !id.value ||
            typeof id.value !== "object" ||
            id.value.type !== deviceType ||
            id.value.instance === wildcardInstance ||
            (instance !== wildcardInstance && instance !== id.value.instance))
            throw new Error("BACnet device identity mismatch");
        return id.value.instance;
    }
    async verify(mac, instance, signal) {
        range(instance, wildcardInstance - 1, "Expected Device Instance");
        await this.identity(mac, instance, signal);
    }
    async identify(mac, instance = wildcardInstance, signal) {
        const actual = await this.identity(mac, instance, signal);
        const target = { type: deviceType, instance: actual };
        const name = await this.optional(mac, target, 77, undefined, signal);
        const model = await this.optional(mac, target, 70, undefined, signal);
        const vendor = await this.optional(mac, target, 120, undefined, signal);
        const vendorName = await this.optional(mac, target, 121, undefined, signal);
        return {
            mac,
            instance: actual,
            name: typeof name?.value === "string" ? name.value : undefined,
            model: typeof model?.value === "string" ? model.value : undefined,
            vendor: typeof vendorName?.value === "string" ? vendorName.value : undefined,
            vendorId: vendor?.tag === 2 && typeof vendor.value === "number"
                ? vendor.value
                : undefined,
        };
    }
    async inspectPoint(mac, target, signal) {
        const key = target.type + ":" + target.instance;
        const point = {...target, name:key, readable:false, commandable:false};
        try {
            try {
                const name = await this.optional(mac, target, 77, undefined, signal);
                if (typeof name?.value === "string" && name.value) point.name = name.value;
            } catch (error) {
                signal.throwIfAborted();
                point.error = "Object_Name: " + error.message;
            }
            try {
                const pv = await this.property(mac, target, presentValue, undefined, signal, false);
                point.value = scalar(pv);
                point.tag = pv.tag;
                point.readable = true;
                if (!scalarTags.has(pv.tag)) {
                    point.error = "No write encoding for this " + (pv.tag === "structure" ? "structured" : "NULL") + " Present_Value.";
                    return point;
                }
            } catch (error) {
                signal.throwIfAborted();
                point.error = "Present_Value: " + error.message;
                // A denied read may still expose positive commandability evidence.
                if (!(error instanceof MstpRequestError && error.errorClass === 2 && error.errorCode === 27)) return point;
                point.tag = standardTags.get(target.type);
            }
            point.commandable = await this.commandAccess(mac, target, signal);
            if (point.commandable && point.tag === undefined) {
                // Relinquish_Default has the commandable property's application type.
                const fallback = await this.optional(mac, target, 104, undefined, signal);
                if (fallback && scalarTags.has(fallback.tag)) point.tag = fallback.tag;
                else {
                    point.commandable = false;
                    point.error += ". Write datatype unknown; a documented mapping can supply it.";
                }
            }
            if (multiStateTypes.has(target.type) && point.commandable) {
                point.states = await this.stateCount(mac, target, signal);
                if (!point.states) {
                    point.commandable = false;
                    point.error = "Number_Of_States unavailable for command validation.";
                }
            }
            if (target.type <= 2 || [45,46,48].includes(target.type)) {
                const unit = await this.optional(mac, target, 117, undefined, signal);
                if (unit?.tag === 9) point.units = unit.value;
            }
        } catch (error) {
            signal.throwIfAborted();
            point.error = error.message;
            if (point.tag === undefined || (multiStateTypes.has(target.type) && !point.states))
                point.commandable = false;
        }
        return point;
    }
    async points(device, options = {}) {
        const {mac} = device, signal = this.signal(options.signal);
        const obj = {type:deviceType, instance:device.instance};
        const len = await this.property(mac, obj, 76, 0, signal);
        if (len.tag !== 2 || !Number.isSafeInteger(len.value) || len.value < 0)
            throw new Error("Invalid BACnet Object_List count");
        const objectCount = len.value;
        const offset = range(options.offset ?? 0, objectCount, "Object scan offset");
        const limit = range(options.limit ?? objectCount, 0xffffffff, "Object scan limit");
        const end = Math.min(objectCount, offset + limit);
        const points = [], seen = new Set();
        for (let index = offset + 1; index <= end; index++) {
            signal.throwIfAborted();
            let target;
            try {
                const id = await this.property(mac, obj, 76, index, signal);
                if (id.tag !== 12 || !id.value || id.value.instance === wildcardInstance)
                    throw new Error("Invalid BACnet object identifier");
                target = id.value;
                const key = target.type + ":" + target.instance;
                if (seen.has(key)) throw new Error("Duplicate Object_List entry " + key);
                seen.add(key);
            } catch (error) {
                signal.throwIfAborted();
                points.push({index, name:"Object_List[" + index + "]", readable:false, commandable:false,
                    error:error.message});
                continue;
            }
            points.push(await this.inspectPoint(mac, target, signal));
        }
        const scanned = points.length;
        const warnings = [];
        const unresolved = points.filter(point => point.index !== undefined).length;
        if (unresolved) warnings.push(unresolved + " Object_List entries could not be resolved. See the corresponding rows.");
        if (end < objectCount) warnings.push("Scanned through Object_List entry " + end + " of " + objectCount);
        return {points, objectCount, scanned, warnings, nextOffset:end < objectCount ? end : undefined};
    }
    async read(mac, point, signal) {
        const value = await this.property(mac, point, presentValue, undefined, signal);
        if (point.tag !== undefined && value.tag !== point.tag)
            throw new Error("BACnet point datatype changed; rediscover before accessing");
        return scalar(value);
    }
    async commandPoint(mac, target, signal, {writeMode = "priority", writeOnly = false, applicationTag} = {}) {
        if (!["priority", "plain"].includes(writeMode)) throw new Error("Unknown BACnet write mode.");
        let commandable = false;
        if (writeMode === "priority") {
            commandable = await this.commandAccess(mac, target, signal);
            if (!commandable) throw new Error("Device has no verified 16-slot Priority_Array on this object.");
        } else {
            // A documented plain-write mapping must not silently command a priority slot.
            try {
                const length = await this.property(mac, target, 87, 0, signal, false);
                if (length.tag !== 2 || length.value !== 0)
                    throw new Error("Configured plain write conflicts with the device Priority_Array.");
            } catch (error) {
                if (!(error instanceof MstpRequestError && error.errorClass === 2 &&
                      (error.errorCode === 32 || (writeOnly && error.errorCode === 27)))) throw error;
            }
        }
        const point = {...target, tag:applicationTag ?? standardTags.get(target.type), commandable, writeMode};
        if (multiStateTypes.has(target.type)) {
            point.states = await this.stateCount(mac, target, signal);
            if (!point.states) throw new Error("Invalid BACnet Number_Of_States.");
        }
        if (!writeOnly) {
            const value = await this.property(mac, target, presentValue, undefined, signal);
            if (applicationTag !== undefined && value.tag !== applicationTag)
                throw new Error("BACnet point datatype changed; rediscover before accessing");
            point.tag = value.tag;
            point.value = scalar(value);
        }
        if (!scalarTags.has(point.tag)) throw new Error("BACnet write requires a known scalar application tag.");
        return point;
    }
    async priorityValue(mac, point, priority, signal) {
        const slot = await this.property(mac, point, 87, priority, signal);
        if (slot.tag === 0) return null;
        if (slot.tag !== point.tag) throw new Error("Unexpected BACnet priority value type.");
        return scalar(slot);
    }
    async write(mac, point, value, priority, signal) {
        if (point.commandable) {
            if (priority === undefined || priority === 6)
                throw new Error("Select a valid command priority; 6 is reserved");
            range(priority, 16, "BACnet priority", 1);
        } else if (point.writeMode !== "plain" || priority !== undefined || value === null) {
            throw new Error("Plain BACnet write requires an approved mapping and a concrete value");
        }
        const fields = Buffer.concat([
            targetFields(point, presentValue),
            Buffer.from([0x3e]),
            encodeScalar(point, value),
            Buffer.from([0x3f]),
            ...(priority === undefined ? [] : [tagged(4, true, unsigned(priority))]),
        ]);
        await this.request(mac, writeProperty, fields, targetDescription(mac, point, presentValue), signal);
    }
    async close() {
        this.lifetime.abort(new Error("BACnet connection closed"));
        this.unsubscribeFailure?.();
        this.unsubscribe();
        this.discoveries.clear();
        await this.link.close();
    }
}
