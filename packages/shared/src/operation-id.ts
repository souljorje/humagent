export function createOperationId(at = Date.now()) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const fields = new DataView(bytes.buffer);
  let time = at;
  for (let index = 5; index >= 0; index--) {
    bytes[index] = time & 0xff;
    time = Math.floor(time / 256);
  }
  bytes[6] = 0x70 | (fields.getUint8(6) & 0x0f);
  bytes[8] = 0x80 | (fields.getUint8(8) & 0x3f);
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
