import { describe, expect, it } from "vitest";
import { deriveKeys, fromB64Url, mac, randomToken, toB64Url, verifyMac } from "../src/shared/crypto";

describe("key derivation", () => {
  it("is deterministic per code and differs between codes", async () => {
    const a1 = await deriveKeys("ABCDEFGH1234");
    const a2 = await deriveKeys("ABCDEFGH1234");
    const b = await deriveKeys("ABCDEFGH1235");
    expect(a1.roomId).toBe(a2.roomId);
    expect(a1.roomId).not.toBe(b.roomId);
    expect(a1.roomId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("room id does not contain the code", async () => {
    const { roomId } = await deriveKeys("ABCDEFGH1234");
    expect(roomId.toUpperCase()).not.toContain("ABCDEFGH1234");
  });
});

describe("message authentication", () => {
  it("accepts a valid tag and rejects tampering", async () => {
    const { macKey } = await deriveKeys("ABCDEFGH1234");
    const tag = await mac(macKey, "offer", "room", "vn", 1, "v=0 sdp");
    expect(await verifyMac(macKey, tag, "offer", "room", "vn", 1, "v=0 sdp")).toBe(true);
    expect(await verifyMac(macKey, tag, "offer", "room", "vn", 1, "v=0 sdp!")).toBe(false);
    expect(await verifyMac(macKey, tag, "offer", "room", "vn", 2, "v=0 sdp")).toBe(false);
    expect(await verifyMac(macKey, tag, "answer", "room", "vn", 1, "v=0 sdp")).toBe(false);
  });

  it("rejects tags made with a different code (attacker without the code)", async () => {
    const good = await deriveKeys("ABCDEFGH1234");
    const evil = await deriveKeys("ZZZZZZZZ9999");
    const forged = await mac(evil.macKey, "join", "room", "vn");
    expect(await verifyMac(good.macKey, forged, "join", "room", "vn")).toBe(false);
  });

  it("is not fooled by field-boundary tricks", async () => {
    const { macKey } = await deriveKeys("ABCDEFGH1234");
    const tag = await mac(macKey, "a", "bc");
    expect(await verifyMac(macKey, tag, "ab", "c")).toBe(false);
  });

  it("rejects garbage tags without throwing", async () => {
    const { macKey } = await deriveKeys("ABCDEFGH1234");
    for (const bad of [undefined, null, 5, "", "!!!", "x".repeat(500)]) {
      expect(await verifyMac(macKey, bad, "x")).toBe(false);
    }
  });
});

describe("helpers", () => {
  it("base64url round-trips and tokens are unique", () => {
    const t = randomToken(32);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(toB64Url(fromB64Url(t))).toBe(t);
    expect(randomToken()).not.toBe(randomToken());
  });
});
