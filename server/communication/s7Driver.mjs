import { convertValue } from './config.mjs';
import {openS7Transport} from './s7Transport.mjs';
import { s7WriteValue, validS7Read } from './s7Values.mjs';

export async function openS7Driver(device, mappings, receive, signal) {
  const transport = await openS7Transport(device, signal);
  const byId = new Map(mappings.map(mapping => [mapping.id, mapping]));
  let lastRaw = new Map();

  async function poll() {
    if (!mappings.length) return;
    try {
      const values = await transport.read(mappings);
      const converted = mappings.map(mapping => {
        const raw = values.get(mapping.id);
        if (!validS7Read(raw, mapping)) throw new Error('Invalid S7 value for ' + mapping.tag);
        return [mapping, convertValue(raw, mapping)];
      });
      lastRaw = values;
      for (const [mapping, value] of converted) receive(mapping, value);
    } catch (error) {
      for (const mapping of mappings) receive(mapping, undefined, error.message);
      throw error;
    }
  }
  return { close: transport.close, poll, async write(mapping, value) {
    if (byId.get(mapping.id) !== mapping) throw new Error('This S7 mapping is not connected.');
    const raw = s7WriteValue(value, mapping);
    // A scalar BOOL sends one S7 BIT write, never a whole-byte read/modify/write.
    // The manager serializes this entire write + readback with all polling.
    try {
      await transport.write(mapping, raw);
    } catch (error) {
      throw new Error(`${error.message} Write outcome is unconfirmed; read the tag before retrying. No write will be replayed automatically.`);
    }
    try { await poll(); }
    catch (error) { throw new Error(`Write was acknowledged, but readback failed. The value may have changed; read before retrying. ${error.message}`); }
    return { acknowledged: true, verified: lastRaw.get(mapping.id) === raw,
      tag: mapping.tag, requested: value, actual: convertValue(lastRaw.get(mapping.id), mapping), rawRequested: raw, rawActual: lastRaw.get(mapping.id) };
  } };
}
