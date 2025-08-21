// Lightweight orientation filter (Mahony-style) with the same API as our prior Madgwick stub.
// Inputs: gyro (rad/s), accel (m/s^2), mag (uT, ignored here), dt (s)
// We keep the function signature update(gx,gy,gz,ax,ay,az,mx,my,mz,dt)
// so the rest of the app doesn't need to change. This compiles cleanly
// and gives good pitch/roll (yaw may drift without mag fusion).

export class Madgwick {
    constructor(beta = 0.08) {
        // Here beta acts like Kp (proportional gain) in a Mahony-style filter
        this.beta = beta
        this.q0 = 1; this.q1 = 0; this.q2 = 0; this.q3 = 0
    }

    // 9-DoF signature retained; we ignore mx,my,mz for now
    update(gx, gy, gz, ax, ay, az, _mx, _my, _mz, dt) {
        this.updateIMU(gx, gy, gz, ax, ay, az, dt)
    }

    updateIMU(gx, gy, gz, ax, ay, az, dt) {
        let q0 = this.q0, q1 = this.q1, q2 = this.q2, q3 = this.q3

        // Normalize accelerometer
        const an = Math.hypot(ax, ay, az)
        if (an > 0) {
            ax /= an; ay /= an; az /= an

            // Estimated gravity from current quaternion
            const vx = 2 * (q1*q3 - q0*q2)
            const vy = 2 * (q0*q1 + q2*q3)
            const vz = q0*q0 - q1*q1 - q2*q2 - q3*q3

            // Error is cross(acc, v)
            const ex = (ay * vz - az * vy)
            const ey = (az * vx - ax * vz)
            const ez = (ax * vy - ay * vx)

            // Apply proportional feedback to gyro
            gx += this.beta * ex
            gy += this.beta * ey
            gz += this.beta * ez
        }

        // Integrate quaternion rate: qDot = 0.5 * q ⊗ [0, gx, gy, gz]
        const halfDt = 0.5 * dt
        const dq0 = (-q1 * gx - q2 * gy - q3 * gz) * halfDt
        const dq1 = ( q0 * gx + q2 * gz - q3 * gy) * halfDt
        const dq2 = ( q0 * gy - q1 * gz + q3 * gx) * halfDt
        const dq3 = ( q0 * gz + q1 * gy - q2 * gx) * halfDt

        q0 += dq0; q1 += dq1; q2 += dq2; q3 += dq3

        // Normalize quaternion
        const nq = Math.hypot(q0, q1, q2, q3) || 1
        this.q0 = q0 / nq; this.q1 = q1 / nq; this.q2 = q2 / nq; this.q3 = q3 / nq
    }

    getQuaternion() { return [this.q0, this.q1, this.q2, this.q3] }
}

export function quatToEuler(q0, q1, q2, q3) {
    const ysqr = q2 * q2
    const t0 = 2 * (q0 * q1 + q2 * q3)
    const t1 = 1 - 2 * (q1 * q1 + ysqr)
    const roll = Math.atan2(t0, t1)
    let t2 = 2 * (q0 * q2 - q3 * q1)
    t2 = Math.max(-1, Math.min(1, t2))
    const pitch = Math.asin(t2)
    const t3 = 2 * (q0 * q3 + q1 * q2)
    const t4 = 1 - 2 * (ysqr + q3 * q3)
    const yaw = Math.atan2(t3, t4)
    return { roll, pitch, yaw }
}

export function rotateBodyZ(q) { // world Z-axis of body (disc normal in world)
    const [w, x, y, z] = q
    // Rotate body Z (0,0,1): R(q)*[0,0,1]
    const vx = 2 * (x * z + w * y)
    const vy = 2 * (y * z - w * x)
    const vz = 1 - 2 * (x * x + y * y)
    const n = Math.hypot(vx, vy, vz) || 1
    return [vx / n, vy / n, vz / n]
}
