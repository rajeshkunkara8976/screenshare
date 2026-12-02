import { describe, expect, it } from "vitest";
import { ALPHABET, CODE_LENGTH, formatCode, generateCode, normalizeCode } from "../src/shared/code";

describe("session codes", () => {
  it("generates 12 valid characters", () => {
    const c = generateCode();
    expect(c).toHaveLength(CODE_LENGTH);
    for (const ch of c) expect(ALPHABET).toContain(ch);
  });

  it("never repeats across many sessions", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) seen.add(generateCode());
    expect(seen.size).toBe(5000);
  });

  it("uses every alphabet character roughly uniformly (no modulo bias)", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 4000; i++) for (const ch of generateCode()) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    expect(counts.size).toBe(32);
    const expected = (4000 * CODE_LENGTH) / 32;
    for (const n of counts.values()) expect(Math.abs(n - expected)).toBeLessThan(expected * 0.15);
  });

  it("formats and normalizes round-trip", () => {
    const c = generateCode();
    expect(normalizeCode(formatCode(c))).toBe(c);
    expect(normalizeCode(formatCode(c).toLowerCase().replace(/-/g, " "))).toBe(c);
  });

  it("maps look-alike letters and rejects bad input", () => {
    expect(normalizeCode("OOOO-IIII-LLLL")).toBe("000011111111");
    expect(normalizeCode("short")).toBeNull();
    expect(normalizeCode("ABCD-EFGH-IJKU")).toBeNull(); // U is not in the alphabet
    expect(normalizeCode("ABCD-EFGH-JKMN-P")).toBeNull();
  });
});
