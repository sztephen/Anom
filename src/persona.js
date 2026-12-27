'use strict';
// Invents a Mac that could really exist. Every detail has to agree with every
// other and with what can't be faked (fonts, engine, exit address): one
// contradiction makes a visitor stand out more than having no disguise.
const crypto = require('node:crypto');

const int = (min, max) => crypto.randomInt(min, max + 1);
const pick = (list) => list[crypto.randomInt(list.length)];

const AIR = { mic: 'MacBook Air Microphone (Built-in)', speaker: 'MacBook Air Speakers (Built-in)' };
const PRO = { mic: 'MacBook Pro Microphone (Built-in)', speaker: 'MacBook Pro Speakers (Built-in)' };
const chip = (name, cores, memory) => ({ name, cores, memory });

const MACHINES = [
  { name: 'MacBook Air 13″', screens: [[1440, 900, 25]], chips: [chip('M1', [8], [8, 16])], ...AIR },
  { name: 'MacBook Air 13″', screens: [[1470, 956, 33], [1710, 1112, 38]], chips: [chip('M2', [8], [8, 16]), chip('M3', [8], [8, 16]), chip('M4', [10], [16])], ...AIR },
  { name: 'MacBook Air 15″', screens: [[1710, 1107, 33], [1920, 1243, 37]], chips: [chip('M2', [8], [8, 16]), chip('M3', [8], [8, 16]), chip('M4', [10], [16])], ...AIR },
  { name: 'MacBook Pro 14″', screens: [[1512, 982, 33], [1800, 1169, 39]], chips: [chip('M1 Pro', [8, 10], [16]), chip('M2 Pro', [10, 12], [16]), chip('M3 Pro', [11, 12], [16]), chip('M4 Pro', [12, 14], [16])], ...PRO },
  { name: 'MacBook Pro 16″', screens: [[1728, 1117, 33], [2056, 1329, 39]], chips: [chip('M1 Pro', [10], [16, 32]), chip('M2 Pro', [12], [16, 32]), chip('M3 Pro', [12], [16, 32]), chip('M4 Pro', [14], [16])], ...PRO },
  { name: 'iMac 24″', screens: [[2240, 1260, 25]], chips: [chip('M1', [8], [8, 16]), chip('M3', [8], [8, 16]), chip('M4', [10], [16])], mic: 'iMac Microphone (Built-in)', speaker: 'iMac Speakers (Built-in)' },
  { name: 'Mac mini', screens: [[1920, 1080, 25], [2560, 1440, 25]], chips: [chip('M1', [8], [8, 16]), chip('M2', [8], [8, 16]), chip('M4', [10], [16])], speaker: 'Mac mini Speakers (Built-in)',
    webcams: [
      ['HD Pro Webcam C920 (046d:08e5)', 'HD Pro Webcam C920 (046d:08e5)'],
      ['Logitech BRIO (046d:085e)', 'Logitech BRIO (046d:085e)'],
      ['C922 Pro Stream Webcam (046d:085c)', 'C922 Pro Stream Webcam (046d:085c)'],
    ] },
];

// The clock has to match where the exit address appears to be.
const zone = (name, codes) => codes.split(' ').map((c) => [c, name]);
const COLO_ZONES = new Map([
  ...zone('America/Los_Angeles', 'LAX SJC SFO SEA PDX SAN SMF LAS'),
  ...zone('America/Denver', 'DEN SLC ABQ BOI'),
  ...zone('America/Phoenix', 'PHX'),
  ...zone('America/Chicago', 'ORD DFW IAH MCI MSP STL AUS BNA MEM OMA OKC SAT MFE'),
  ...zone('Pacific/Honolulu', 'HNL'),
  ...zone('America/Anchorage', 'ANC'),
  ...zone('America/Vancouver', 'YVR'),
  ...zone('America/Edmonton', 'YYC'),
  ...zone('America/Winnipeg', 'YWG'),
  ...zone('America/Halifax', 'YHZ'),
  ...zone('Australia/Melbourne', 'MEL'),
  ...zone('Australia/Brisbane', 'BNE'),
  ...zone('Australia/Perth', 'PER'),
  ...zone('Australia/Adelaide', 'ADL'),
]);
const COUNTRY_ZONES = {
  US: 'America/New_York', CA: 'America/Toronto', MX: 'America/Mexico_City', BR: 'America/Sao_Paulo',
  AR: 'America/Argentina/Buenos_Aires', CL: 'America/Santiago', CO: 'America/Bogota', PE: 'America/Lima',
  GB: 'Europe/London', IE: 'Europe/Dublin', FR: 'Europe/Paris', DE: 'Europe/Berlin', ES: 'Europe/Madrid',
  IT: 'Europe/Rome', NL: 'Europe/Amsterdam', BE: 'Europe/Brussels', CH: 'Europe/Zurich', AT: 'Europe/Vienna',
  SE: 'Europe/Stockholm', NO: 'Europe/Oslo', DK: 'Europe/Copenhagen', FI: 'Europe/Helsinki', PL: 'Europe/Warsaw',
  PT: 'Europe/Lisbon', CZ: 'Europe/Prague', GR: 'Europe/Athens', RO: 'Europe/Bucharest', TR: 'Europe/Istanbul',
  UA: 'Europe/Kyiv', IL: 'Asia/Jerusalem', AE: 'Asia/Dubai', JP: 'Asia/Tokyo', KR: 'Asia/Seoul', TW: 'Asia/Taipei',
  SG: 'Asia/Singapore', HK: 'Asia/Hong_Kong', TH: 'Asia/Bangkok', ID: 'Asia/Jakarta', PH: 'Asia/Manila',
  IN: 'Asia/Kolkata', AU: 'Australia/Sydney', NZ: 'Pacific/Auckland', ZA: 'Africa/Johannesburg',
};
const zoneFor = ({ country, colo }) =>
  ((country === 'US' || country === 'CA' || country === 'AU') && COLO_ZONES.get(colo)) || COUNTRY_ZONES[country] || 'UTC';

