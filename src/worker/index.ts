import type { Env } from "./env";
export { Room } from "./room";

const ROOM_PATH = /^\/ws\/([0-9a-f]{32})$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = ROOM_PATH.exec(url.pathname);
    if (!match) return new Response("Not found", { status: 404 });

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }

    // Only our own pages may open signaling connections (blocks cross-site hijacking).
    const origin = request.headers.get("Origin");
    let originHost = "";
    try {
      originHost = origin ? new URL(origin).host : "";
    } catch {
      /* invalid origin */
    }
    if (originHost !== url.host) return new Response("Forbidden", { status: 403 });

    // Per-IP rate limit on new connections: makes guessing codes online infeasible.
    if (env.WS_LIMITER) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.WS_LIMITER.limit({ key: ip });
      if (!success) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    }

    const stub = env.ROOM.get(env.ROOM.idFromName(match[1]!));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;
