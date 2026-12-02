import { normalizeCode } from "../shared/code";
import { deriveKeys, mac, randomToken, verifyMac, type SessionKeys } from "../shared/crypto";
import { isValidOffer } from "../shared/sdp";
import { $, show } from "./dom";
import { Signaling, type IceServer, type SignalMessage } from "./signaling";

// The viewer is receive-only by construction: this file never captures anything, never adds a
// track and never creates a data channel (enforced again by the build guards in build.mjs).

const joinView = $("join-view");
const watchView = $("watch-view");
const endedView = $("ended-view");
const form = $<HTMLFormElement>("join-form");
const codeInput = $<HTMLInputElement>("code-input");
const joinBtn = $<HTMLButtonElement>("join-btn");
const joinError = $("join-error");
const statusEl = $("status");
const video = $<HTMLVideoElement>("video");
const fullscreenBtn = $<HTMLButtonElement>("fullscreen-btn");
const leaveBtn = $<HTMLButtonElement>("leave-btn");
const endedReason = $("ended-reason");

let keys: SessionKeys | null = null;
let signaling: Signaling | null = null;
let iceServers: IceServer[] = [];
let pc: RTCPeerConnection | null = null;
let vn = "";
let lastGen = 0;
let iceOut = 0;
let iceIn = { gen: 0, n: 0 };
let pendingCandidates: RTCIceCandidateInit[] = [];
let remoteSet = false;
let done = false;

const errors: Record<string, string> = {
  not_found: "That code isn't active. Check it and try again, or ask the sharer for a new code.",
  busy: "Someone is already watching this screen.",
  denied: "The sharer didn't allow this connection.",
  expired: "That code has expired.",
  sharer_gone: "The sharer ended the session.",
  stopped: "The sharer stopped sharing.",
  left: "You left the session.",
};

// Prefill from a shared link (/watch#CODE). The fragment never reaches the server; we also
// remove it from the address bar right away.
if (location.hash.length > 1) {
  codeInput.value = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
}

codeInput.addEventListener("input", () => {
  const raw = codeInput.value.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 12);
  codeInput.value = raw.match(/.{1,4}/g)?.join("-") ?? raw;
});
form.addEventListener("submit", (e) => {
  e.preventDefault();
  void join();
});
leaveBtn.addEventListener("click", () => finish("left", true));
fullscreenBtn.addEventListener("click", () => void video.requestFullscreen?.().catch(() => undefined));
$("retry-btn").addEventListener("click", () => location.reload());

function setStatus(text: string): void {
  statusEl.textContent = text;
}

async function join(): Promise<void> {
  joinError.textContent = "";
  const code = normalizeCode(codeInput.value);
  if (!code) {
    joinError.textContent = "Enter the 12-character code (letters and numbers).";
    return;
  }
  joinBtn.disabled = true;
  keys = await deriveKeys(code);
  vn = randomToken(24);
  show(joinView, false);
  show(watchView, true);
  setStatus("Connecting…");

  signaling = new Signaling({
    roomId: keys.roomId,
    role: "viewer",
    onReady: (ice) => {
      iceServers = ice;
      void sendJoin();
      setStatus("Waiting for the sharer to approve…");
    },
    onIce: (ice) => {
      iceServers = ice;
      pc?.setConfiguration({ ...pc.getConfiguration(), iceServers: ice });
    },
    onOnline: (online) => {
      if (!online && !done) setStatus("Connection lost, reconnecting…");
    },
    onMessage: (m) => void onMessage(m),
    onFatal: (reason) => finish(reason, false),
  });
  signaling.connect();
}

async function sendJoin(): Promise<void> {
  if (!keys) return;
  signaling?.send({ t: "join", vn, mac: await mac(keys.macKey, "join", keys.roomId, vn) });
}

async function onMessage(m: SignalMessage): Promise<void> {
  if (!keys || done) return;
  const roomId = keys.roomId;

  if (m.t === "sharer-offline") {
    setStatus("The sharer lost connection. Waiting for them to come back…");
    return;
  }
  if (m.t === "sharer-online") {
    if (!pc || pc.connectionState !== "connected") {
      setStatus("The sharer is back. Reconnecting…");
      void sendJoin();
    }
    return;
  }
  if (m.t === "deny") return finish("denied", false);
  if (m.t === "bye") return finish("stopped", false);

  if (m.t === "offer") {
    if (m.vn !== vn || typeof m.gen !== "number" || typeof m.sdp !== "string") return;
    if (m.gen <= lastGen) return; // stale / replayed offer
    if (!(await verifyMac(keys.macKey, m.mac, "offer", roomId, vn, m.gen, m.sdp))) return;
    if (!isValidOffer(m.sdp)) return;
    lastGen = m.gen;
    iceOut = 0;
    remoteSet = false;
    pendingCandidates = [];
    const connection = pc ?? createPc();
    await connection.setRemoteDescription({ type: "offer", sdp: m.sdp });
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    const sdp = answer.sdp ?? "";
    const tag = await mac(keys.macKey, "answer", roomId, vn, m.gen, sdp);
    signaling?.send({ t: "answer", gen: m.gen, sdp, mac: tag });
    remoteSet = true;
    for (const c of pendingCandidates.splice(0)) await connection.addIceCandidate(c).catch(() => undefined);
    return;
  }

  if (m.t === "ice") {
    if (m.from !== "s" || m.vn !== vn || m.gen !== lastGen || typeof m.n !== "number" || typeof m.c !== "string") return;
    if (!(await verifyMac(keys.macKey, m.mac, "ice", "s", roomId, vn, m.gen, m.n, m.c))) return;
    if (iceIn.gen !== m.gen) iceIn = { gen: m.gen, n: 0 };
    if (m.n <= iceIn.n) return;
    iceIn.n = m.n;
    let cand: RTCIceCandidateInit;
    try {
      cand = JSON.parse(m.c) as RTCIceCandidateInit;
    } catch {
      return;
    }
    if (remoteSet && pc) await pc.addIceCandidate(cand).catch(() => undefined);
    else pendingCandidates.push(cand);
  }
}

function createPc(): RTCPeerConnection {
  const connection = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
  pc = connection;
  connection.ontrack = (e) => {
    video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    show(video, true);
    show(fullscreenBtn, true);
    void video.play().catch(() => undefined);
  };
  connection.onicecandidate = (e) => {
    if (!e.candidate || !keys) return;
    const cj = JSON.stringify(e.candidate.toJSON());
    const n = ++iceOut;
    const g = lastGen;
    void mac(keys.macKey, "ice", "v", keys.roomId, vn, g, n, cj).then((tag) =>
      signaling?.send({ t: "ice", from: "v", gen: g, n, c: cj, mac: tag }),
    );
  };
  connection.onconnectionstatechange = () => {
    const s = connection.connectionState;
    if (s === "connected") setStatus("Connected. You are watching a view-only stream.");
    else if (s === "connecting") setStatus("Connecting…");
    else if (s === "disconnected") setStatus("Connection interrupted, trying to recover…");
    else if (s === "failed") setStatus("Connection failed. Waiting for the sharer to retry…");
  };
  return connection;
}

function finish(reason: string, userInitiated: boolean): void {
  if (done) return;
  done = true;
  if (userInitiated) signaling?.send({ t: "bye" });
  signaling?.close();
  pc?.close();
  pc = null;
  video.srcObject = null;
  show(joinView, false);
  show(watchView, false);
  show(endedView, true);
  endedReason.textContent = errors[reason] ?? "The session ended.";
}
