'use strict';
// Runs inside every page, frame and worker before any site code. It must be
// self-contained: it is sent over the DevTools protocol as source text.
function mask(cfg) {
  const G = globalThis;
  const { hide } = cfg;
  if (typeof G.Function !== 'function') return;
  const apply = Reflect.apply;

  // Replaced functions still print as native code.
  const nativeToString = Function.prototype.toString;
  const sources = new WeakMap();
  const patch = (obj, name, handler) => {
    if (!obj) return;
    const d = Object.getOwnPropertyDescriptor(obj, name);
    if (!d || typeof d.value !== 'function') return;
    const p = new Proxy(d.value, { apply: handler });
    sources.set(p, apply(nativeToString, d.value, []));
    Object.defineProperty(obj, name, { ...d, value: p });
  };
  const getter = (obj, name, value) => {
    if (!obj) return;
    const d = Object.getOwnPropertyDescriptor(obj, name);
    if (!d || !d.get) return;
    const p = new Proxy(d.get, {
      apply(t, self, args) {
        apply(t, self, args); // keeps the native "Illegal invocation" error
        return typeof value === 'function' ? value() : value;
      },
    });
    sources.set(p, apply(nativeToString, d.get, []));
    Object.defineProperty(obj, name, { ...d, get: p });
  };
  const step = (fn) => { try { fn(); } catch { /* API missing in this scope */ } };

  step(() => patch(Function.prototype, 'toString', (t, self, args) =>
    (sources.has(self) ? sources.get(self) : apply(t, self, args))));

  const hash = (a, b) => {
    let h = Math.imul((cfg.seed ^ a) >>> 0, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
    return (h ^ (h >>> 13)) >>> 0;
  };

  // --- device -------------------------------------------------------------
  const Nav = G.Navigator || G.WorkerNavigator;
  step(() => {
    const p = Nav.prototype;
    const languages = Object.freeze([...cfg.languages]);
    if (hide.device) {
      getter(p, 'hardwareConcurrency', cfg.cores);
      getter(p, 'deviceMemory', cfg.memory);
    }
    getter(p, 'platform', cfg.platform);
    getter(p, 'language', cfg.languages[0]);
    getter(p, 'languages', () => languages);
    getter(p, 'webdriver', false);
    getter(p, 'maxTouchPoints', 0);
  });
  // These would name real hardware or outlive the page. Removing them would be
  // unusual in itself, so they stay and answer as an ordinary browser can:
  // no graphics adapter, a full battery, storage blocked.
  const refuse = () => new G.DOMException('The operation is insecure.', 'SecurityError');
  step(() => patch(G.ServiceWorkerContainer.prototype, 'register', () => Promise.reject(refuse())));
  step(() => {
    const native = G.SharedWorker;
    const p = new Proxy(native, { construct() { throw refuse(); } });
    sources.set(p, apply(nativeToString, native, []));
    Object.defineProperty(native.prototype, 'constructor', { value: p, writable: true, configurable: true });
    Object.defineProperty(G, 'SharedWorker', { value: p, writable: true, configurable: true });
  });
  if (hide.device) {
    step(() => patch(G.GPU.prototype, 'requestAdapter', () => Promise.resolve(null)));
    step(() => {
      const p = G.BatteryManager.prototype;
      getter(p, 'charging', true);
      getter(p, 'level', 1);
      getter(p, 'chargingTime', 0);
      getter(p, 'dischargingTime', Infinity);
    });
    step(() => {
      const p = G.NetworkInformation.prototype;
      getter(p, 'rtt', 50);
      getter(p, 'downlink', 10);
      getter(p, 'effectiveType', '4g');
    });
    step(() => patch(G.StorageManager.prototype, 'estimate', () =>
      Promise.resolve({ quota: 10737418240, usage: 0, usageDetails: {} })));
    step(() => patch(G.SpeechSynthesis.prototype, 'getVoices', () => []));

    // --- screen -------------------------------------------------------------
    step(() => {
      const s = cfg.screen;
      const p = G.Screen.prototype;
      getter(p, 'width', s.width);
      getter(p, 'height', s.height);
      getter(p, 'availWidth', s.width);
      getter(p, 'availHeight', s.availHeight);
      getter(p, 'availLeft', 0);
      getter(p, 'availTop', s.availTop);
      getter(p, 'colorDepth', s.colorDepth);
      getter(p, 'pixelDepth', s.colorDepth);
      getter(G, 'outerWidth', () => G.innerWidth);
      getter(G, 'outerHeight', () => G.innerHeight + 85);
      for (const n of ['screenX', 'screenLeft']) getter(G, n, 0);
      for (const n of ['screenY', 'screenTop']) getter(G, n, s.availTop);
    });
  }

  // --- canvas -------------------------------------------------------------
  // Flips the lowest bit of a seeded scatter of pixels: invisible, stable
  // within one identity, different in the next.
  const noisePixels = (img, ox, oy) => {
    const { data, width, height } = img;
    if (!(data instanceof Uint8ClampedArray)) return img;
    for (let y = 0; y < height; y++) {
      for (let x = (hash(oy + y, 1) + 7 - (((ox % 7) + 7) % 7)) % 7; x < width; x += 7) {
        const i = (y * width + x) * 4;
        if (data[i + 3] !== 0) data[i + (hash(ox + x, oy + y) % 3)] ^= 1;
      }
    }
    return img;
  };
  const contexts = [G.CanvasRenderingContext2D, G.OffscreenCanvasRenderingContext2D].filter(Boolean);
  const rawRead = new Map(contexts.map((C) => [C, C.prototype.getImageData]));
  const rawDraw = new Map(contexts.map((C) => [C, C.prototype.drawImage]));
  const rawPut = new Map(contexts.map((C) => [C, C.prototype.putImageData]));
  const rawGetContext = G.HTMLCanvasElement && G.HTMLCanvasElement.prototype.getContext;
  const RawOffscreen = G.OffscreenCanvas;
  const rawOffContext = RawOffscreen && RawOffscreen.prototype.getContext;

  // A noisy copy, so the page's own canvas is never altered.
  const noisyCopy = (canvas) => {
    const { width, height } = canvas;
    if (!width || !height) return canvas;
    const dom = G.HTMLCanvasElement && canvas instanceof G.HTMLCanvasElement;
    let copy;
    let ctx;
    let C;
    if (dom) {
      copy = G.document.createElement('canvas');
      copy.width = width;
      copy.height = height;
      ctx = apply(rawGetContext, copy, ['2d']);
      C = G.CanvasRenderingContext2D;
    } else {
      copy = new RawOffscreen(width, height);
      ctx = apply(rawOffContext, copy, ['2d']);
      C = G.OffscreenCanvasRenderingContext2D;
    }
    apply(rawDraw.get(C), ctx, [canvas, 0, 0]);
    apply(rawPut.get(C), ctx, [noisePixels(apply(rawRead.get(C), ctx, [0, 0, width, height]), 0, 0), 0, 0]);
    return copy;
  };
  if (hide.traces) {
    const exportNoisy = (t, self, args) => {
      let target = self;
      try { target = noisyCopy(self); } catch { /* tainted: let the native call throw */ }
      return apply(t, target, args);
    };
    for (const C of contexts) {
      step(() => patch(C.prototype, 'getImageData', (t, self, args) => {
        const img = apply(t, self, args);
        const x = Number(args[0]) + Math.min(0, Number(args[2]));
        const y = Number(args[1]) + Math.min(0, Number(args[3]));
        return noisePixels(img, x | 0, y | 0);
      }));
      step(() => patch(C.prototype, 'measureText', (t, self, args) => {
        const m = apply(t, self, args);
        const k = 1 + ((hash(String(args[0]).length, 3) % 2000) - 1000) * 1e-7;
        const width = m.width * k;
        Object.defineProperty(m, 'width', { get: () => width, configurable: true, enumerable: true });
        return m;
      }));
    }
    step(() => patch(G.HTMLCanvasElement.prototype, 'toDataURL', exportNoisy));
    step(() => patch(G.HTMLCanvasElement.prototype, 'toBlob', exportNoisy));
    step(() => patch(RawOffscreen.prototype, 'convertToBlob', exportNoisy));
  }

  // --- graphics chip ------------------------------------------------------
  for (const GL of [G.WebGLRenderingContext, G.WebGL2RenderingContext]) {
    if (!GL) continue;
    if (hide.device) step(() => patch(GL.prototype, 'getParameter', (t, self, args) => {
      const real = apply(t, self, args);
      if (real === null) return real;
      if (args[0] === 0x9245) return cfg.gpuVendor;
      if (args[0] === 0x9246) return cfg.gpuRenderer;
      return real;
    }));
    if (hide.traces) step(() => patch(GL.prototype, 'readPixels', (t, self, args) => {
      const out = apply(t, self, args);
      const buf = args[6];
      if (buf instanceof Uint8Array || buf instanceof Uint8ClampedArray) {
        for (let i = hash(1, 5) % 28; i < buf.length; i += 28) if (buf[i] !== 0) buf[i] ^= 1;
      }
      return out;
    }));
  }

  // --- audio --------------------------------------------------------------
  if (hide.traces) step(() => {
    const AB = G.AudioBuffer.prototype;
    const read = AB.getChannelData;
    const seen = new WeakMap();
    const touch = (buffer, channel) => {
      const data = apply(read, buffer, [channel]);
      let done = seen.get(buffer);
      if (!done) seen.set(buffer, (done = new Set()));
      if (!done.has(channel)) {
        done.add(channel);
        for (let i = hash(channel, 7) % 97; i < data.length; i += 97) {
          if (data[i] !== 0) data[i] += ((hash(i, channel) % 200) - 100) * 1e-8;
        }
      }
      return data;
    };
    patch(AB, 'getChannelData', (t, self, args) => (args.length ? touch(self, args[0] >>> 0) : apply(t, self, args)));
    patch(AB, 'copyFromChannel', (t, self, args) => {
      if (args.length > 1) touch(self, args[1] >>> 0);
      return apply(t, self, args);
    });
    patch(G.AnalyserNode.prototype, 'getFloatFrequencyData', (t, self, args) => {
      const out = apply(t, self, args);
      const data = args[0];
      for (let i = 0; i < data.length; i += 5) data[i] += ((hash(i, 9) % 200) - 100) * 1e-5;
      return out;
    });
  });

  // --- camera, microphone and permissions -----------------------------------
  // Kept from before any replacement below: which kinds the visitor allowed.
  const lookup = (obj, name, map, value) => {
    const d = Object.getOwnPropertyDescriptor(obj, name);
    if (!d || !d.get) return;
    const p = new Proxy(d.get, { apply: (t, self, args) => (map.has(self) ? value(map.get(self)) : apply(t, self, args)) });
    sources.set(p, apply(nativeToString, d.get, []));
    Object.defineProperty(obj, name, { ...d, get: p });
  };
  const listNative = G.MediaDevices && G.MediaDevices.prototype.enumerateDevices;
  const nativeLabel = G.MediaDeviceInfo && Object.getOwnPropertyDescriptor(G.MediaDeviceInfo.prototype, 'label').get;
  const allowed = async () => {
    if (!listNative || !G.navigator.mediaDevices) return {};
    const list = await apply(listNative, G.navigator.mediaDevices, []);
    const has = (kind) => list.some((d) => d.kind === kind && apply(nativeLabel, d, []) !== '');
    return { audioinput: has('audioinput'), videoinput: has('videoinput') };
  };

  if (hide.media) step(() => {
    const MD = G.MediaDevices.prototype;
    const Info = G.MediaDeviceInfo.prototype;
    const Track = G.MediaStreamTrack.prototype;
    // Like Chrome's own IDs: 64 hex digits, different on every site.
    const idFor = (name) => {
      let n = 0;
      for (const ch of `${G.origin}|${name}`) n = (Math.imul(n, 31) + ch.charCodeAt(0)) >>> 0;
      let out = '';
      for (let i = 0; i < 8; i++) out += hash(n, i + 11).toString(16).padStart(8, '0');
      return out;
    };
    const { camera, mic, speaker } = cfg.media;
    const same = camera === mic;
    const groups = { cam: idFor('group-cam'), mic: idFor(same ? 'group-cam' : 'group-audio'), out: idFor('group-audio') };
    const devices = [
      { kind: 'audioinput', deviceId: 'default', label: `Default - ${mic}`, groupId: groups.mic },
      { kind: 'audioinput', deviceId: idFor('mic'), label: mic, groupId: groups.mic },
      { kind: 'videoinput', deviceId: idFor('cam'), label: camera, groupId: groups.cam },
      { kind: 'audiooutput', deviceId: 'default', label: `Default - ${speaker}`, groupId: groups.out },
      { kind: 'audiooutput', deviceId: idFor('out'), label: speaker, groupId: groups.out },
    ];
    const ours = (v) => devices.find((d) => d.deviceId === v || d.groupId === v);

    const fakes = new WeakMap();
    for (const name of ['deviceId', 'kind', 'label', 'groupId']) lookup(Info, name, fakes, (d) => d[name]);
    patch(Info, 'toJSON', (t, self, args) => {
      const d = fakes.get(self);
      return d ? { deviceId: d.deviceId, kind: d.kind, label: d.label, groupId: d.groupId } : apply(t, self, args);
    });
    const videoLimits = (d) => ({
      aspectRatio: { max: 1920, min: 1 / 1080 }, deviceId: d.deviceId, facingMode: [], frameRate: { max: 30, min: 0 },
      groupId: d.groupId, height: { max: 1080, min: 1 }, resizeMode: ['none', 'crop-and-scale'], width: { max: 1920, min: 1 },
    });
    const audioLimits = (d) => ({
      autoGainControl: [true, false], channelCount: { max: 1, min: 1 }, deviceId: d.deviceId, echoCancellation: [true, false],
      groupId: d.groupId, latency: { max: 0.01, min: 0.002666 }, noiseSuppression: [true, false],
      sampleRate: { max: 48000, min: 48000 }, sampleSize: { max: 16, min: 16 },
    });
    const limits = (d) => (d.kind === 'videoinput' ? videoLimits(d) : audioLimits(d));
    step(() => patch(G.InputDeviceInfo.prototype, 'getCapabilities', (t, self, args) => {
      const d = fakes.get(self);
      if (!d) return apply(t, self, args);
      return d.label ? limits(d) : {};
    }));

    // Names appear only once the visitor has allowed that kind of device.
    patch(MD, 'enumerateDevices', async (t, self, args) => {
      await apply(t, self, args);
      const ok = await allowed();
      ok.audiooutput = ok.audioinput;
      const seen = new Set();
      const out = [];
      for (const d of devices) {
        if (!ok[d.kind] && seen.has(d.kind)) continue;
        seen.add(d.kind);
        const proto = d.kind === 'audiooutput' ? Info : G.InputDeviceInfo.prototype;
        const item = Object.create(proto);
        fakes.set(item, ok[d.kind] ? d : { kind: d.kind, deviceId: '', label: '', groupId: '' });
        out.push(item);
      }
      return out;
    });

    // Made-up IDs mean nothing to the engine, so requests that name one are
    // sent on as "the default device".
    const wanted = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v : v ? [].concat(v.exact || [], v.ideal || []) : []);
    const translate = (c) => {
      if (!c || typeof c !== 'object') return c;
      const out = { ...c };
      for (const key of ['deviceId', 'groupId']) if (wanted(out[key]).some(ours)) delete out[key];
      if (Array.isArray(out.advanced)) out.advanced = out.advanced.map(translate);
      return out;
    };
    const chosen = (kind, c) => {
      const named = c && typeof c === 'object' ? wanted(c.deviceId).map(ours).find((d) => d && d.kind === kind) : null;
      return named || devices.find((d) => d.kind === kind);
    };
    const tracks = new WeakMap();
    const getMedia = async (t, self, c) => {
      const asked = c && typeof c === 'object' ? c : {};
      const real = { ...asked };
      for (const k of ['audio', 'video']) if (k in real) real[k] = translate(real[k]);
      const stream = await apply(t, self, c === undefined ? [] : [real]);
      for (const track of stream.getTracks()) {
        const rule = asked[track.kind];
        tracks.set(track, { device: chosen(`${track.kind}input`, rule), rules: rule && typeof rule === 'object' ? rule : {} });
      }
      return stream;
    };
    const nativeGet = MD.getUserMedia;
    patch(MD, 'getUserMedia', (t, self, args) => getMedia(t, self, args[0]));
    for (const name of ['getUserMedia', 'webkitGetUserMedia']) {
      patch(G.Navigator.prototype, name, (t, self, [c, ok, fail]) => {
        getMedia(nativeGet, self.mediaDevices, c).then(ok, fail);
      });
    }
    lookup(Track, 'label', tracks, (x) => x.device.label);
    const relabel = (out, x) => {
      if ('deviceId' in out) out.deviceId = x.device.deviceId;
      if ('groupId' in out) out.groupId = x.device.groupId;
      return out;
    };
    patch(Track, 'getSettings', (t, self, args) => {
      const out = apply(t, self, args);
      return tracks.has(self) ? relabel(out, tracks.get(self)) : out;
    });
    patch(Track, 'getCapabilities', (t, self, args) => (tracks.has(self) ? limits(tracks.get(self).device) : apply(t, self, args)));
    patch(Track, 'getConstraints', (t, self, args) => (tracks.has(self) ? { ...tracks.get(self).rules } : apply(t, self, args)));
    patch(Track, 'applyConstraints', async (t, self, args) => {
      await apply(t, self, [translate(args[0])]);
      if (tracks.has(self)) tracks.set(self, { ...tracks.get(self), rules: args[0] || {} });
    });
    patch(Track, 'clone', (t, self, args) => {
      const copy = apply(t, self, args);
      if (tracks.has(self)) tracks.set(copy, tracks.get(self));
      return copy;
    });
    patch(G.MediaStream.prototype, 'clone', (t, self, args) => {
      const copy = apply(t, self, args);
      const from = self.getTracks();
      for (const track of copy.getTracks()) {
        const source = from.find((x) => x.kind === track.kind && tracks.has(x));
        if (source) tracks.set(track, tracks.get(source));
      }
      return copy;
    });
    for (const C of [G.HTMLMediaElement, G.AudioContext]) {
      if (C) patch(C.prototype, 'setSinkId', (t, self, args) => apply(t, self, ours(args[0]) ? [''] : args));
    }
    // Plugging in a headset is nobody else's business.
    if (G.navigator.mediaDevices) {
      G.navigator.mediaDevices.addEventListener('devicechange', (e) => e.stopImmediatePropagation());
    }
  });
  step(() => {
    // Anom refuses some permissions outright; a fresh browser would say "ask".
    const states = new WeakMap();
    patch(G.Permissions.prototype, 'query', async (t, self, args) => {
      const status = await apply(t, self, args);
      const kind = { camera: 'videoinput', microphone: 'audioinput' }[args[0].name];
      if (kind) states.set(status, (await allowed())[kind] ? 'granted' : 'prompt');
      else if (args[0].name === 'geolocation' || args[0].name === 'notifications') states.set(status, 'prompt');
      return status;
    });
    lookup(G.PermissionStatus.prototype, 'state', states, (v) => v);
  });
  step(() => getter(G.Notification, 'permission', 'default'));
}

const maskSource = (p) => `(${mask.toString()})(${JSON.stringify({
  seed: p.seed,
  hide: p.hide,
  cores: p.cores,
  memory: p.memory,
  platform: p.platform,
  languages: p.languages,
  screen: p.screen,
  gpuVendor: p.gpuVendor,
  gpuRenderer: p.gpuRenderer,
  media: p.media,
})});`;

module.exports = { maskSource };
