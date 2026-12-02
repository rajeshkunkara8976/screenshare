# Screenshare

Private, **view-only** screen sharing in the browser. No install, no accounts, a new one-time code for every session. Runs entirely on Cloudflare's free tier.

```
Sharer's browser ── end-to-end encrypted video (WebRTC, peer-to-peer) ──► Viewer's browser
       │                                                                        │
       └──────── tiny signaling messages (WebSocket) via a Durable Object ──────┘
                 (+ Cloudflare TURN relay only when a firewall blocks a direct link)
```

## Using it

1. **Sharer** opens `/share`, clicks **Start sharing**, picks a screen/window in the browser's own picker, and gets a code like `K7QX-M2PD-9WTF`.
2. **Viewer** opens `/watch`, enters the code (or opens the shared link), and waits.
3. Sharer sees "Someone wants to watch" and clicks **Allow**. The viewer's video starts.

The session has **no time limit**: it lasts while the sharer's tab stays open. The code stops working the moment the sharer stops. A code nobody uses expires after 15 minutes.

## Security model

| Property | How |
|---|---|
| Viewer can't control anything | Browsers have no remote-input API. The viewer connection is receive-only (`a=recvonly`), no data channel exists, and both sides reject any SDP with more than one one-way video section. |
| No camera / mic / audio | `getDisplayMedia({audio:false})`; `getUserMedia` is never called; `Permissions-Policy` blocks camera and mic on every page; the build fails if the viewer bundle contains any capture API. |
| New unique code every session | 60 bits from `crypto.getRandomValues`, generated in the browser. |
| Server never learns the code | The code is stretched (PBKDF2, 200k iterations) into a room id and a separate HMAC key. Only the room id reaches the server. |
| Malicious/compromised server can't MITM | Every offer, answer and ICE candidate carries an HMAC made with the code-derived key; the DTLS fingerprint inside the SDP is therefore authenticated end to end. Replays are rejected (offer generation numbers, ICE counters, single-use join nonces). |
| Brute-force resistance | Per-IP rate limit on new connections (20/min), identical "not found" for unknown and offline sessions, one viewer slot, sharer approval for every viewer, 60-bit code. |
| Room hijack protection | The sharer holds a random token (only its hash is stored); only the token holder can reclaim the room after a reconnect. |
| Transport & browser hardening | HTTPS/WSS only (Cloudflare), HSTS, strict CSP (`script-src 'self'`, no third-party code), `X-Frame-Options: DENY`, no cookies, no analytics, WebSocket `Origin` check. The viewer page additionally forbids `display-capture`. |
| Nothing persisted | Only a hash of the sharer token and timestamps live in the Durable Object, wiped when the session ends. No logs of codes or video. |

## Local development

```bash
npm install
npm run dev          # http://localhost:8787  (STUN only unless you create .dev.vars, see below)
npm test             # unit tests (codes, crypto, SDP validation)
npm run typecheck
npm run test:e2e     # real Chromium: sharer + viewer through the full flow
```

Screen capture needs HTTPS or `localhost`, so test on `localhost`. To test with two devices, deploy (below).

## Deploy to Cloudflare (free plan)

You need a free Cloudflare account. Nothing here costs money within the limits below.

1. **Log in:** `npx wrangler login`
2. **(Optional) Add a TURN relay.** Skip this if you like: the app works without it for most connections (direct peer-to-peer); a relay only helps when a firewall blocks the direct path (~10-20% of cases). Two options:
   - **Metered Open Relay** (free, 20 GB/month): sign up at metered.ca, create an app, and note your app name (the `<app>` in `https://<app>.metered.live`) and your API key. Check at signup whether a card is requested.
   - **Cloudflare Realtime TURN** (1,000 GB/month free, but Cloudflare asks for a payment method): Realtime → TURN Server → Create; copy the Key ID and token.
3. **Store the credentials as secrets** (never in files or git; each command prompts you to paste the value):
   ```bash
   # Metered
   npx wrangler secret put METERED_APP
   npx wrangler secret put METERED_API_KEY
   # or Cloudflare
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_API_TOKEN
   ```
   (Run step 4 first if you haven't deployed yet.)
4. **Deploy:** `npm run deploy` → you get `https://screenshare.<your-subdomain>.workers.dev`
5. *(Optional)* Add a custom domain in the dashboard (Workers → your worker → Settings → Domains & Routes).

For local TURN testing, create `.dev.vars` with the same variable names (it is git-ignored).

### Free-tier limits to know

- Workers + Durable Objects: 100,000 requests/day each. A session uses a handful of requests plus one tiny keep-alive every 25 s (billed at 20:1), so a day of continuous sessions fits comfortably. Idle connected sessions hibernate and cost ~nothing.
- TURN (optional): Metered 20 GB/month free, or Cloudflare 1,000 GB/month; only used when a direct connection is impossible (~10–20% of connections).
- Video itself never touches your Worker, so bandwidth is not a concern.

## Limitations (by design of the web platform)

- The sharer must click Share and pick the screen each session, and the browser shows its own "sharing" indicator. This can't be bypassed, so this is consent-based sharing, not covert monitoring.
- Phones/tablets can watch but can't share a screen (mobile browsers don't support it).
- A session ends if the sharer closes the tab, shuts down, or stays offline for more than 2 minutes. Brief network drops reconnect automatically.
- Viewers see exactly what the sharer selected. Tell the sharer to pick a single window if the full screen is too much.
