import { formatCode, generateCode } from "../shared/code";
import { deriveKeys, mac, randomToken, verifyMac, type SessionKeys } from "../shared/crypto";
import { isValidAnswer } from "../shared/sdp";
import { $, copyText, show } from "./dom";
import { Signaling, type IceServer, type SignalMessage } from "./signaling";

// ---- UI ------------------------------------------------------------------------------------
const startView = $("start-view");
const liveView = $("live-view");
const endedView = $("ended-view");
const startBtn = $<HTMLButtonElement>("start-btn");
const startError = $("start-error");
const codeEl = $("code");
const statusEl = $("status");
const viewerEl = $("viewer-state");
const approval = $("approval");
const allowBtn = $<HTMLButtonElement>("allow-btn");
const denyBtn = $<HTMLButtonElement>("deny-btn");
const kickBtn = $<HTMLButtonElement>("kick-btn");
const stopBtn = $<HTMLButtonElement>("stop-btn");
const copyCodeBtn = $<HTMLButtonElement>("copy-code");
const copyLinkBtn = $<HTMLButtonElement>("copy-link");
const endedReason = $("ended-reason");

// ---- State ---------------------------------------------------------------------------------
let stream: MediaStream | null = null;
let track: MediaStreamTrack | null = null;
let keys: SessionKeys | null = null;
let signaling: Signaling | null = null;
let iceServers: IceServer[] = [];
let pc: RTCPeerConnection | null = null;
let wakeLock: WakeLockSentinel | null = null;
let ended = false;

let approvedVn: string | null = null; // the viewer connection we have approved
let pendingVn: string | null = null; // waiting for the user's Allow/Deny
const seenVn = new Set<string>(); // replay protection for join requests
let gen = 0; // offer generation, bumps on every (re)offer
let iceOut = 0;
let iceIn = { gen: 0, n: 0 };
let pendingCandidates: RTCIceCandidateInit[] = [];
let remoteSet = false;
let restartTimer = 0;

const endReasons: Record<string, string> = {
  stopped: "You stopped sharing.",
  browser_stop: "Screen sharing was stopped from the browser.",
  expired: "Nobody joined in time, so the code expired. Start again to get a new code.",
  replaced: "This session was opened in another tab.",
  not_owner: "This session can no longer be resumed.",
  sharer_gone: "The session ended.",
};

startBtn.addEventListener("click", () => void start());
stopBtn.addEventListener("click", () => end("stopped"));
kickBtn.addEventListener("click", () => disconnectViewer());
allowBtn.addEventListener("click", () => void decide(true));
denyBtn.addEventListener("click", () => void decide(false));
copyCodeBtn.addEventListener("click", async () => flash(copyCodeBtn, await copyText(codeEl.dataset.raw ?? "")));
copyLinkBtn.addEventListener("click", async () =>
  flash(copyLinkBtn, await copyText(`${location.origin}/watch#${codeEl.dataset.raw ?? ""}`)),
);
$("restart-btn").addEventListener("click", () => location.reload());

