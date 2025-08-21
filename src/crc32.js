// Standard CRC-32 (poly 0xEDB88320)
export function crc32(buf) {
    let crc = ~0 >>> 0
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i]
        for (let j = 0; j < 8; j++) {
            const mask = -(crc & 1)
            crc = (crc >>> 1) ^ (0xEDB88320 & mask)
        }
    }
    return (~crc) >>> 0
}