/**
 * What a browser may do with our pages. Kept to rules that cannot break a screen: there is no
 * limit on where scripts and pictures come from (Next puts its own scripts in the page, and
 * product photos come from BASE and eBay), so this does not stop a script already in the page.
 */
export const BROWSER_GUARDS = [
  // Nobody may show our screens inside theirs: an invisible 「承認する」 under someone else's
  // button would list a product on eBay. The second line says the same to older browsers.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Frame-Options", value: "DENY" },
  // Never plain http again for a year, once a browser has come over https.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Other sites (photo servers, eBay) learn which site a visitor came from, not which page.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Photos are taken with the phone's own camera app, which this does not touch.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // This app now also hosts what used to be separate Lambda functions as Route Handlers
  // (see app/admin/[...path], app/webhooks/*, app/api/*) -- those need Next's own server
  // runtime, so this can no longer ship as a static export (that's also why it moved from
  // Amplify Hosting to Vercel). The UI pages themselves stay statically optimized where
  // Next can still do that; only the new Route Handlers run as real serverless functions.
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: BROWSER_GUARDS }];
  },
};

export default nextConfig;