function flash(btn: HTMLButtonElement, ok: boolean): void {
  const old = btn.textContent;
  btn.textContent = ok ? "Copied" : "Copy failed";
  window.setTimeout(() => (btn.textContent = old), 1500);
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

// ---- Start ---------------------------------------------------------------------------------
async function start(): Promise<void> {
  startError.textContent = "";
  if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) {
    startError.textContent = "This browser can't share a screen. Use a recent Chrome, Edge, Firefox or Safari on a computer.";
    return;
  }
  startBtn.disabled = true;
  try {
    // Screen only: no audio, never camera/microphone. The browser shows its own picker.
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 30 } }, audio: false });
  } catch {
    startError.textContent = "Screen selection was cancelled. Click “Start sharing” and pick a screen or window.";
    startBtn.disabled = false;
    return;
  }
  for (const a of stream.getAudioTracks()) {
    a.stop();
    stream.removeTrack(a);
  }
  track = stream.getVideoTracks()[0] ?? null;
  if (!track) {
    startError.textContent = "No video was shared.";
    startBtn.disabled = false;
    return;
  }
  track.contentHint = "detail"; // keep text crisp
  track.addEventListener("ended", () => end("browser_stop"));

  const code = generateCode(); // new, unique, unpredictable code for every session
  keys = await deriveKeys(code);
  codeEl.textContent = formatCode(code);
  codeEl.dataset.raw = code;

  show(startView, false);
  show(liveView, true);
  setStatus("Connecting…");
  viewerEl.textContent = "Waiting for someone to enter the code.";
  void keepAwake();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void keepAwake();
  });

  const token = randomToken(32);
  signaling = new Signaling({
    roomId: keys.roomId,
    role: "sharer",
    token,
    onReady: (ice) => {
      iceServers = ice;
      setStatus("Sharing. Give the code to the person who should watch.");
    },
    onIce: (ice) => {
      iceServers = ice;
      pc?.setConfiguration({ ...pc.getConfiguration(), iceServers: ice });
    },
    onOnline: (online) => {
      if (!online && !ended) setStatus("Connection lost, reconnecting… (your screen is not visible to anyone while offline)");
    },
    onMessage: (m) => void onMessage(m),
    onFatal: (reason) => end(reason),
  });
  signaling.connect();
}

async function keepAwake(): Promise<void> {
  try {
    if (!ended && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen"); // stop the computer sleeping mid-session
      wakeLock.addEventListener("release", () => (wakeLock = null));
    }
  } catch {
    /* not available or denied: the session still works */
  }
}

