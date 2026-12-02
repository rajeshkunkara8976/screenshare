import type { IceEnv } from "./ice";
import type { Room } from "./room";

export interface Env extends IceEnv {
  ROOM: DurableObjectNamespace<Room>;
  WS_LIMITER?: RateLimit; // optional: absent in some local setups
}
