// Defense in depth: each side refuses any SDP that contains more than a single one-way video
// section. No audio, no data channel, nothing that could carry input events.

function mediaSections(sdp: string): string[] {
  return sdp.split(/\r?\n/).filter((l) => l.startsWith("m="));
}

function directions(sdp: string): string[] {
  return sdp
    .split(/\r?\n/)
    .filter((l) => /^a=(sendonly|recvonly|sendrecv|inactive)$/.test(l))
    .map((l) => l.slice(2));
}

function check(sdp: unknown, expectedDirection: "sendonly" | "recvonly"): boolean {
  if (typeof sdp !== "string" || sdp.length > 30_000) return false;
  const m = mediaSections(sdp);
  if (m.length !== 1 || !m[0]!.startsWith("m=video ")) return false;
  const d = directions(sdp);
  return d.length === 1 && d[0] === expectedDirection;
}

/** What the viewer accepts from the sharer: one video section, sender-only. */
export const isValidOffer = (sdp: unknown) => check(sdp, "sendonly");
/** What the sharer accepts from the viewer: one video section, receiver-only. */
export const isValidAnswer = (sdp: unknown) => check(sdp, "recvonly");
