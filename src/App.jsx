import React, { useMemo, useState } from 'react'
import Plot from 'react-plotly.js'
import { connectAndFetch } from './ble.js'
import { parseBinaryToSamples, toSI } from './parse.js'
import { Madgwick, quatToEuler, rotateBodyZ } from './madgwick.js'

const card = {
    borderRadius: '16px',
    padding: '12px',
    background: '#0b0b12',
    color: '#eaeaf2',
    boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
    marginBottom: '16px',
}
const btn = {
    background: '#4f46e5',
    color: 'white',
    border: 'none',
    padding: '10px 14px',
    borderRadius: '10px',
    cursor: 'pointer',
    fontWeight: 600,
}

export default function App() {
    const [status, setStatus] = useState('Idle')
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const [meta, setMeta] = useState(null)
    const [rawBuf, setRawBuf] = useState(null)
    const [logs, setLogs] = useState([]) // NEW: live device logs

    const onConnect = async () => {
        setError('')
        setBusy(true)
        setStatus('Starting transfer…')
        setLogs([]) // start fresh each session

        try {
            const { meta, data } = await connectAndFetch(
                setStatus,
                // onLogLine: append and cap at 500 lines
                (line) =>
                    setLogs((prev) => {
                        const CAP = 500
                        const trimmed = prev.length >= CAP ? prev.slice(-CAP + 1) : prev
                        return [...trimmed, line]
                    })
            )

            if (!data || !(data instanceof ArrayBuffer) || data.byteLength === 0) {
                throw new Error('No valid file available. Record a throw, then retry.')
            }

            setMeta(meta)
            setStatus('Parsing…')
            setRawBuf(data)
            setStatus('Ready')
        } catch (e) {
            console.error(e)
            setError(e?.message || String(e))
            setStatus('Idle')
        } finally {
            setBusy(false)
        }
    }

    const parsed = useMemo(() => {
        if (!rawBuf) return null
        try {
            return parseBinaryToSamples(rawBuf)
        } catch (err) {
            console.error('Parse error:', err)
            setError('Failed to parse binary data: ' + err.message)
            return null
        }
    }, [rawBuf])

    const derived = useMemo(() => {
        if (!parsed) return null
        const si = toSI(parsed)
        const n = si.t.length

        const rpmZ = new Float32Array(n)
        const rpmMag = new Float32Array(n)
        for (let i = 0; i < n; i++) {
            const dpsZ = parsed.gz[i] / 16
            rpmZ[i] = (dpsZ / 360) * 60
            const om = Math.hypot(si.gyr.x[i], si.gyr.y[i], si.gyr.z[i])
            rpmMag[i] = (om / (2 * Math.PI)) * 60
        }

        const m = new Madgwick(0.08)
        const yaw = new Float32Array(n),
            pitch = new Float32Array(n),
            roll = new Float32Array(n)
        const nx = new Float32Array(n),
            ny = new Float32Array(n),
            nz = new Float32Array(n)

        for (let i = 0; i < n; i++) {
            const dt = i === 0 ? si.t[0] : si.t[i] - si.t[i - 1]
            m.update(
                si.gyr.x[i],
                si.gyr.y[i],
                si.gyr.z[i],
                si.acc.x[i],
                si.acc.y[i],
                si.acc.z[i],
                si.mag.x[i],
                si.mag.y[i],
                si.mag.z[i],
                dt
            )
            const [q0, q1, q2, q3] = m.getQuaternion()
            const e = quatToEuler(q0, q1, q2, q3)
            yaw[i] = (e.yaw * 180) / Math.PI
            pitch[i] = (e.pitch * 180) / Math.PI
            roll[i] = (e.roll * 180) / Math.PI
            const v = rotateBodyZ([q0, q1, q2, q3])
            nx[i] = v[0]
            ny[i] = v[1]
            nz[i] = v[2]
        }

        const mean = [avg(nx), avg(ny), avg(nz)]
        const meanN = Math.hypot(...mean) || 1
        mean[0] /= meanN
        mean[1] /= meanN
        mean[2] /= meanN

        const wobble = new Float32Array(n)
        for (let i = 0; i < n; i++) {
            const dot = nx[i] * mean[0] + ny[i] * mean[1] + nz[i] * mean[2]
            const c = Math.max(-1, Math.min(1, dot))
            wobble[i] = (Math.acos(c) * 180) / Math.PI
        }

        return { si, rpmZ, rpmMag, yaw, pitch, roll, wobble }
    }, [parsed])

    return (
        <div
            style={{
                maxWidth: 1000,
                margin: '24px auto',
                fontFamily: 'Inter, system-ui, sans-serif',
            }}
        >
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
                <button style={btn} onClick={onConnect} disabled={busy}>
                    {busy ? 'Working…' : 'Connect & Download'}
                </button>
                <span>{status}</span>
            </div>

            {/* Device Logs */}
            <div style={card}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ marginTop: 0 }}>Device Logs</h3>
                    <button
                        style={{ ...btn, background: '#334155' }}
                        onClick={() => setLogs([])}
                    >
                        Clear
                    </button>
                </div>
                <pre
                    style={{
                        whiteSpace: 'pre-wrap',
                        margin: 0,
                        maxHeight: 220,
                        overflowY: 'auto',
                        fontSize: 12,
                        lineHeight: 1.25,
                        background: '#0f1220',
                        padding: 8,
                        borderRadius: 8,
                        border: '1px solid #1f2937',
                    }}
                >
{logs.join('\n')}
                </pre>
            </div>

            {error && (
                <div style={{ ...card, background: '#2a1313', border: '1px solid #7f1d1d' }}>
                    <strong>Error:</strong> {error}
                </div>
            )}

            {meta && (
                <div style={card}>
                    <h3 style={{ marginTop: 0 }}>Meta</h3>
                    <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(meta, null, 2)}</pre>
                    {rawBuf && (
                        <button
                            style={{ ...btn, background: '#334155' }}
                            onClick={() => saveBuffer(rawBuf, meta.file || 'throw.bin')}
                        >
                            Save binary
                        </button>
                    )}
                </div>
            )}

            {derived && (
                <>
                    <div style={card}>
                        <h3 style={{ marginTop: 0 }}>Spin Rate</h3>
                        <Plot
                            data={[
                                {
                                    x: derived.si.t,
                                    y: Array.from(derived.rpmZ),
                                    type: 'scatter',
                                    mode: 'lines',
                                    name: 'RPM (Z-gyro approx)',
                                },
                                {
                                    x: derived.si.t,
                                    y: Array.from(derived.rpmMag),
                                    type: 'scatter',
                                    mode: 'lines',
                                    name: 'RPM (|ω| approx)',
                                },
                            ]}
                            layout={{
                                autosize: true,
                                height: 300,
                                paper_bgcolor: '#0b0b12',
                                plot_bgcolor: '#0b0b12',
                                font: { color: '#eaeaf2' },
                                legend: { orientation: 'h' },
                            }}
                            style={{ width: '100%' }}
                        />
                    </div>

                    <div style={card}>
                        <h3 style={{ marginTop: 0 }}>Orientation</h3>
                        <Plot
                            data={[
                                { x: derived.si.t, y: Array.from(derived.roll), type: 'scatter', mode: 'lines', name: 'Roll (°)' },
                                { x: derived.si.t, y: Array.from(derived.pitch), type: 'scatter', mode: 'lines', name: 'Pitch (°)' },
                                { x: derived.si.t, y: Array.from(derived.yaw), type: 'scatter', mode: 'lines', name: 'Yaw (°)' },
                            ]}
                            layout={{
                                autosize: true,
                                height: 320,
                                paper_bgcolor: '#0b0b12',
                                plot_bgcolor: '#0b0b12',
                                font: { color: '#eaeaf2' },
                                legend: { orientation: 'h' },
                            }}
                            style={{ width: '100%' }}
                        />
                    </div>

                    <div style={card}>
                        <h3 style={{ marginTop: 0 }}>Wobble (tilt angle to mean normal)</h3>
                        <Plot
                            data={[
                                {
                                    x: derived.si.t,
                                    y: Array.from(derived.wobble),
                                    type: 'scatter',
                                    mode: 'lines',
                                    name: 'θ wobble (°)',
                                },
                            ]}
                            layout={{
                                autosize: true,
                                height: 280,
                                paper_bgcolor: '#0b0b12',
                                plot_bgcolor: '#0b0b12',
                                font: { color: '#eaeaf2' },
                            }}
                            style={{ width: '100%' }}
                        />
                    </div>
                </>
            )}

            <div style={{ opacity: 0.7, fontSize: 12, textAlign: 'center' }}>
                Web Bluetooth requires Chrome/Edge on desktop or Android. iOS Safari is unsupported.
            </div>
        </div>
    )
}

function avg(arr) {
    let s = 0
    for (let i = 0; i < arr.length; i++) s += arr[i]
    return s / arr.length
}

function saveBuffer(buf, name) {
    const blob = new Blob([buf], { type: 'application/octet-stream' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    URL.revokeObjectURL(a.href)
}