// ---- Signaling messages --------------------------------------------------------------------
async function onMessage(m: SignalMessage): Promise<void> {
  if (!keys || ended) return;
  const roomId = keys.roomId;

  if (m.t === "peer") {
    if (m.state === "gone") {
      closePc();
      pendingVn = null;
      show(approval, false);
      viewerEl.textContent = "The viewer disconnected. Waiting for someone to enter the code.";
    }
    return;
  }

  if (m.t === "join") {
    const vn = m.vn;
    if (typeof vn !== "string" || vn.length < 16 || vn.length > 64) return;
    // Proves the joiner knows the code; the server cannot fake this.
    if (!(await verifyMac(keys.macKey, m.mac, "join", roomId, vn))) {
      signaling?.send({ t: "deny" });
      return;
    }
    if (vn === approvedVn) return void startConnection(vn); // same viewer reconnecting
    if (seenVn.has(vn) || pendingVn) {
      signaling?.send({ t: "deny" });
      return;
    }
    seenVn.add(vn);
    pendingVn = vn;
    show(approval, true);
    viewerEl.textContent = "Someone entered your code and wants to watch.";
    allowBtn.focus();
    return;
  }

  if (m.t === "answer") {
    if (!approvedVn || !pc || m.gen !== gen || typeof m.sdp !== "string") return;
    if (!(await verifyMac(keys.macKey, m.mac, "answer", roomId, approvedVn, gen, m.sdp))) return;
    if (!isValidAnswer(m.sdp)) return;
    if (pc.signalingState !== "have-local-offer") return;
    await pc.setRemoteDescription({ type: "answer", sdp: m.sdp });
    remoteSet = true;
    for (const c of pendingCandidates.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
    return;
  }

  if (m.t === "ice") {
    if (!approvedVn || !pc || m.from !== "v" || m.gen !== gen || typeof m.n !== "number" || typeof m.c !== "string") return;
    if (!(await verifyMac(keys.macKey, m.mac, "ice", "v", roomId, approvedVn, gen, m.n, m.c))) return;
    if (iceIn.gen !== gen) iceIn = { gen, n: 0 };
    if (m.n <= iceIn.n) return; // replay / reorder protection
    iceIn.n = m.n;
    let cand: RTCIceCandidateInit;
    try {
      cand = JSON.parse(m.c) as RTCIceCandidateInit;
    } catch {
      return;
    }
    if (remoteSet) await pc.addIceCandidate(cand).catch(() => undefined);
    else pendingCandidates.push(cand);
    return;
  }

  if (m.t === "bye") {
    closePc();
    approvedVn = null;
    viewerEl.textContent = "The viewer left. Waiting for someone to enter the code.";
  }
}

async function decide(allow: boolean): Promise<void> {
  const vn = pendingVn;
  pendingVn = null;
  show(approval, false);
  if (!vn) return;
  if (!allow) {
    signaling?.send({ t: "deny" });
    viewerEl.textContent = "You declined. Waiting for someone to enter the code.";
    return;
  }
  approvedVn = vn;
  await startConnection(vn);
}

function disconnectViewer(): void {
  signaling?.send({ t: "deny" });
  closePc();
  approvedVn = null;
  viewerEl.textContent = "Viewer removed. Waiting for someone to enter the code.";
  show(kickBtn, false);
}

// ---- WebRTC --------------------------------------------------------------------------------
function closePc(): void {
  window.clearTimeout(restartTimer);
  if (pc) {
    pc.onicecandidate = null;
    pc.onconnectionstatechange = null;
    pc.close();
  }
  pc = null;
  remoteSet = false;
  pendingCandidates = [];
  show(kickBtn, false);
}

async function startConnection(vn: string): Promise<void> {
  if (!track || !stream || !keys) return;
  closePc();
  const connection = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
  pc = connection;
  // One-way video only: the sender can send, never receive; no data channel is ever created.
  const tr = connection.addTransceiver(track, { direction: "sendonly", streams: [stream] });
  try {
    const p = tr.sender.getParameters();
    if (p.encodings[0]) p.encodings[0].maxBitrate = 6_000_000;
    p.degradationPreference = "maintain-resolution";
    await tr.sender.setParameters(p);
  } catch {
    /* optional tuning */
  }

  connection.onicecandidate = (e) => {
    if (e.candidate && pc === connection) void sendIce(vn, e.candidate);
  };
  connection.onconnectionstatechange = () => {
    if (pc !== connection) return;
    const s = connection.connectionState;
    window.clearTimeout(restartTimer);
    if (s === "connected") {
      viewerEl.textContent = "A viewer is watching your screen (view-only).";
      show(kickBtn, true);
    } else if (s === "connecting") {
      viewerEl.textContent = "Connecting to the viewer…";
    } else if (s === "disconnected") {
      viewerEl.textContent = "Connection interrupted, trying to recover…";
      restartTimer = window.setTimeout(() => void offer(vn, true), 4000);
    } else if (s === "failed") {
      viewerEl.textContent = "Connection failed, retrying…";
      void offer(vn, true);
    }
  };
  await offer(vn, false);
}

async function offer(vn: string, iceRestart: boolean): Promise<void> {
  const connection = pc;
  if (!connection || !keys) return;
  gen++;
  iceOut = 0;
  remoteSet = false;
  pendingCandidates = [];
  const o = await connection.createOffer({ iceRestart });
  await connection.setLocalDescription(o);
  const sdp = o.sdp ?? "";
  const tag = await mac(keys.macKey, "offer", keys.roomId, vn, gen, sdp);
  signaling?.send({ t: "offer", vn, gen, sdp, mac: tag });
}

async function sendIce(vn: string, c: RTCIceCandidate): Promise<void> {
  if (!keys) return;
  const cj = JSON.stringify(c.toJSON());
  const n = ++iceOut;
  const g = gen;
  const tag = await mac(keys.macKey, "ice", "s", keys.roomId, vn, g, n, cj);
  signaling?.send({ t: "ice", from: "s", vn, gen: g, n, c: cj, mac: tag });
}

// ---- End -----------------------------------------------------------------------------------
function end(reason: string): void {
  if (ended) return;
  ended = true;
  signaling?.send({ t: "bye" });
  signaling?.close();
  closePc();
  track?.stop();
  stream?.getTracks().forEach((t) => t.stop());
  void wakeLock?.release().catch(() => undefined);
  show(startView, false);
  show(liveView, false);
  show(approval, false);
  show(endedView, true);
  endedReason.textContent = endReasons[reason] ?? "The session ended.";
}
