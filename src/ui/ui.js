'use strict';
const $ = (id) => document.getElementById(id);
const act = (name, arg) => window.anom.send(name, arg);
const address = $('address');
let state = null;
let shownTab = null;

const PART_NAMES = { address: 'address', device: 'device', media: 'camera and mic names', clock: 'time zone', traces: 'graphics and sound traces' };
const NOTES = {
  address: 'Sites see a WARP address',
  device: 'Model, chip, screen and battery',
  media: 'Only matters if you allow them',
  clock: 'Matches the address instead',
  traces: 'Stops tracking by how things render',
};
// Which real things the current page can see.
const shownOf = (t) => Object.keys(PART_NAMES).filter((k) => (k === 'address' ? t.direct : t.persona && !t.persona.hide[k]));
const listOf = (items) => items.join(', ').replace(/, ([^,]*)$/, ' and $1');

const hueOf = (seed) => (seed * 137) % 360;

// Each identity gets its own mask, drawn from its seed. When the mask changes,
// so has everything a site can see.
function drawFace(canvas, seed) {
  if (canvas.dataset.seed === String(seed)) return;
  canvas.dataset.seed = seed;
  const g = canvas.getContext('2d');
  const s = canvas.width / 10;
  g.clearRect(0, 0, canvas.width, canvas.height);
  let n = seed || 1;
  const next = () => { n = (Math.imul(n, 48271) >>> 0) % 2147483647; return n / 2147483647; };
  for (let i = 0; i < 4; i++) next();
  const hue = hueOf(seed);
  const main = seed ? `oklch(0.8 0.12 ${hue})` : '#4a4754';
  const deep = seed ? `oklch(0.6 0.13 ${(hue + 40) % 360})` : '#3a3843';
  const hole = '#1b1a20';
  // Rows 0-9: how far the mask reaches from its centre line, in cells.
  const reach = [3, 4, 5, 5, 5, 5, 4, 4, 3, 2].map((w, y) => (y > 0 && y < 9 && next() < 0.3 ? w - 1 : w));
  reach.forEach((w, y) => {
    for (let x = 0; x < w; x++) {
      g.fillStyle = next() < 0.24 ? deep : main;
      g.fillRect((5 + x) * s, y * s, s, s);
      g.fillRect((4 - x) * s, y * s, s, s);
    }
  });
  g.fillStyle = hole;
  const eye = 3 + Math.floor(next() * 2);
  const wide = next() < 0.6 ? 2 : 1;
  for (let x = 0; x < wide; x++) {
    g.fillRect((6 + x) * s, eye * s, s, s);
    g.fillRect((3 - x) * s, eye * s, s, s);
  }
  const mouth = Math.floor(next() * 3);
  for (let x = 0; x < mouth; x++) {
    g.fillRect((5 + x) * s, 7 * s, s, s);
    g.fillRect((4 - x) * s, 7 * s, s, s);
  }
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

function renderTabs() {
  const box = $('tabs');
  const keep = new Set(state.tabs.map((t) => String(t.id)));
  for (const el of [...box.children]) if (!keep.has(el.dataset.id)) el.remove();
  state.tabs.forEach((t, i) => {
    let el = [...box.children].find((c) => c.dataset.id === String(t.id));
    if (!el) {
      el = document.createElement('div');
      el.className = 'tab';
      el.dataset.id = t.id;
      el.tabIndex = 0;
      el.setAttribute('role', 'tab');
      const dot = document.createElement('span');
      dot.className = 'dot';
      const name = document.createElement('span');
      name.className = 'name';
      const shut = document.createElement('button');
      shut.className = 'shut';
      shut.setAttribute('aria-label', 'Close tab');
      shut.innerHTML = '<svg viewBox="0 0 16 16"><path d="m3 3 10 10M13 3 3 13"/></svg>';
      shut.onclick = (e) => { e.stopPropagation(); act('close', t.id); };
      el.append(dot, name, shut);
      el.onmousedown = (e) => {
        if (e.button === 1) act('close', t.id);
        else if (e.button === 0 && !e.target.closest('.shut')) act('select', t.id);
      };
      el.onkeydown = (e) => { if (e.key === 'Enter' && e.target === el) act('select', t.id); };
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
    el.setAttribute('aria-selected', t.id === state.activeId);
    el.classList.toggle('busy', t.phase === 'changing' || t.loading);
    el.style.setProperty('--tab-hue', t.persona ? hueOf(t.persona.seed) : 0);
    el.children[1].textContent = t.title || hostOf(t.url) || 'New tab';
  });
}

function stageText(t) {
  const p = t.persona;
  if (t.phase === 'offline') {
    const error = state.error || {};
    const fixes = {
      missing: ['Anom needs Cloudflare WARP', 'Install it from one.one.one.one, open it once, then try again. Anom won’t load anything without it.'],
      unregistered: ['WARP isn’t set up yet', 'Open the Cloudflare WARP app once and accept its terms, then try again.'],
      offline: ['WARP won’t connect', 'Check your internet connection, then try again. Nothing loads until WARP is on, so your real address stays hidden.'],
    };
    return fixes[error.code] || ['WARP reported a problem', error.message || 'Try again in a moment.'];
  }
  if (t.phase === 'changing') return ['Changing who you are', 'Erasing the last identity and moving to a new address.'];
  if (t.phase === 'failed') return [`${hostOf(t.url) || 'This page'} didn’t load`, `${t.failure}. Refresh to try again as someone new.`];
  if (!p) return ['', ''];
  const shown = shownOf(t);
  if (shown.length) return [`This site sees your real ${listOf(shown.map((k) => PART_NAMES[k]))}`, shown.length === 5 ? 'Nothing is saved.' : 'Everything else is hidden, and nothing is saved.'];
  return [
    `Sites now see ${/^i/.test(p.machine) ? 'an' : 'a'} ${p.machine.replace(/ /g, '\u00a0')} in ${p.timezone.replace(/ /g, '\u00a0')}`,
    `${p.system}, ${p.chip}, ${p.cores} cores. Refresh and all of it changes. Nothing you do here is saved.`,
  ];
}

const KINDS = { audio: 'microphone', video: 'camera' };
function renderNotice(t) {
  const n = t.notice;
  $('notice').hidden = !n;
  $('notice').classList.toggle('exposed', !!n && n.type === 'direct');
  if (!n) return;
  const things = [...n.kinds || []].sort().reverse().map((k) => KINDS[k]).join(' and ');
  const plain = t.persona && !t.persona.hide.media;
  const [text, no, yes] = {
    media: [`${n.host} wants to use your ${things}. ${plain ? 'You’ve chosen to show their real names.' : 'It won’t see their real names.'}`, 'Block', 'Allow'],
    system: [`macOS is blocking the ${things} for Anom. Turn it on in System Settings, under Privacy & Security.`, 'OK', ''],
    check: ['This site is checking that you’re human, and a disguise can keep it stuck. Showing your real device often helps. Your address stays hidden.', 'Not now', 'Show real device'],
    stuck: ['This site still won’t accept the check. It may be refusing WARP addresses. Your real address may work.', 'Not now', 'Use my real address…'],
    'ask-direct': [`Let ${n.host} see your real address? Anything embedded in the page can see it too, and your internet provider can see the site’s name.`, 'Cancel', 'Use my real address'],
    direct: [`${n.host} can see your real address in this tab. Other sites and tabs still use WARP.`, 'Hide it again', ''],
  }[n.type];
  $('notice-text').textContent = text;
  $('notice-no').textContent = no;
  $('notice-yes').textContent = yes;
  $('notice-yes').hidden = !yes;
}

const SWITCHES = { 'address-on': 'address', device: 'device', media: 'media', clock: 'clock', traces: 'traces' };
function renderSwitches(t) {
  const ready = !!t.site && !!t.persona;
  const shown = shownOf(t);
  for (const [id, part] of Object.entries(SWITCHES)) {
    const visible = shown.includes(part);
    $(id).disabled = !ready;
    $(id).setAttribute('aria-checked', !visible);
    $(`${id}-note`).textContent = visible ? `${t.site} sees the real ${part === 'media' || part === 'traces' ? 'ones' : 'one'}` : NOTES[part];
  }
  $('ads').disabled = !ready;
  $('ads').setAttribute('aria-checked', t.blocking);
  $('ads-note').textContent = t.blocking ? `${t.blocked} blocked on this page` : `Off for ${t.site}`;
}

function renderFacts(t) {
  const p = t.persona;
  const real = 'Your real one';
  const rows = !p ? [] : [
    ...(t.direct ? [['Address', real]] : [['Address', t.exit ? t.exit.ip : ''], ['Exit', t.exit ? `${t.exit.colo}, ${t.exit.country}` : '']]),
    ...(p.hide.device ? [
      ['Computer', p.machine],
      ['System', p.system],
      ['Chip', `${p.chip}, ${p.cores} cores`],
      ['Memory', `${p.memory} GB`],
      ['Screen', p.screen],
    ] : [['Computer', real]]),
    ['Clock', p.hide.clock ? p.timezone : real],
    ['Camera', p.hide.media ? p.camera : real],
    ['Microphone', p.hide.media ? p.mic : real],
  ];
  $('facts').replaceChildren(...rows.map(([k, v]) => {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = v;
    row.append(dt, dd);
    return row;
  }));
  const same = t.exit && !t.exit.changed ? 'Cloudflare handed back the same address this time. ' : '';
  $('wiped').textContent = same + (state.wiped === 1 ? '1 identity erased since you opened Anom.' : `${state.wiped} identities erased since you opened Anom.`);
}

function render() {
  const t = state.tabs.find((x) => x.id === state.activeId);
  renderTabs();
  if (!t) return;
  const seed = t.persona ? t.persona.seed : 0;
  if (seed) document.documentElement.style.setProperty('--hue', hueOf(seed));
  document.querySelectorAll('.face').forEach((c) => drawFace(c, seed));
  document.body.classList.toggle('changing', t.phase === 'changing');

  // Never overwrite an address someone is in the middle of typing.
  if (document.activeElement !== address || shownTab !== t.id || address.value === address.dataset.last) {
    address.value = t.url;
    address.dataset.last = t.url;
  }
  shownTab = t.id;

  $('back').disabled = !t.canGoBack;
  $('forward').disabled = !t.canGoForward;
  $('refresh').disabled = t.phase === 'changing';
  $('exit').textContent = t.phase === 'offline' ? 'Offline' : t.phase === 'changing' ? 'Changing…' : t.direct ? 'Real address' : !t.exit ? 'Changing…' : t.exit.ip;
  $('disguise').setAttribute('aria-expanded', state.panelOpen);
  $('panel').hidden = !state.panelOpen;
  renderFacts(t);
  renderSwitches(t);
  renderNotice(t);

  const [headline, detail] = stageText(t);
  $('headline').textContent = headline;
  $('detail').textContent = detail;
  $('retry').hidden = t.phase !== 'offline' && t.phase !== 'failed';
}

$('address-form').onsubmit = (e) => {
  e.preventDefault();
  address.dataset.last = address.value;
  act('navigate', address.value);
  address.blur();
};
address.onfocus = () => address.select();
address.onkeydown = (e) => {
  if (e.key !== 'Escape') return;
  const t = state && state.tabs.find((x) => x.id === state.activeId);
  address.value = t ? t.url : '';
  address.blur();
};
$('new-tab').onclick = () => act('newTab');
$('back').onclick = () => act('back');
$('forward').onclick = () => act('forward');
$('refresh').onclick = () => act('refresh');
$('retry').onclick = () => act('refresh');
const noticeType = () => { const { notice } = state.tabs.find((x) => x.id === state.activeId); return notice && notice.type; };
$('notice-no').onclick = () => (noticeType() === 'direct' ? act('direct', false) : act('dismiss'));
for (const [id, part] of Object.entries(SWITCHES)) {
  $(id).onclick = () => {
    const on = $(id).getAttribute('aria-checked') !== 'true';
    if (part !== 'address') act('hide', { part, on });
    else if (on) act('direct', false);
    else act('askDirect');
  };
}
$('notice-yes').onclick = () => {
  const { notice } = state.tabs.find((x) => x.id === state.activeId);
  if (notice && notice.type === 'media') act('media', true);
  else if (notice && notice.type === 'check') act('hide', { part: 'all', on: false });
  else if (notice && notice.type === 'stuck') act('askDirect');
  else if (notice && notice.type === 'ask-direct') act('direct', true);
};
$('ads').onclick = () => act('blocking', $('ads').getAttribute('aria-checked') !== 'true');
$('disguise').onclick = () => act('panel');
window.anom.onState((s) => { state = s; render(); });
window.anom.onFocusAddress(() => { address.focus(); address.select(); });
act('ready');
