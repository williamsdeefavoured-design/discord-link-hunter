
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  transpilePackages: [
    '@discord-link-hunter/config',
    '@discord-link-hunter/core',
  ],

  webpack: (config) => {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
      '.cjs': ['.cts', '.cjs'],
    };

    return config;
  },

  // /api/* and /health are handled by server-only route handlers.
  // Never expose a shared API secret through a browser-facing rewrite.
};

export default nextConfig;
