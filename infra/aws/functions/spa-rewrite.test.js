#!/usr/bin/env node
/**
 * Offline unit tests for infra/aws/functions/spa-rewrite.js
 *
 * Run from repo root:
 *   node infra/aws/functions/spa-rewrite.test.js
 *
 * Exit 0 = all pass   Exit 1 = failures found
 *
 * The file is loaded via require() and the exported handler is exercised
 * directly — no CloudFront infrastructure needed.
 */

'use strict';

// ---------------------------------------------------------------------------
// Bootstrap: expose handler from the CloudFront Function source.
// CF Functions don't use CommonJS exports, so we eval the source and capture
// the declared function.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(
  path.join(__dirname, 'spa-rewrite.js'),
  'utf8'
);

// Wrap in a factory that returns the handler reference.
const factory = new Function(src + '\nreturn handler;'); // eslint-disable-line no-new-func
const handler = factory();

// ---------------------------------------------------------------------------
// Minimal CloudFront event factory.
// ---------------------------------------------------------------------------
function makeEvent(uri, querystring) {
  return {
    request: {
      uri: uri,
      querystring: querystring || {},
    },
  };
}

// ---------------------------------------------------------------------------
// Test cases.
// Format: [description, uri, expectedUri, querystringPreserved?]
//
// expectedUri === null means "same as input uri" (pass-through).
// ---------------------------------------------------------------------------
var PASS_THROUGH = null; // alias for readability

var cases = [
  // ── Root ──────────────────────────────────────────────────────────────────
  ['Root / is rewritten to /index.html',           '/',             '/index.html'],
  ['/index.html passes through',                   '/index.html',   PASS_THROUGH],

  // ── API — must NEVER be rewritten ─────────────────────────────────────────
  ['/api passes through (exact)',                  '/api',          PASS_THROUGH],
  ['/api/ passes through',                         '/api/',         PASS_THROUGH],
  ['/api/health passes through',                   '/api/health',   PASS_THROUGH],
  ['/api/jobs/abc-123 passes through',             '/api/jobs/abc-123', PASS_THROUGH],
  ['/api/optimize passes through',                 '/api/optimize', PASS_THROUGH],
  ['/api/plans/42/replan passes through',          '/api/plans/42/replan', PASS_THROUGH],

  // ── Static assets — must pass through ────────────────────────────────────
  ['.js asset passes through',                     '/assets/main.abc12.js',  PASS_THROUGH],
  ['.css asset passes through',                    '/assets/style.min.css',  PASS_THROUGH],
  ['.png image passes through',                    '/logo.png',              PASS_THROUGH],
  ['.svg image passes through',                    '/favicon.svg',           PASS_THROUGH],
  ['.ico passes through',                          '/favicon.ico',           PASS_THROUGH],
  ['.woff2 font passes through',                   '/fonts/inter.woff2',     PASS_THROUGH],
  ['.woff font passes through',                    '/fonts/inter.woff',      PASS_THROUGH],
  ['.ttf font passes through',                     '/fonts/inter.ttf',       PASS_THROUGH],
  ['.webp image passes through',                   '/img/map.webp',          PASS_THROUGH],
  ['.json manifest passes through',                '/manifest.json',         PASS_THROUGH],
  ['.txt robots passes through',                   '/robots.txt',            PASS_THROUGH],
  ['.xml sitemap passes through',                  '/sitemap.xml',           PASS_THROUGH],
  ['.map sourcemap passes through',                '/assets/app.js.map',     PASS_THROUGH],
  ['.gz compressed asset passes through',          '/assets/app.js.gz',      PASS_THROUGH],

  // ── SPA routes — must be rewritten to /index.html ────────────────────────
  ['/dashboard is rewritten',                      '/dashboard',               '/index.html'],
  ['/plans is rewritten',                          '/plans',                   '/index.html'],
  ['/plans/42 is rewritten',                       '/plans/42',                '/index.html'],
  ['/scenario/new is rewritten',                   '/scenario/new',            '/index.html'],
  ['/benchmark/results is rewritten',              '/benchmark/results',       '/index.html'],
  ['/replanning/dharavi is rewritten',             '/replanning/dharavi',      '/index.html'],
  ['/about is rewritten',                          '/about',                   '/index.html'],
  ['/settings/profile is rewritten',               '/settings/profile',        '/index.html'],
  ['/jobs/abc-123-def is rewritten',               '/jobs/abc-123-def',        '/index.html'],
  ['Deep nested SPA route is rewritten',           '/a/b/c/d/e',               '/index.html'],

  // ── Querystring preservation ───────────────────────────────────────────────
  ['SPA route preserves querystring (rewrite)',    '/dashboard',               '/index.html', {tab: {value: 'map'}}],
  ['Static asset preserves querystring (pass)',    '/assets/app.js',           PASS_THROUGH,  {v: {value: '2'}}],
  ['API path preserves querystring (pass)',        '/api/jobs',                PASS_THROUGH,  {status: {value: 'pending'}}],

  // ── Edge cases ────────────────────────────────────────────────────────────
  // A path that looks like it has an extension but is very long — still a static asset
  ['Path with 5-char extension passes through',    '/assets/font.woff2',     PASS_THROUGH],
  // A path with no extension and no leading / — treat as SPA route
  ['Path without extension rewritten',             '/no-extension-path',     '/index.html'],
  // A path that looks API-ish but isn't /api — still a SPA route
  ['/apidocs is NOT an API path, is rewritten',    '/apidocs',               '/index.html'],
  ['/api-v2 is NOT an API path, is rewritten',     '/api-v2',                '/index.html'],
];

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
var passed = 0;
var failed = 0;

cases.forEach(function(tc) {
  var desc        = tc[0];
  var uri         = tc[1];
  var expectedUri = tc[2];   // null = same as uri
  var qs          = tc[3] || {};

  var event  = makeEvent(uri, qs);
  var result = handler(event);

  var actualUri   = result.uri;
  var wantedUri   = expectedUri === PASS_THROUGH ? uri : expectedUri;

  // URI check
  var uriOk = actualUri === wantedUri;

  // Querystring must be the same object reference (never mutated)
  var qsOk  = result.querystring === qs;

  if (uriOk && qsOk) {
    console.log('  \u2713 ' + desc);
    passed++;
  } else {
    console.error('  \u2717 FAIL: ' + desc);
    if (!uriOk) {
      console.error('      uri:  got ' + JSON.stringify(actualUri) + '  want ' + JSON.stringify(wantedUri));
    }
    if (!qsOk) {
      console.error('      querystring was mutated');
    }
    failed++;
  }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
var total = passed + failed;
console.log('');
console.log('Results: ' + passed + '/' + total + ' passed' + (failed > 0 ? ', ' + failed + ' FAILED' : ''));
process.exit(failed > 0 ? 1 : 0);
