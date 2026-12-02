// Key derivation and message authentication for signaling.
//
// The session code is the only secret. From it we derive two independent values:
//   roomId  - sent to the server so it can route messages (it cannot be reversed to the code
//             in practice: that needs 2^60 PBKDF2 computations)
//   macKey  - never leaves the browser; authenticates every signaling message (SDP + ICE).
// Because the SDP contains the DTLS fingerprint, authenticating it means a compromised or
// malicious signaling server cannot man-in-the-middle the video stream.

const enc = new TextEncoder();
const SALT = enc.encode("screenshare/v1/salt");
const PBKDF2_ITERATIONS = 200_000;

export interface SessionKeys {
  roomId: string; // 32 hex chars
  macKey: CryptoKey;
}

export async function deriveKeys(code: string): Promise<SessionKeys> {
  const base = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  const masterBits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: SALT, iterations: PBKDF2_ITERATIONS },
    base,
    256,
  );
  const master = await crypto.subtle.importKey("raw", masterBits, "HKDF", false, ["deriveBits", "deriveKey"]);
  const hkdf = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode(info) }) as const;

  const roomBits = await crypto.subtle.deriveBits(hkdf("screenshare/v1/room-id"), master, 128);
  const macKey = await crypto.subtle.deriveKey(
    hkdf("screenshare/v1/mac"),
    master,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
  return { roomId: toHex(new Uint8Array(roomBits)), macKey };
}

/** Unambiguous encoding of the parts being authenticated (length-prefixed). */
function canonical(parts: ReadonlyArray<string | number>): Uint8Array<ArrayBuffer> {
  return new Uint8Array(enc.encode(parts.map((p) => `${String(p).length}:${String(p)}`).join("|")));
}

export async function mac(key: CryptoKey, ...parts: Array<string | number>): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", key, canonical(parts));
  return toB64Url(new Uint8Array(sig));
}

/** Constant-time verification via WebCrypto. */
export async function verifyMac(key: CryptoKey, tag: unknown, ...parts: Array<string | number>): Promise<boolean> {
  if (typeof tag !== "string" || tag.length > 64) return false;
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromB64Url(tag);
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", key, raw, canonical(parts));
}

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toB64Url(b);
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function toB64Url(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64Url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
