import { describe, expect, it } from "vitest";
import { isValidAnswer, isValidOffer } from "../src/shared/sdp";

const base = (direction: string, extra = "") =>
  ["v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "m=video 9 UDP/TLS/RTP/SAVPF 96", `a=${direction}`, extra]
    .filter(Boolean)
    .join("\r\n") + "\r\n";

describe("SDP validation", () => {
  it("accepts one-way video only", () => {
    expect(isValidOffer(base("sendonly"))).toBe(true);
    expect(isValidAnswer(base("recvonly"))).toBe(true);
  });

  it("rejects wrong directions", () => {
    expect(isValidOffer(base("sendrecv"))).toBe(false);
    expect(isValidOffer(base("recvonly"))).toBe(false);
    expect(isValidAnswer(base("sendonly"))).toBe(false);
    expect(isValidAnswer(base("sendrecv"))).toBe(false);
  });

  it("rejects audio, data channels and extra sections", () => {
    expect(isValidOffer(base("sendonly", "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly"))).toBe(false);
    expect(isValidOffer(base("sendonly", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel"))).toBe(false);
    expect(isValidAnswer(base("recvonly", "m=video 9 UDP/TLS/RTP/SAVPF 97\r\na=recvonly"))).toBe(false);
  });

  it("rejects non-strings and huge payloads", () => {
    expect(isValidOffer(undefined)).toBe(false);
    expect(isValidOffer({})).toBe(false);
    expect(isValidOffer(base("sendonly", "a=x:" + "y".repeat(40_000)))).toBe(false);
  });
});
