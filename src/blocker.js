'use strict';
// Built-in ad and tracker blocking, using rules compiled by scripts/filters.js.
const fs = require('node:fs');
const path = require('node:path');
const { FiltersEngine, Request } = require('@ghostery/adblocker');
const { getDomain } = require('tldts-experimental');

const engine = FiltersEngine.deserialize(fs.readFileSync(path.join(__dirname, 'filters', 'engine.bin')));

const place = (url) => {
  const { hostname } = new URL(url);
  return { url, hostname, domain: getDomain(hostname) || hostname };
};

// null = allow, otherwise an answer for webRequest.onBeforeRequest.
function decide({ url, resourceType, sourceUrl }) {
  if (resourceType === 'mainFrame') return null;
  const { match, redirect } = engine.match(Request.fromRawDetails({ url, type: resourceType, sourceUrl }));
  // Harmless stand-ins keep pages working when they expect the blocked script.
  if (redirect) return { redirectURL: redirect.dataUrl };
  return match ? { cancel: true } : null;
}

// Code that stops ads served from the site's own domain, such as YouTube's.
function scriptsFor(url) {
  const { scripts } = engine.getCosmeticsFilters({ ...place(url), getBaseRules: false, getRulesFromDOM: false });
  if (!scripts.length) return '';
  const body = scripts.map((s) => `try { (() => { ${s}\n })(); } catch {}`).join('\n');
  return `if (location.hostname === ${JSON.stringify(new URL(url).hostname)}) { ${body} }`;
}

const stylesFor = (url) => engine.getCosmeticsFilters({ ...place(url), getInjectionRules: false, getRulesFromDOM: false }).styles;

function stylesForDom(url, { classes, ids, hrefs }) {
  return engine.getCosmeticsFilters({
    ...place(url), classes, ids, hrefs, getBaseRules: false, getInjectionRules: false, getRulesFromHostname: false,
  }).styles;
}

module.exports = { decide, scriptsFor, stylesFor, stylesForDom };
