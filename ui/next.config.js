/** @type {import('next').NextConfig} */
const path = require('path');

const configuredApiUrl = process.env.INTERNAL_API_URL
  || process.env.CECBS_API_URL
  || process.env.NEXT_PUBLIC_API_URL
  || 'http://127.0.0.1:3001/api/v1';
const normalizedApiUrl = configuredApiUrl.replace(/\/+$/, '');
const apiProxyTarget = normalizedApiUrl.endsWith('/api/v1')
  ? normalizedApiUrl
  : `${normalizedApiUrl}/api/v1`;

const nextConfig = {
  output: 'standalone',
  // Keep builds reliable in containers and CI environments with process limits.
  experimental: {
    cpus: 1,
  },
  turbopack: {
    root: path.resolve(__dirname),
  },
  reactStrictMode: false,
  // No typescript.ignoreBuildErrors: tsc --noEmit is clean (0 errors as of
  // the W1 UI-fixes round), so the build must fail honestly on type errors
  // instead of shipping them silently.
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: `${apiProxyTarget}/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
