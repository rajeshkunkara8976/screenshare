import { expect, test, type Browser, type Page } from "@playwright/test";

// Headless Chromium has no real screen to pick, so the sharer page gets an animated canvas as
// its "screen". Everything else (signaling, crypto, WebRTC, approval flow) is the real code.
const FAKE_SCREEN = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext("2d")!;
  let i = 0;
  setInterval(() => {
    ctx.fillStyle = `hsl(${(i += 7) % 360} 70% 50%)`;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = "#fff";
    ctx.font = "48px sans-serif";
    ctx.fillText(String(i), 40, 200);
  }, 50);
  navigator.mediaDevices.getDisplayMedia = async (c?: DisplayMediaStreamOptions) => {
    (window as any).__displayMediaArgs = c;
    return canvas.captureStream(20);
  };
};

// Records everything a page does with WebRTC so tests can assert view-only behaviour.
const SPY = () => {
  const w = window as any;
  w.__spy = { dataChannels: 0, addTrack: 0, offers: [] as string[], answers: [] as string[], getUserMedia: 0 };
  const P = RTCPeerConnection.prototype;
  const cdc = P.createDataChannel;
  P.createDataChannel = function (...a: any[]) { w.__spy.dataChannels++; return (cdc as any).apply(this, a); };
  const at = P.addTrack;
  P.addTrack = function (...a: any[]) { w.__spy.addTrack++; return (at as any).apply(this, a); };
  const sld = P.setLocalDescription;
  P.setLocalDescription = function (d: any) { if (d?.sdp) (d.type === "offer" ? w.__spy.offers : w.__spy.answers).push(d.sdp); return (sld as any).call(this, d); };
  const gum = navigator.mediaDevices.getUserMedia?.bind(navigator.mediaDevices);
  if (gum) navigator.mediaDevices.getUserMedia = (...a: any[]) => { w.__spy.getUserMedia++; return (gum as any)(...a); };
};

async function newPage(browser: Browser, fakeScreen: boolean): Promise<Page> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript(SPY);
  if (fakeScreen) await page.addInitScript(FAKE_SCREEN);
  return page;
}

async function startSharing(sharer: Page): Promise<string> {
  await sharer.goto("/share");
  await sharer.click("#start-btn");
  await expect(sharer.locator("#code")).toHaveAttribute("data-raw", /^[0-9A-Z]{12}$/);
  return (await sharer.locator("#code").getAttribute("data-raw"))!;
}

async function viewerJoin(viewer: Page, code: string): Promise<void> {
  await viewer.goto("/watch");
  await viewer.fill("#code-input", code);
  await viewer.click("#join-btn");
}

test("viewer sees the shared screen, view-only, after the sharer approves", async ({ browser }) => {
  const sharer = await newPage(browser, true);
  const viewer = await newPage(browser, false);
  const code = await startSharing(sharer);

  await viewerJoin(viewer, code);
  await expect(sharer.locator("#approval")).toBeVisible();
  await sharer.click("#allow-btn");

  await expect(viewer.locator("#status")).toContainText("Connected", { timeout: 20_000 });
  // Real frames are flowing and advancing.
  await expect
    .poll(() => viewer.evaluate(() => (document.getElementById("video") as HTMLVideoElement).videoWidth), { timeout: 15_000 })
    .toBeGreaterThan(0);
  const t1 = await viewer.evaluate(() => (document.getElementById("video") as HTMLVideoElement).currentTime);
  await viewer.waitForTimeout(1200);
  const t2 = await viewer.evaluate(() => (document.getElementById("video") as HTMLVideoElement).currentTime);
  expect(t2).toBeGreaterThan(t1);

  // View-only guarantees, observed on the wire.
  const v = await viewer.evaluate(() => (window as any).__spy);
  const s = await sharer.evaluate(() => (window as any).__spy);
  expect(v.dataChannels + s.dataChannels).toBe(0);
  expect(v.addTrack).toBe(0); // viewer never sends any media
  expect(v.getUserMedia + s.getUserMedia).toBe(0); // no camera / mic anywhere
  for (const sdp of [...s.offers, ...v.answers] as string[]) {
    expect(sdp).not.toMatch(/m=audio/);
    expect(sdp).not.toMatch(/m=application/);
  }
  expect(v.answers[0]).toMatch(/a=recvonly/);
  expect(s.offers[0]).toMatch(/a=sendonly/);
  const args = await sharer.evaluate(() => (window as any).__displayMediaArgs);
  expect(args.audio).toBe(false);
  expect(await viewer.evaluate(() => (document.getElementById("video") as HTMLVideoElement).srcObject !== null)).toBe(true);
  const viewerTracks = await viewer.evaluate(() => (document.getElementById("video") as any).srcObject.getTracks().map((t: MediaStreamTrack) => t.kind));
  expect(viewerTracks).toEqual(["video"]);

  // Stopping on the sharer's side ends the viewer's session.
  await sharer.click("#stop-btn");
  await expect(viewer.locator("#ended-view")).toBeVisible({ timeout: 10_000 });
  await expect(viewer.locator("#ended-reason")).toContainText("sharer");
});

