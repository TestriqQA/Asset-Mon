// Headers the app sends on every response. The API already sends the full Helmet set;
// this closes the gap on the web side, where Next sends none of its own.
//
// Content-Security-Policy is deliberately NOT here. Measured on the built login page:
// the HTML carries 12 inline <script> tags (Next's own hydration payload) and zero
// inline styles. So `style-src 'self'` would be free, but `script-src 'self'` would
// blank the app. Doing CSP properly means per-request nonces from middleware, which
// forces every page dynamic and costs the static caching the app currently gets
// (responses come back `X-Nextjs-Cache: HIT`). That is a separate decision, not a
// line to slip in here.
//
// HSTS carries no `preload`. The API's does, but that token is a request to be added
// to the browsers' preload list — easy to enter, slow and painful to leave, and it
// means nothing unless someone actually submits the domain. Claiming it here would be
// noise at best.
const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // DENY, not the API's SAMEORIGIN: nothing should ever frame the dashboard.
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@assetmon/shared'],
  // Emit a self-contained server under .next/standalone, with only the modules the app
  // actually reaches. This began as a workaround for Hostinger's shared plan, which
  // killed a process that had not called listen() within three seconds. That host is
  // retired; the setting stays because the runtime image carries no dependency tree,
  // which is worth keeping on a 2-core box whose disk is shared with another app.
  //
  // NEXT_PUBLIC_* values are compiled into the bundle at build time, so this build
  // must run with the production API and site URLs set. apps/web/.env.local holds
  // localhost values for development; a shell variable overrides it, which is why
  // the deploy script sets them explicitly rather than relying on that file's absence.
  output: 'standalone',
  // Drops `X-Powered-By: Next.js`, which told every caller what the stack is and
  // bought nothing in return.
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};
module.exports = nextConfig;
