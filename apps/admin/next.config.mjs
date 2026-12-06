/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // This app now also hosts what used to be separate Lambda functions as Route Handlers
  // (see app/admin/[...path], app/webhooks/*, app/api/*) -- those need Next's own server
  // runtime, so this can no longer ship as a static export (that's also why it moved from
  // Amplify Hosting to Vercel). The UI pages themselves stay statically optimized where
  // Next can still do that; only the new Route Handlers run as real serverless functions.
};

export default nextConfig;
