export function fromHex(s: string): Uint8Array {
  if (s.length % 2 !== 0 || !isHex(s)) throw new Error("invalid hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function isHex(s: string): boolean {
  return /^[0-9a-fA-F]*$/.test(s);
}

export function toBase64(b: Uint8Array): string {
  let bin = "";
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin);
}

export function fromBase64(s: string): Uint8Array {
  let t = s.trim();
  // Accept unpadded input, like Go's RawStdEncoding fallback.
  if (t.length % 4 !== 0) t += "=".repeat(4 - (t.length % 4));
  const bin = atob(t);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const latin1 = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);

/**
 * Decode an AES-128 key from the formats used by the WeChat CDN:
 * raw 16-byte string, 32 hex chars, base64(16 raw bytes), base64(32 hex chars).
 */
export function parseAesKey(s: string): Uint8Array {
  if (s.length === 16) return latin1(s);
  if (s.length === 32 && isHex(s)) return fromHex(s);
  let decoded: Uint8Array;
  try {
    decoded = fromBase64(s);
  } catch (e) {
    throw new Error(`base64 decode aes_key: ${(e as Error).message}`);
  }
  if (decoded.length === 32) {
    const asText = String.fromCharCode(...decoded);
    if (isHex(asText)) return fromHex(asText);
  }
  return decoded;
}
