// Session codes: 12 characters of Crockford base32 = 60 bits of entropy, e.g. K7QX-M2PD-9WTF.
// Generated in the browser with a CSPRNG; the server never sees the code itself.

export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // no I, L, O, U
export const CODE_LENGTH = 12;

export function generateCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  // 256 is an exact multiple of 32, so `& 31` is perfectly unbiased.
  let out = "";
  for (const b of bytes) out += ALPHABET[b & 31];
  return out;
}

export function formatCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code;
}

/** Normalizes user input (case, dashes, spaces, look-alike letters). Returns null if invalid. */
export function normalizeCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (cleaned.length !== CODE_LENGTH) return null;
  for (const ch of cleaned) if (!ALPHABET.includes(ch)) return null;
  return cleaned;
}
