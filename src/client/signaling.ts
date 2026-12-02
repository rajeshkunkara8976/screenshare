import { CLOSE, ICE_REFRESH_MS, PING } from "../shared/protocol";

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export type SignalMessage = { t: string; [k: string]: unknown };

export interface SignalingOptions {
  roomId: string;
  role: "sharer" | "viewer";
  /** Sharer only: secret proving ownership of the room when reconnecting. */
  token?: string;
  onReady(ice: IceServer[]): void;
  onIce(ice: IceServer[]): void;
  onMessage(msg: SignalMessage): void;
  /** True while the WebSocket is up and the room has accepted us. */
  onOnline(online: boolean): void;
  /** Unrecoverable (code unknown, session ended, ...). */
  onFatal(reason: string): void;
}

/** WebSocket to the Room Durable Object with keep-alive and automatic reconnect. */
export class Signaling {
  private ws: WebSocket | null = null;
  private closed = false;
  private attempts = 0;
  private everReady = false;
  private pingTimer = 0;
  private refreshTimer = 0;

  constructor(private readonly o: SignalingOptions) {}

  connect(): void {
    if (this.closed) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/${this.o.roomId}`);
    this.ws = ws;

    ws.addEventListener("open", () => {
      const hello: Record<string, unknown> = { t: "hello", role: this.o.role };
      if (this.o.token) hello.token = this.o.token;
      ws.send(JSON.stringify(hello));
      window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(PING), 25_000);
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = window.setInterval(() => this.send({ t: "ice-refresh" }), ICE_REFRESH_MS);
    });

    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string" || ev.data === "pong") return;
      let msg: SignalMessage;
      try {
        msg = JSON.parse(ev.data) as SignalMessage;
      } catch {
        return;
      }
      if (typeof msg.t !== "string") return;
      if (msg.t === "ready") {
        this.everReady = true;
        this.attempts = 0;
        this.o.onOnline(true);
        this.o.onReady(Array.isArray(msg.ice) ? (msg.ice as IceServer[]) : []);
      } else if (msg.t === "ice-servers") {
        if (Array.isArray(msg.ice)) this.o.onIce(msg.ice as IceServer[]);
      } else if (msg.t === "ended") {
        this.fatal(String(msg.reason ?? "ended"));
      } else if (msg.t !== "error") {
        this.o.onMessage(msg);
      }
    });

    ws.addEventListener("close", (ev) => {
      window.clearInterval(this.pingTimer);
      window.clearInterval(this.refreshTimer);
      this.o.onOnline(false);
      if (this.closed) return;
      if (ev.code === CLOSE.ENDED) return this.fatal(ev.reason || "ended");
      if (ev.code === CLOSE.DENIED) return this.fatal(ev.reason || "denied");
      if (ev.code === CLOSE.BUSY) return this.fatal("busy");
      if (ev.code === CLOSE.REPLACED) return this.fatal("replaced");
      if (ev.code === CLOSE.NOT_FOUND && !this.everReady) return this.fatal("not_found");
      // Network drop (or sharer briefly offline): retry with backoff.
      this.attempts++;
      if (this.o.role === "viewer" && this.attempts > 40) return this.fatal("not_found");
      const delay = Math.min(15_000, 500 * 2 ** Math.min(this.attempts, 5));
      window.setTimeout(() => this.connect(), delay);
    });
  }

  send(msg: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close(): void {
    this.closed = true;
    window.clearInterval(this.pingTimer);
    window.clearInterval(this.refreshTimer);
    try {
      this.ws?.close(1000);
    } catch {
      /* ignore */
    }
  }

  private fatal(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    window.clearInterval(this.pingTimer);
    window.clearInterval(this.refreshTimer);
    this.o.onFatal(reason);
  }
}
