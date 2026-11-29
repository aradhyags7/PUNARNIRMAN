/**
 * CloudFront Function — SPA viewer-request rewrite
 * Runtime: cloudfront-js-2.0 (ES5-compatible subset)
 *
 * Attached to: DefaultCacheBehavior (website / S3 origin).
 * NOT attached to: /api/* behavior (EC2 origin). API errors are never touched.
 *
 * Rules (evaluated in order):
 *   1. Requests that already target /index.html — pass through unchanged.
 *   2. Requests for /api or /api/* — pass through unchanged (defence-in-depth;
 *      these never reach this function in production because the /api/*
 *      CacheBehavior takes precedence, but we guard anyway).
 *   3. Requests for a path that contains a dot-separated extension of 2–5
 *      lowercase alphanumeric characters (e.g. .js .css .png .woff2 .webp)
 *      — pass through unchanged so static assets are served directly.
 *   4. Everything else (React Router client-side routes such as /dashboard,
 *      /plans/42, /scenario/new) — rewrite the URI to /index.html while
 *      preserving the querystring.
 *
 * Query strings are always preserved exactly; rewriting only changes the URI.
 */
function handler(event) {
  var request = event.request;
  var uri = request.uri;

  // Rule 1: already targeting index
  if (uri === '/index.html') {
    return request;
  }

  // Rule 2: API path — never rewrite (defence-in-depth)
  if (uri === '/api' || uri.indexOf('/api/') === 0) {
    return request;
  }

  // Rule 3: static asset — has a file extension (dot followed by 2-5 alnum chars at end of path)
  // e.g.  /assets/main.abc12345.js  /favicon.ico  /logo.svg  /font.woff2
  if (/\.[a-z0-9]{2,5}$/i.test(uri)) {
    return request;
  }

  // Rule 4: SPA route — rewrite URI to /index.html, keep querystring
  request.uri = '/index.html';
  return request;
}
