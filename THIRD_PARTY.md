# Third-party material

Anom's own code and icon are under the [PolyForm Noncommercial License](LICENSE.md). The material below belongs to other people and stays under its own terms. The noncommercial license does not apply to it or limit the rights those terms give you.

## Ad-blocking rules

`src/filters/engine.bin` is a compiled, unmodified set of these public lists. `scripts/filters.js` downloads the readable originals (through [Ghostery's mirror](https://github.com/ghostery/adblocker/tree/master/packages/adblocker/assets)) and builds the file again.

| Rules | Terms |
| --- | --- |
| [EasyList and EasyPrivacy](https://easylist.to), by The EasyList authors | [GPL 3.0 or later, or CC BY-SA 3.0 or later](https://easylist.to/pages/licence.html) |
| [uBlock Origin filters](https://github.com/uBlockOrigin/uAssets) and [resources](https://github.com/gorhill/uBlock) | [GPL 3.0](LICENSES/GPL-3.0.txt) |
| [Peter Lowe's blocklist](https://pgl.yoyo.org/adservers/) | [Its own license](https://pgl.yoyo.org/license/) |

## Libraries

Installed by `npm install` and not stored in this repository.

| Library | License |
| --- | --- |
| [Electron](https://github.com/electron/electron), including Chromium | MIT, with Chromium's own notices |
| [@ghostery/adblocker](https://github.com/ghostery/adblocker) | MPL 2.0 |
| [tldts-experimental](https://github.com/remusao/tldts) | MIT |

Cloudflare and WARP are trademarks of Cloudflare, Inc. Anom is an independent project and is not affiliated with Cloudflare, Google, Apple or the projects above.
