// src/ble.js
// Robust Web Bluetooth transfer with CRC-driven completion + live logs

import { SVC_UUID, META_UUID, DATA_UUID, CTRL_UUID, LOG_UUID } from './constants';

function crc32(buf, len) {
    let crc = ~0 >>> 0;
    for (let i = 0; i < len; i++) {
        crc ^= buf[i];
        for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (~crc) >>> 0;
}

// Pass an optional onLogLine(line:string) to receive live device logs.
// Back-compat: you can still call connectAndFetch(setStatus) with one arg.
export async function connectAndFetch(setStatus = () => {}, onLogLine = (line) => console.log('[LOG]', line)) {
    const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: 'DI' }],
        optionalServices: [SVC_UUID]
    });
    const server = await device.gatt.connect();
    const svc    = await server.getPrimaryService(SVC_UUID);

    const metaChr = await svc.getCharacteristic(META_UUID);
    const dataChr = await svc.getCharacteristic(DATA_UUID);
    const ctrlChr = await svc.getCharacteristic(CTRL_UUID);

    // Try to start LOG notifications (optional characteristic)
    let logChr = null;
    try { logChr = await svc.getCharacteristic(LOG_UUID); } catch (_) {}
    if (logChr) {
        await logChr.startNotifications();
        let rem = '';
        const decoder = new TextDecoder();
        const onLogEvt = (ev) => {
            const dv = ev.target.value;
            const ua = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
            rem += decoder.decode(ua);
            let idx;
            while ((idx = rem.indexOf('\n')) !== -1) {
                const line = rem.slice(0, idx);
                rem = rem.slice(idx + 1);
                if (line.length) onLogLine(line);
            }
        };
        logChr.addEventListener('characteristicvaluechanged', onLogEvt);
    }

    // Read META (Chrome returns DataView)
    const metaVal = await metaChr.readValue();
    const metaBytes = metaVal instanceof DataView
        ? new Uint8Array(metaVal.buffer, metaVal.byteOffset, metaVal.byteLength)
        : new Uint8Array(metaVal);
    const metaStr  = new TextDecoder().decode(metaBytes);
    const meta     = JSON.parse(metaStr);
    console.log('Meta:', meta);

    if (!meta || !meta.size || meta.size <= 0) {
        throw new Error(`No file available (size=${meta?.size ?? 0}). Record a throw, then retry.`);
    }

    setStatus('Preparing…');
    await dataChr.startNotifications();
    await new Promise(r => setTimeout(r, 150)); // CCCD grace

    const expected = meta.size + 4;
    let received = 0;
    const chunks = [];
    const CHUNK_LOG_STEP = 2048;

    let lastProgressAt = Date.now();
    const IDLE_TIMEOUT_MS = 20000;

    let doneResolve, doneReject;
    const donePromise = new Promise((res, rej) => { doneResolve = res; doneReject = rej; });

    function tryFinalizeByCRC() {
        if (received < 4) return null;
        const last = chunks[chunks.length - 1];
        if (!last || last.byteLength !== 4) return null;

        const dataLen = received - 4;
        const out = new Uint8Array(dataLen);
        let off = 0;
        for (let i = 0; i < chunks.length - 1; i++) {
            out.set(chunks[i], off);
            off += chunks[i].byteLength;
        }

        const trailer = last;
        const crcLE = (
            (trailer[0]) |
            (trailer[1] << 8) |
            (trailer[2] << 16) |
            (trailer[3] << 24)
        ) >>> 0;

        const calc = crc32(out, out.length) >>> 0;

        if ((calc >>> 0) === (crcLE >>> 0)) {
            console.log(`CRC OK; received ${out.length} data bytes + 4 CRC.`);
            return out.buffer;
        }
        console.warn(`CRC mismatch on early finalize (rx=${crcLE >>> 0}, calc=${calc >>> 0}).`);
        return null;
    }

    const onValue = (ev) => {
        const v = ev.target.value; // DataView
        const arr = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

        chunks.push(arr);
        received += arr.byteLength;
        lastProgressAt = Date.now();

        if (received % CHUNK_LOG_STEP < arr.byteLength || received >= expected) {
            console.log(`recv ${received}/${expected}`);
        }

        if (received >= expected) {
            dataChr.removeEventListener('characteristicvaluechanged', onValue);
            doneResolve();
            return;
        }

        if (arr.byteLength === 4) {
            const finalized = tryFinalizeByCRC();
            if (finalized) {
                dataChr.removeEventListener('characteristicvaluechanged', onValue);
                doneResolve({ finalized });
            }
        }
    };

    dataChr.addEventListener('characteristicvaluechanged', onValue);
    setStatus('Starting transfer…');

    const startBuf = new TextEncoder().encode(JSON.stringify({ cmd: 'START' }));
    await ctrlChr.writeValueWithoutResponse(startBuf);
    console.log('START sent');

    const disconnectListener = () => {
        dataChr.removeEventListener('characteristicvaluechanged', onValue);
        doneReject(new Error('Device disconnected during transfer.'));
    };
    device.addEventListener('gattserverdisconnected', disconnectListener);

    (async () => {
        while (true) {
            await new Promise(r => setTimeout(r, 500));
            if (received >= expected) break;
            if (Date.now() - lastProgressAt > IDLE_TIMEOUT_MS) {
                const finalized = tryFinalizeByCRC();
                dataChr.removeEventListener('characteristicvaluechanged', onValue);
                if (finalized) {
                    doneResolve({ finalized });
                } else {
                    doneReject(new Error('Transfer timeout. Check RSSI and retry.'));
                }
                break;
            }
        }
    })();

    const maybe = await donePromise.finally(() => {
        device.removeEventListener('gattserverdisconnected', disconnectListener);
    });

    // Stitch bytes
    let out;
    if (maybe && maybe.finalized) {
        out = new Uint8Array(maybe.finalized);
    } else {
        const all = new Uint8Array(received);
        let off = 0;
        for (const c of chunks) { all.set(c, off); off += c.byteLength; }

        if (all.byteLength < 4) throw new Error('Incomplete transfer (no CRC).');

        const dataLen = all.byteLength - 4;
        const crcLE = (
            (all[dataLen]) |
            (all[dataLen + 1] << 8) |
            (all[dataLen + 2] << 16) |
            (all[dataLen + 3] << 24)
        ) >>> 0;
        const calc  = crc32(all, Math.min(meta.size, dataLen)) >>> 0;

        if ((calc >>> 0) !== (crcLE >>> 0)) {
            throw new Error(`CRC mismatch (expected ${crcLE >>> 0}, got ${calc >>> 0}).`);
        }

        out = all.subarray(0, Math.min(meta.size, dataLen));
    }

    setStatus('Completed');
    return { meta, data: out.buffer };
}
