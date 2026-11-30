// Proxies /api/* through Next's own server to the FastAPI backend. BACKEND_URL points at wherever the FastAPI process is actually running. Defaults to localhost:8000 for local development.
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:8000";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The site's home is the network browser, no home page exists. Done here rather than in app/page.js so it is a real HTTP redirect (307) through the server
  async redirects() {
    return [
      { source: "/", destination: "/network", permanent: false },
    ];
  },

  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${BACKEND_URL}/api/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
