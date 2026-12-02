import { DurableObject } from "cloudflare:workers";
import {
  CLOSE,
  JOIN_WINDOW_MS,
  MAX_MESSAGE_CHARS,
  PING,
  PONG,
  SHARER_GRACE_MS,
  SHARER_TO_VIEWER,
  VIEWER_TO_SHARER,
} from "../shared/protocol";
import type { Env } from "./env";
import { getIceServers } from "./ice";

type Role = "sharer" | "viewer";

interface Attachment {
  role: Role | null;
  lastIceRefresh?: number;
}

interface RoomState {
  tokenHash: string; // sha-256 of the sharer's secret token (proves ownership on reconnect)
  createdAt: number;
  everViewer: boolean; // a viewer has joined at least once => no join-window expiry any more
}

/**
 * One Durable Object per screen-share session. It only brokers signaling between the single
 * sharer and the single viewer; it never sees video, and it cannot read or forge the
 * authenticated SDP/ICE messages it relays. Uses the WebSocket Hibernation API so an idle
 * (but connected) session costs essentially nothing.
 */
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  override async fetch(_request: Request): Promise<Response> {
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: null } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---- helpers -------------------------------------------------------------------------------

  private socketFor(role: Role, except?: WebSocket): WebSocket | undefined {
    return this.ctx.getWebSockets().find((ws) => {
      if (ws === except) return false;
      const a = ws.deserializeAttachment() as Attachment | null;
      return a?.role === role;
    });
  }

  private static send(ws: WebSocket | undefined, msg: unknown): void {
    try {
      ws?.send(typeof msg === "string" ? msg : JSON.stringify(msg));
    } catch {
      /* socket already closing */
    }
  }

  private static fail(ws: WebSocket, code: number, error: string): void {
    Room.send(ws, { t: "error", code: error });
    try {
      ws.close(code, error);
    } catch {
      /* already closed */
    }
  }

  private async state(): Promise<RoomState | undefined> {
    return this.ctx.storage.get<RoomState>("room");
  }

  private async endSession(reason: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      Room.send(ws, { t: "ended", reason });
      try {
        ws.close(CLOSE.ENDED, reason);
      } catch {
        /* ignore */
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  private static async sha256Hex(s: string): Promise<string> {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  // ---- WebSocket events ----------------------------------------------------------------------

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== "string" || data.length > MAX_MESSAGE_CHARS) {
      return Room.fail(ws, CLOSE.BAD_REQUEST, "bad_message");
    }
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
      msg = parsed as Record<string, unknown>;
    } catch {
      return Room.fail(ws, CLOSE.BAD_REQUEST, "bad_json");
    }
    const type = msg.t;
    if (typeof type !== "string") return Room.fail(ws, CLOSE.BAD_REQUEST, "bad_type");

    const att = (ws.deserializeAttachment() as Attachment | null) ?? { role: null };

    // The first message on every connection must be `hello`.
    if (att.role === null) {
      if (type !== "hello") return Room.fail(ws, CLOSE.BAD_REQUEST, "expected_hello");
      return msg.role === "sharer" ? this.helloSharer(ws, msg) : msg.role === "viewer" ? this.helloViewer(ws) : Room.fail(ws, CLOSE.BAD_REQUEST, "bad_role");
    }

    if (type === "ice-refresh") {
      const now = Date.now();
      if (now - (att.lastIceRefresh ?? 0) < 60_000) return;
      ws.serializeAttachment({ ...att, lastIceRefresh: now } satisfies Attachment);
      return Room.send(ws, { t: "ice-servers", ice: await getIceServers(this.env) });
    }

    if (att.role === "viewer") {
      if (!(VIEWER_TO_SHARER as readonly string[]).includes(type)) return Room.fail(ws, CLOSE.BAD_REQUEST, "type_not_allowed");
      const sharer = this.socketFor("sharer");
      if (!sharer) return Room.send(ws, { t: "sharer-offline" });
      return Room.send(sharer, data); // relayed verbatim
    }

    // sharer
    if (!(SHARER_TO_VIEWER as readonly string[]).includes(type)) return Room.fail(ws, CLOSE.BAD_REQUEST, "type_not_allowed");
    const viewer = this.socketFor("viewer");
    if (!viewer) return;
    Room.send(viewer, data);
    if (type === "deny") {
      try {
        viewer.close(CLOSE.DENIED, "denied");
      } catch {
        /* ignore */
      }
    }
  }

  private async helloSharer(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
    const token = msg.token;
    if (typeof token !== "string" || token.length < 32 || token.length > 128) {
      return Room.fail(ws, CLOSE.BAD_REQUEST, "bad_token");
    }
    const tokenHash = await Room.sha256Hex(token);
    const existing = await this.state();

    if (!existing) {
      const room: RoomState = { tokenHash, createdAt: Date.now(), everViewer: false };
      await this.ctx.storage.put("room", room);
      await this.ctx.storage.setAlarm(room.createdAt + JOIN_WINDOW_MS);
    } else {
      // Reconnect: only the original sharer (holder of the token) may reclaim the room.
      if (existing.tokenHash !== tokenHash) return Room.fail(ws, CLOSE.DENIED, "not_owner");
      const old = this.socketFor("sharer", ws);
      if (old) {
        Room.send(old, { t: "error", code: "replaced" });
        try {
          old.close(CLOSE.REPLACED, "replaced");
        } catch {
          /* ignore */
        }
      }
      if (existing.everViewer) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(existing.createdAt + JOIN_WINDOW_MS);
    }

    ws.serializeAttachment({ role: "sharer", lastIceRefresh: Date.now() } satisfies Attachment);
    Room.send(ws, { t: "ready", role: "sharer", ice: await getIceServers(this.env) });
    const viewer = this.socketFor("viewer");
    if (viewer) {
      Room.send(ws, { t: "peer", state: "present" });
      Room.send(viewer, { t: "sharer-online" });
    }
  }

  private async helloViewer(ws: WebSocket): Promise<void> {
    const room = await this.state();
    // Same answer whether the room is unknown or the sharer is offline: reveals nothing.
    if (!room || !this.socketFor("sharer")) return Room.fail(ws, CLOSE.NOT_FOUND, "not_found");
    if (this.socketFor("viewer", ws)) return Room.fail(ws, CLOSE.BUSY, "busy");

    if (!room.everViewer) await this.ctx.storage.put("room", { ...room, everViewer: true } satisfies RoomState);
    ws.serializeAttachment({ role: "viewer", lastIceRefresh: Date.now() } satisfies Attachment);
    Room.send(ws, { t: "ready", role: "viewer", ice: await getIceServers(this.env) });
    Room.send(this.socketFor("sharer"), { t: "peer", state: "present" });
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.onGone(ws);
    try {
      ws.close(code, reason);
    } catch {
      /* already closed */
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.onGone(ws);
  }

  private async onGone(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att?.role === "viewer") {
      Room.send(this.socketFor("sharer", ws), { t: "peer", state: "gone" });
    } else if (att?.role === "sharer") {
      if (this.socketFor("sharer", ws)) return; // replaced by a newer connection of the same sharer
      Room.send(this.socketFor("viewer"), { t: "sharer-offline" });
      // Give the sharer a short grace period to reconnect (network blip, laptop wake-up).
      if (await this.state()) await this.ctx.storage.setAlarm(Date.now() + SHARER_GRACE_MS);
    }
  }

  override async alarm(): Promise<void> {
    const room = await this.state();
    if (!room) return;
    const sharerPresent = !!this.socketFor("sharer");
    if (!sharerPresent) return this.endSession("sharer_gone");
    if (!room.everViewer && Date.now() >= room.createdAt + JOIN_WINDOW_MS) return this.endSession("expired");
  }
}
