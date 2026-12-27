'use strict';
const { getDomain } = require('tldts-experimental');

const SEARCH = 'https://duckduckgo.com/?q=';
const TRACKING = /^(utm_\w+|fbclid|gclid|gclsrc|gbraid|wbraid|dclid|msclkid|yclid|twclid|ttclid|li_fat_id|igshid|igsh|srsltid|mc_eid|mc_cid|mkt_tok|_hsenc|_hsmi|vero_id|oly_enc_id|oly_anon_id|s_cid|epik)$/i;

function isWebUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

// example.co.uk for https://www.example.co.uk/page. Separate people's pages on
// a shared host, like one.github.io and two.github.io, are separate sites.
function siteOf(url) {
  try {
    const { hostname } = new URL(url);
    return getDomain(hostname, { allowPrivateDomains: true }) || hostname;
  } catch {
    return '';
  }
}

// Removes the click IDs that follow people from site to site.
function cleanUrl(url) {
  const m = /^([^?#]*)\?([^#]*)(#.*)?$/.exec(url);
  if (!m) return url;
  const parts = m[2].split('&');
  const kept = parts.filter((p) => !TRACKING.test(p.split('=')[0]));
  if (kept.length === parts.length) return url;
  return m[1] + (kept.length ? `?${kept.join('&')}` : '') + (m[3] || '');
}

// Turns what was typed into a URL, or a search when it isn't one.
function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text) && isWebUrl(text)) return new URL(text).href;
  const host = text.split(/[/?#]/)[0];
  const looksLikeHost = !/\s/.test(text) && /^(([\w-]+\.)+[a-z][\w-]+|(\d{1,3}\.){3}\d{1,3})(:\d+)?$/i.test(host);
  if (looksLikeHost && isWebUrl(`https://${text}`)) return new URL(`https://${text}`).href;
  return SEARCH + encodeURIComponent(text);
}

module.exports = { toUrl, isWebUrl, siteOf, cleanUrl };
