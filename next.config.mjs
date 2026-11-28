/** @type {import('next').NextConfig} */
// Self-hosted build (Oracle VPS behind Cloudflare): SELF_HOST=1 pnpm build.
// Vercel builds are untouched because the flag is never set there.
const selfHost = process.env.SELF_HOST === '1';

// Origin of the live price snapshot (services/price-feed via Cloudflare), allowed
// in the CSP's connect-src. Without it the browser blocks the fetch and
// hooks/useSimulator.ts silently falls back to Firestore.
const liveSnapshotOrigin = (() => {
  try {
    const raw = process.env.NEXT_PUBLIC_LIVE_SNAPSHOT_URL?.trim();
    return raw ? new URL(raw).origin : '';
  } catch {
    return '';
  }
})();

const nextConfig = {
  ...(selfHost ? { output: 'standalone' } : {}),
  // 1 GB VM: skip Next's 50 MB in-memory page cache. Prerendered pages are read
  // from disk in a few ms and Cloudflare caches them in front anyway.
  ...(selfHost ? { cacheMaxMemorySize: 0 } : {}),
  // Dev only: lets a phone on the same Wi-Fi load dev assets from this machine
  // (http://192.168.10.68:3000). Update the address if the router assigns a new one.
  allowedDevOrigins: ['192.168.10.68'],
  typescript: {
    // Keep TypeScript checking enabled
    ignoreBuildErrors: false,
  },
  experimental: {
    optimizePackageImports: ['react-icons'],
  },
  outputFileTracingExcludes: {
    '*': [
      'node_modules/@swc/core-win32-x64-msvc',
      'node_modules/@esbuild',
      'node_modules/webpack',
      'node_modules/terser',
    ],
  },
    
  // Optimize images
  images: {
    // No sharp on the 1/8-core VPS: serve originals, Cloudflare caches them.
    ...(selfHost ? { unoptimized: true } : {}),
    formats: ['image/webp', 'image/avif'],
    minimumCacheTTL: 31536000, // 1 year
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.ctfassets.net',
      },
      {
        protocol: 'https',
        hostname: 'i.ibb.co',
      },
      {
        protocol: 'https',
        hostname: 'i.ibb.co.com',
      },
      {
        protocol: 'https',
        hostname: 'ibb.co',
      },
      {
        protocol: 'https',
        hostname: '*.googleusercontent.com',
      },
    ],
  },
  
  // Enable compression and optimize bundles
  compress: true,
  poweredByHeader: false,
  
  compiler: {
    // Remove console logs in production
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error', 'warn'],
    } : false,
  },

  // Set up 301 Permanent Redirects for SEO and legacy links
  async redirects() {
    return [
      {
        source: '/simulator/trade',
        destination: '/trade',
        permanent: true, // 301 Redirect
      },
      {
        source: '/simulator',
        destination: '/',
        permanent: true, // 301 Redirect
      },
    ];
  },

  // Fixed HTTP headers with correct regex
  async headers() {
    const isProduction = process.env.NODE_ENV === 'production';
    const enableTrustedTypes = process.env.ENABLE_TRUSTED_TYPES === 'true';

    const cspDirectives = [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'self'",
      "object-src 'none'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://open-remark.zeon.studio https://www.google.com https://www.gstatic.com https://apis.google.com https://accounts.google.com https://static.cloudflareinsights.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https://fonts.gstatic.com",
      `connect-src 'self' ws: wss: https://open-remark.zeon.studio https://*.googleapis.com https://www.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firebaseinstallations.googleapis.com https://www.google.com https://www.gstatic.com https://accounts.google.com https://cloudflareinsights.com https://dse.shahoriar.bd${liveSnapshotOrigin ? ` ${liveSnapshotOrigin}` : ''}`,
      "frame-src 'self' https://open-remark.zeon.studio https://www.google.com https://www.gstatic.com https://accounts.google.com https://*.firebaseapp.com https://*.web.app",
      "worker-src 'self' blob:",
    ];

    if (isProduction) {
      cspDirectives.push('upgrade-insecure-requests');
    }

    // Trusted Types can break third-party and framework runtime script assignment if not fully configured.
    if (isProduction && enableTrustedTypes) {
      cspDirectives.push("require-trusted-types-for 'script'");
      cspDirectives.push("trusted-types default nextjs");
    }

    const csp = cspDirectives.join('; ');

    return [
      ...(isProduction
        ? [
            {
              source: '/_next/static/:path*',
              headers: [
                {
                  key: 'Cache-Control',
                  value: 'public, max-age=31536000, immutable',
                },
              ],
            },
          ]
        : []),
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups',
          },
          {
            key: 'Cross-Origin-Resource-Policy',
            value: 'same-site',
          },
          {
            key: 'Content-Security-Policy',
            value: csp,
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
      // Allow cross-origin embedding for OpenGraph / social preview images & icons
      {
        source: '/og/:path*',
        headers: [
          {
            key: 'Cross-Origin-Resource-Policy',
            value: 'cross-origin',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, s-maxage=86400',
          },
        ],
      },
      {
        source: '/:file(favicon\\.svg|favicon-96x96\\.png|favicon\\.ico|web-app-manifest-512x512\\.png)',
        headers: [
          {
            key: 'Cross-Origin-Resource-Policy',
            value: 'cross-origin',
          },
        ],
      },
      // 🚀 Cache static HTML pages (24 hours)
      {
        source: '/about-us',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, s-maxage=86400',
          },
        ],
      },
      {
        source: '/policy',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=604800',
          },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=0, must-revalidate',
          },
        ],
      },
    ];
  },

  // Rewrites for manifest file compatibility
  async rewrites() {
    // Firebase Auth handler served from our own domain ("Option 3: proxy" in
    // Firebase's signInWithRedirect best-practices). Lets redirect sign-in
    // work in Safari and Facebook/Instagram/Messenger browsers, which block
    // the third-party storage the default <project>.firebaseapp.com handler
    // needs. Inert until NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN is set to the site
    // host — see docs/login-facebook-and-in-app-browsers.md.
    const firebaseProject = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    const firebaseAuthProxy = firebaseProject
      ? [
          { source: '/__/auth/:path*', destination: `https://${firebaseProject}.firebaseapp.com/__/auth/:path*` },
          { source: '/__/firebase/:path*', destination: `https://${firebaseProject}.firebaseapp.com/__/firebase/:path*` },
        ]
      : [];

    return [
      ...firebaseAuthProxy,
      {
        source: '/manifest.webmanifest',
        destination: '/site.webmanifest',
      },
    ];
  },

  env: {
    NEXT_PUBLIC_IS_PREVIEW_MODE: process.env.IS_PREVIEW_MODE,
  },
};

export default nextConfig;