test("every session gets a different code, and an old code stops working", async ({ browser }) => {
  const a = await newPage(browser, true);
  const b = await newPage(browser, true);
  const codeA = await startSharing(a);
  const codeB = await startSharing(b);
  expect(codeA).not.toBe(codeB);

  await a.click("#stop-btn");
  const viewer = await newPage(browser, false);
  await viewerJoin(viewer, codeA);
  await expect(viewer.locator("#ended-reason")).toContainText("isn't active", { timeout: 10_000 });
});

test("a wrong code is rejected", async ({ browser }) => {
  const viewer = await newPage(browser, false);
  await viewerJoin(viewer, "ABCD-EFGH-JKMN");
  await expect(viewer.locator("#ended-reason")).toContainText("isn't active", { timeout: 10_000 });
});

test("sharer can deny a viewer", async ({ browser }) => {
  const sharer = await newPage(browser, true);
  const viewer = await newPage(browser, false);
  const code = await startSharing(sharer);
  await viewerJoin(viewer, code);
  await sharer.click("#deny-btn");
  await expect(viewer.locator("#ended-reason")).toContainText("didn't allow", { timeout: 10_000 });
});

test("only one viewer at a time", async ({ browser }) => {
  const sharer = await newPage(browser, true);
  const v1 = await newPage(browser, false);
  const v2 = await newPage(browser, false);
  const code = await startSharing(sharer);
  await viewerJoin(v1, code);
  await sharer.click("#allow-btn");
  await expect(v1.locator("#status")).toContainText("Connected", { timeout: 20_000 });
  await viewerJoin(v2, code);
  await expect(v2.locator("#ended-reason")).toContainText("already watching", { timeout: 10_000 });
});

test("someone who knows the room id but not the code never reaches the approval prompt", async ({ browser }) => {
  const sharer = await newPage(browser, true);
  const attacker = await newPage(browser, false);
  const code = await startSharing(sharer);
  // Generous assumption: the attacker learned the room id (e.g. a server insider) but not the code.
  await attacker.goto("/watch");
  // Derive the room id (the test uses the code only for that); the forged join below carries no valid MAC.
  const result = await attacker.evaluate(async (c) => {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey("raw", enc.encode(c), "PBKDF2", false, ["deriveBits"]);
    const master = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("screenshare/v1/salt"), iterations: 200000 }, base, 256);
    const hk = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("screenshare/v1/room-id") }, hk, 128);
    const roomId = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
    return await new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://${location.host}/ws/${roomId}`);
      ws.onopen = () => {
        ws.send(JSON.stringify({ t: "hello", role: "viewer" }));
        ws.send(JSON.stringify({ t: "join", vn: "x".repeat(24), mac: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }));
      };
      ws.onclose = (e) => resolve(`closed:${e.code}`);
      setTimeout(() => resolve("still-open"), 4000);
    });
  }, code);
  expect(result).toBe("closed:4003"); // sharer denied the forged join
  await expect(sharer.locator("#approval")).toBeHidden();
});

test("pages load with no console errors or CSP violations", async ({ browser }) => {
  for (const path of ["/", "/share", "/watch"]) {
    const page = await newPage(browser, true);
    const problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(String(e)));
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    expect(problems, path).toEqual([]);
  }
});

test("security headers are present and the viewer page cannot capture the screen", async ({ request }) => {
  const watch = await request.get("/watch/");
  expect(watch.headers()["permissions-policy"]).toContain("display-capture=()");
  expect(watch.headers()["permissions-policy"]).toContain("camera=()");
  expect(watch.headers()["permissions-policy"]).toContain("microphone=()");
  expect(watch.headers()["content-security-policy"]).toContain("script-src 'self'");
  expect(watch.headers()["x-frame-options"]).toBe("DENY");
  const share = await request.get("/share/");
  expect(share.headers()["permissions-policy"]).toContain("display-capture=(self)");
  expect(share.headers()["permissions-policy"]).toContain("camera=()");
});
