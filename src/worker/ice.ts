/** The TURN-related settings (a subset of the Worker's Env). */
export interface IceEnv {
  METERED_APP?: string; // the <app> part of https://<app>.metered.live
  METERED_API_KEY?: string;
  TURN_KEY_ID?: string; // Cloudflare Realtime TURN
  TURN_API_TOKEN?: string;
}

export interface RTCIceServerLike {
  urls: string[];
  username?: string;
  credential?: string;
}

const STUN_ONLY: RTCIceServerLike[] = [{ urls: ["stun:stun.cloudflare.com:3478"] }];

let warned = false;

function validServers(x: unknown): x is RTCIceServerLike[] {
  return (
    Array.isArray(x) &&
    x.length > 0 &&
    x.every((s) => s && typeof s === "object" && (typeof s.urls === "string" || Array.isArray(s.urls)))
  );
}

function normalize(servers: Array<{ urls: string | string[]; username?: string; credential?: string }>): RTCIceServerLike[] {
  return servers.map((s) => ({ ...s, urls: Array.isArray(s.urls) ? s.urls : [s.urls] }));
}

/**
 * Returns the ICE servers handed to both browsers. A relay (TURN) is optional: without one the
 * app still works for direct peer-to-peer connections (STUN only). Providers, first match wins:
 *   1. Metered Open Relay  (free, 20 GB/month)   METERED_APP + METERED_API_KEY
 *   2. Cloudflare Realtime TURN                  TURN_KEY_ID + TURN_API_TOKEN
 *   3. STUN only
 */
export async function getIceServers(env: IceEnv): Promise<RTCIceServerLike[]> {
  try {
    if (env.METERED_APP && env.METERED_API_KEY) {
      if (!/^[a-z0-9-]+$/i.test(env.METERED_APP)) throw new Error("invalid METERED_APP");
      const res = await fetch(
        `https://${env.METERED_APP}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(env.METERED_API_KEY)}`,
      );
      if (!res.ok) throw new Error(`Metered API ${res.status}`);
      const data: unknown = await res.json();
      if (!validServers(data)) throw new Error("unexpected Metered response");
      return [...STUN_ONLY, ...normalize(data)];
    }

    if (env.TURN_KEY_ID && env.TURN_API_TOKEN) {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: 86_400 }),
        },
      );
      if (!res.ok) throw new Error(`Cloudflare TURN API ${res.status}`);
      const data = (await res.json()) as { iceServers?: unknown };
      if (!validServers(data.iceServers)) throw new Error("unexpected Cloudflare response");
      return normalize(data.iceServers);
    }
  } catch (err) {
    console.error("TURN credential request failed:", err instanceof Error ? err.message : err);
    return STUN_ONLY;
  }

  if (!warned) {
    console.warn("No TURN provider configured: using STUN only (direct connections, no relay fallback).");
    warned = true;
  }
  return STUN_ONLY;
}
