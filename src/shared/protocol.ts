// Wire protocol between browsers and the Room Durable Object.
// The server relays peer messages verbatim and cannot forge them (they carry HMACs).

export const MAX_MESSAGE_CHARS = 32_000;

/** Types a viewer may send (relayed to the sharer). */
export const VIEWER_TO_SHARER = ["join", "answer", "ice", "bye"] as const;
/** Types the sharer may send (relayed to the viewer). */
export const SHARER_TO_VIEWER = ["offer", "ice", "deny", "bye"] as const;

export const CLOSE = {
  BAD_REQUEST: 4000,
  REPLACED: 4001,
  DENIED: 4003,
  NOT_FOUND: 4004,
  BUSY: 4005,
  ENDED: 4010,
} as const;

/** Auto-answered by the Durable Object without waking it (keeps connections alive cheaply). */
export const PING = "ping";
export const PONG = "pong";

// Timings (ms)
export const JOIN_WINDOW_MS = 15 * 60 * 1000; // a fresh code expires if nobody ever joins
export const SHARER_GRACE_MS = 2 * 60 * 1000; // sharer may drop and reconnect within this
export const ICE_REFRESH_MS = 6 * 60 * 60 * 1000; // TURN credentials are valid 24h; refresh early
