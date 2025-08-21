// Parse binary frames produced by firmware RawFrame (20 bytes per frame)
// Layout (LE): ax ay az gx gy gz mx my mz (int16) + dt_us_div32 (uint16)
export function parseBinaryToSamples(arrayBuffer) {
    const view = new DataView(arrayBuffer)
    const BYTES = 20
    if (view.byteLength % BYTES !== 0) {
        console.warn('Binary size not multiple of 20; trailing bytes will be ignored')
    }
    const n = Math.floor(view.byteLength / BYTES)
    const t = new Float32Array(n)
    const ax = new Float32Array(n)
    const ay = new Float32Array(n)
    const az = new Float32Array(n)
    const gx = new Float32Array(n)
    const gy = new Float32Array(n)
    const gz = new Float32Array(n)
    const mx = new Float32Array(n)
    const my = new Float32Array(n)
    const mz = new Float32Array(n)
    let t_us = 0
    for (let i = 0; i < n; i++) {
        const off = i * BYTES
        ax[i] = view.getInt16(off + 0, true)
        ay[i] = view.getInt16(off + 2, true)
        az[i] = view.getInt16(off + 4, true)
        gx[i] = view.getInt16(off + 6, true)
        gy[i] = view.getInt16(off + 8, true)
        gz[i] = view.getInt16(off + 10, true)
        mx[i] = view.getInt16(off + 12, true)
        my[i] = view.getInt16(off + 14, true)
        mz[i] = view.getInt16(off + 16, true)
        const dt_div32 = view.getUint16(off + 18, true)
        t_us += dt_div32 * 32
        t[i] = t_us / 1e6
    }
    return { t, ax, ay, az, gx, gy, gz, mx, my, mz }
}

// Convert packed units to SI for fusion/drawing
export function toSI(samples) {
    const n = samples.t.length
    const acc = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n) }
    const gyr = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n) }
    const mag = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n) }
    for (let i = 0; i < n; i++) {
        // accel mg -> m/s^2
        acc.x[i] = samples.ax[i] / 1000
        acc.y[i] = samples.ay[i] / 1000
        acc.z[i] = samples.az[i] / 1000
        // gyro (dps*16) -> rad/s
        const dpsx = samples.gx[i] / 16,
            dpsy = samples.gy[i] / 16,
            dpsz = samples.gz[i] / 16
        gyr.x[i] = (dpsx * Math.PI) / 180
        gyr.y[i] = (dpsy * Math.PI) / 180
        gyr.z[i] = (dpsz * Math.PI) / 180
        // mag mG -> uT
        mag.x[i] = samples.mx[i] / 10
        mag.y[i] = samples.my[i] / 10
        mag.z[i] = samples.mz[i] / 10
    }
    return { t: samples.t, acc, gyr, mag }
}
