'use strict';
// Downloads the current EasyList, EasyPrivacy and uBlock Origin lists and
// compiles them into src/filters/engine.bin, which ships inside the app.
const fs = require('node:fs');
const path = require('node:path');
const { FiltersEngine, fetchLists, fetchResources, adsAndTrackingLists } = require('@ghostery/adblocker');

// The library accepts any response, so an error page would end up in the lists.
async function get(url) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (res && res.ok) return res;
    if (i === 5) throw new Error(`Couldn’t download ${url}`);
    await new Promise((r) => setTimeout(r, 400 * 2 ** i));
  }
}

async function main() {
  const [lists, resources] = await Promise.all([fetchLists(get, adsAndTrackingLists), fetchResources(get)]);
  const engine = FiltersEngine.parse(lists.join('\n'), { enableCompression: true });
  engine.updateResources(resources, String(resources.length));
  const { networkFilters, cosmeticFilters } = engine.getFilters();
  if (networkFilters.length < 20000) throw new Error('The filter lists look incomplete; keeping the old ones.');
  const out = path.join(__dirname, '..', 'src', 'filters', 'engine.bin');
  fs.writeFileSync(out, engine.serialize());
  console.log(`${networkFilters.length} blocking rules, ${cosmeticFilters.length} hiding rules, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
}
main().catch((err) => { console.error(err.message); process.exit(1); });