const userAgentFor = (major) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

const base = (chromeVersion) => ({
  id: crypto.randomBytes(4).toString('hex'),
  seed: crypto.randomInt(1, 0x7fffffff),
  userAgent: userAgentFor(chromeVersion.split('.')[0]),
  acceptLanguage: 'en-US,en;q=0.9',
});

// What can be hidden separately. The address is handled by the route instead.
const PARTS = ['device', 'media', 'clock', 'traces'];
const hideAllBut = (shown) => Object.fromEntries(PARTS.map((k) => [k, !shown.has(k)]));

function createPersona({ chromeVersion, exit = {}, timezone, minScreen = [0, 0], shown = new Set() }) {
  const major = chromeVersion.split('.')[0];
  const full = `${major}.0.${chromeVersion.split('.')[2]}.${int(40, 220)}`;
  const options = MACHINES.flatMap((m) => m.screens
    .filter(([w, h]) => w >= minScreen[0] && h >= minScreen[1])
    .map((screen) => ({ m, screen })));
  // A window larger than every listed screen: a desktop with a big monitor.
  const mini = MACHINES[MACHINES.length - 1];
  const { m, screen: [width, height, menuBar] } = options.length
    ? pick(options) : { m: mini, screen: [Math.max(3840, minScreen[0]), Math.max(2160, minScreen[1]), 25] };
  const c = pick(m.chips);
  // M4 machines never ran anything older than macOS 15.
  const osVersion = pick([...(c.name.startsWith('M4') ? [] : ['14.7.1']), '15.3.2', '15.6.1', '26.1.0', '26.2.0']);
  const webcam = m.webcams && pick(m.webcams);
  // From macOS 15 the built-in camera is named after the machine.
  const camera = `${osVersion.startsWith('14') ? 'FaceTime HD' : m.name.split(/ 1| 2/)[0]} Camera (0000:0001)`;
  const brands = (v) => [
    { brand: 'Chromium', version: v },
    { brand: 'Google Chrome', version: v },
    { brand: 'Not_A Brand', version: v === major ? '24' : '24.0.0.0' },
  ];

  return {
    ...base(chromeVersion),
    hide: hideAllBut(shown),
    platform: 'MacIntel',
    metadata: {
      brands: brands(major),
      fullVersionList: brands(full),
      platform: 'macOS',
      platformVersion: osVersion,
      architecture: 'arm',
      bitness: '64',
      model: '',
      mobile: false,
      wow64: false,
    },
    locale: 'en-US',
    languages: ['en-US', 'en'],
    timezone: timezone || zoneFor(exit),
    cores: pick(c.cores),
    memory: pick(c.memory),
    gpuVendor: 'Google Inc. (Apple)',
    gpuRenderer: `ANGLE (Apple, ANGLE Metal Renderer: Apple ${c.name}, Unspecified Version)`,
    screen: { width, height, availHeight: height - menuBar, availTop: menuBar, colorDepth: 30 },
    media: webcam ? { camera: webcam[0], mic: webcam[1], speaker: m.speaker } : { camera, mic: m.mic, speaker: m.speaker },
    label: { machine: m.name, system: `macOS ${osVersion.split('.')[0]}`, chip: `Apple ${c.name}` },
  };
}

// No disguise: the session is still thrown away and still goes through WARP,
// but the site sees the browser as it is.
const createPlain = ({ chromeVersion }) => ({ ...base(chromeVersion), hide: hideAllBut(new Set(PARTS)), plain: true });

module.exports = { PARTS, createPersona, createPlain, zoneFor, userAgentFor };
