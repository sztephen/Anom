'use strict';
// Engine-wide switches. Must run before the app is ready.
const { userAgentFor } = require('./persona');

function applySwitches(app) {
  // Workers started from a page use the app-wide name, not the session's. The
  // two must match or the browser contradicts itself.
  app.userAgentFallback = userAgentFor(process.versions.chrome.split('.')[0]);
  const s = (k, v) => app.commandLine.appendSwitch(k, v);
  // No name may be resolved on this Mac; WARP's proxy does all lookups.
  s('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
  s('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
  s('disable-quic');
  s('dns-prefetch-disable');
  s('no-pings');
  s('disable-background-networking');
  s('disable-component-update');
  s('disable-domain-reliability');
  s('disable-breakpad');
  s('disable-http-cache');
  s('disable-gpu-shader-disk-cache');
  s('test-third-party-cookie-phaseout'); // Chromium's own switch for blocking third-party cookies
  s('use-mock-keychain'); // never touches the macOS keychain
  s('disable-features', 'MediaRouter,OptimizationHints');
}
module.exports = { applySwitches };
