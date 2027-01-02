# Using Agent Zoo from Your Phone

Agent Zoo includes a small built-in web app so you can check on your agents, answer approvals and questions, send messages, stop a run, start new sessions in projects Agent Zoo already knows, write down a problem for a project, and see when your plan limits reset — without installing a native phone app or sending your work through any outside server.

## How it works on your home network

1. **Off by default.** Switch it on in **Settings → Together → Phone access**. Agent Zoo listens on your local network (port `47822`, or the next free port if busy). Your computer must stay awake with Agent Zoo open.
2. **One-time QR pairing.** Click **Connect a device** to create a 12-character one-time code placed after `#` in the link (so it never appears in HTTP logs). Each code expires after 10 minutes, works once, is discarded after 5 wrong guesses, and `/api/pair` is rate-limited per IP.
3. **Per-device secrets.** Pairing sets a 256-bit random secret in an `HttpOnly; SameSite=Strict` cookie. Agent Zoo stores only its SHA-256 hash, checks secrets in constant time, and lets you disconnect any device immediately from Settings.
4. **Strict limits on what the phone may do.** The phone can read open sessions, send messages, stop turns, answer pending approvals and multiple-choice questions, and start new sessions in **known projects only** (using opaque project IDs — never an arbitrary folder path). New sessions use your computer's default permission mode and can never raise a session's permission level. The phone has no file browser, terminal, helper-approval, or settings endpoints.
5. **Browser hardening.** The server enforces `Host` allowlisting (to block DNS rebinding), `Origin` / `Sec-Fetch-Site` / JSON `Content-Type` checks (to block CSRF), strict request size limits (64 KB), a CSP with no inline scripts or inline styles, and text-only DOM rendering for all agent output (safe Markdown with `http`/`https`/`mailto` links only).
6. **Installable web app & plain HTTP limits.** You can add the page to your phone's Home Screen (manifest, icons, standalone layout, safe areas, light and dark themes). Over plain `http://` on a LAN, browsers do not treat the page as a secure context, so **service workers and Web Push notifications will not run** — the app detects this and degrades quietly. Reconnection works automatically when your phone wakes from sleep.

---

## Using it away from home (with encryption)

Plain HTTP on your LAN is fine on a home Wi-Fi you trust, but **never forward port `47822` on your router**: exposing unencrypted remote control of coding agents to the public internet would leak your cookie and let attackers run commands on your machine.

If you want to reach Agent Zoo from cellular data, a café, or another network, here are the three realistic options:

| Option | What it needs | Cost | Security & trade-offs |
|---|---|---|---|
| **Tailscale + `tailscale serve`** *(Recommended)* | Install Tailscale on your computer and phone (same account). Run `tailscale serve --bg 47822`. | **Free** for personal use (up to 3 users, 100 devices). | **Best balance.** End-to-end WireGuard encryption between your devices plus a real HTTPS certificate (`*.ts.net`), so the cookie gets `Secure` and the PWA service worker works. Zero open ports on your router. Trade-off: relies on Tailscale's coordination server for key exchange, and anyone else in your tailnet can reach the pairing page (keep your tailnet private or use ACLs; pairing still requires your one-time QR code). |
| **A relay server** *(self-hosted or hosted)* | A public HTTPS server, an outbound tunnel from Agent Zoo, account auth, end-to-end encryption keys, and (optionally) a Web Push server. | **$5–$20/mo** self-hosted, or ongoing infrastructure & ops cost if hosted for all users. | **Highest risk.** A hosted relay sits in the middle of remote command execution. Without true end-to-end encryption, a compromised relay can read prompts/code and approve commands; even with E2E encryption, tunnel and auth bugs are high-severity. Worth considering only if you need zero-setup remote access for non-technical users. |
| **A native phone app** *(iOS / Android)* | Separate Swift/Kotlin or React Native codebase, store review, and **still requires Tailscale or a relay** to reach your desktop. | **High effort** + Apple ($99/yr) & Google ($25) developer accounts. | **Does not solve networking.** A native app gives nicer background push notifications on iOS and native gestures, but doesn't make remote access safer on its own. Not worth building until the web app + Tailscale hits a real limit (usually iOS push alerts). |

### Recommendation

Start with **LAN HTTP at home** and **Tailscale + `tailscale serve`** when you want encrypted access away from home (or HTTPS on your LAN so the PWA service worker and `Secure` cookies are active). You do not need to change Agent Zoo's code or open any firewall ports — Agent Zoo already accepts loopback proxy requests for `*.ts.net` with `X-Forwarded-Proto: https` while rejecting arbitrary `Host` headers.

*(Agent Zoo never installs, configures, or opens any tunnel by itself.)*
