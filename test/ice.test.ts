import { afterEach, describe, expect, it, vi } from "vitest";
import { getIceServers } from "../src/worker/ice";
import type { IceEnv } from "../src/worker/ice";

const env = (e: IceEnv): IceEnv => e;
afterEach(() => vi.unstubAllGlobals());

describe("ICE server selection", () => {
  it("falls back to STUN only when nothing is configured", async () => {
    const r = await getIceServers(env({}));
    expect(r).toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
  });

  it("uses Metered when configured and keeps the API key out of the response", async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      Response.json([{ urls: "turn:a.relay.metered.ca:443", username: "u", credential: "c" }]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await getIceServers(env({ METERED_APP: "myapp", METERED_API_KEY: "secretkey" }));
    expect(fetchMock.mock.calls[0]![0]).toBe("https://myapp.metered.live/api/v1/turn/credentials?apiKey=secretkey");
    expect(r[1]).toEqual({ urls: ["turn:a.relay.metered.ca:443"], username: "u", credential: "c" });
    expect(JSON.stringify(r)).not.toContain("secretkey");
  });

  it("rejects a malicious METERED_APP value and falls back safely", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const r = await getIceServers(env({ METERED_APP: "evil.com/x?", METERED_API_KEY: "k" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r).toHaveLength(1);
  });

  it("falls back to STUN when the provider errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    const r = await getIceServers(env({ TURN_KEY_ID: "k", TURN_API_TOKEN: "t" }));
    expect(r).toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
  });
});
