# Anom

A disposable Chromium browser for macOS. Every time you open it, open a tab or refresh, the old identity is erased and you get a new made-up device and a new Cloudflare WARP address.

## Run

You need a Mac, [Node.js](https://nodejs.org) and the [Cloudflare WARP](https://one.one.one.one) app.

    git clone https://github.com/sztephen/Anom.git
    cd Anom
    npm install
    npm start          # run from source
    npm run build      # make dist/Anom-darwin-arm64/Anom.app
    npm run filters    # download the latest ad-blocking lists, then build again
    npm test           # unit and masking tests (no WARP needed)
    npx electron test/live.js   # end-to-end test through real WARP (briefly uses your real address)

The Cloudflare WARP app must be installed and opened once.

## How it works

| File | Job |
| --- | --- |
| `src/warp.js` | Switches WARP to local-proxy mode, rotates its keys until the address changes, restores your settings on quit |
| `src/identity.js` | One in-memory session per identity, proxy lock, headers, permissions |
| `src/persona.js` | Invents a Mac whose model, chip, screen, clock, camera and microphone all agree |
| `src/blocker.js` | Ad and tracker blocking (EasyList, EasyPrivacy and uBlock Origin lists, Ghostery's engine) |
| `src/mask.js` | Runs in every page, frame and worker to hide the real device |
| `src/switches.js` | Chromium switches: no local DNS, no caches, no WebRTC leaks |
| `src/scratch.js` | Temporary profile folder, deleted on exit and after crashes |
| `src/main.js`, `src/ui/` | Window, tabs and toolbar |

Typing another site's address also switches to a new identity, without waiting for a new WARP address. Third-party cookies are blocked and tracking IDs such as `utm_source` and `fbclid` are removed from links.

## Choosing what to hide

Click the mask at the top right (Cmd+I). Each switch covers one site in one tab, and everything is hidden again when you leave that site.

| Switch | When it's off, the site sees |
| --- | --- |
| Address | Your real IP address. Anything embedded in the page sees it too, and your internet provider can see the site's name. Anom asks first and shows a warning strip the whole time. |
| Device | Your real Mac's chip, cores, memory, screen, macOS version and battery |
| Camera and mic names | Their real names, if you allow them |
| Time zone | Your real one |
| Graphics and sound traces | Unaltered canvas, WebGL and audio output |

Sites that refuse VPNs only work with Address off. The real address uses a small local proxy (`src/direct.js`) that exists only while a tab needs it, opens only the chosen site, and refuses this Mac and the home network.

## Bot checks

Anom doesn't solve or trick "verify you are human" pages. When it notices Cloudflare's, it offers to show that site your real device so you can pass the check yourself. If the check still doesn't pass, it offers the real address. While a tab is being checked or shows something real through WARP, opening a new tab keeps the current WARP address, because a change would cancel the check.

## Camera and microphone

Sites have to ask. If you allow one, it gets your real picture or sound under a made-up device name and ID that match the disguise. With that switch off, it sees the real names. Anom always uses the devices macOS has set as default.

If WARP drops, pages fail to load. There is no automatic fallback to your real address.

## Limits

- WARP hides your address from sites, but it is not Tor. Cloudflare can see your real address, and exits stay near you.
- Cloudflare has a small pool of exits per region, so addresses repeat over time.
- All tabs share one WARP tunnel. A refresh or new tab changes the address for every open tab.
- Every disguise is a Mac, because fonts, text rendering and the TLS handshake can't be changed and would contradict anything else.
- Many people share WARP addresses, so some sites check or block them whatever the browser does.
- The ad-blocking lists are the ones from the last build.
- Following links keeps the identity, otherwise sites would break. A page that reloads itself keeps it too.
- Signing in to an account identifies you, whatever the disguise.
- Downloads you save, and anything you copy, stay on your Mac.

## License

You can read, use, change and share Anom for any noncommercial purpose, under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial use isn't allowed. The bundled ad-blocking rules belong to their authors and have [their own terms](THIRD_PARTY.md).
