/** @type {import('next').NextConfig} */
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/+$/, '')

const nextConfig = {
  // Only the hosted web copy (scripts/fly-deploy.sh) sets a base path; the APK and dev use none.
  ...(basePath ? { basePath } : {}),
  output: 'export', // Required for Capacitor — produces out/
  trailingSlash: true, // Required for static export routing
  images: { unoptimized: true }, // No Next.js image server in static mode
  reactStrictMode: false,
  // Shared org configuration lives in credo-ui/shared and src/config (one mapping for API and both apps).
  experimental: { externalDir: true },
  // Dev server only: 127.0.0.1 keeps its own storage, so a test sign-in leaves localhost's saved accounts alone.
  allowedDevOrigins: ['127.0.0.1'],
  webpack: (config, { isServer }) => {
    const path = require('path')
    // Shared screens live outside this app, so their imports resolve here.
    config.resolve.modules = [path.resolve(__dirname, 'node_modules'), ...(config.resolve.modules || [])]
    // One copy of React and TanStack Query for pages + shared screens. Two copies mean the
    // PersistQueryClientProvider in _app and useQuery on Home/Jobs share no context, and the
    // phone shows "Application error… loading localhost" after sign-in (Capgo 1.0.110).
    config.resolve.alias.react = path.dirname(require.resolve('react/package.json'))
    config.resolve.alias['@tanstack/react-query'] = path.dirname(
      require.resolve('@tanstack/react-query/package.json')
    )
    config.resolve.alias['@tanstack/query-core'] = path.dirname(
      require.resolve('@tanstack/query-core/package.json')
    )
    config.resolve.alias['@tanstack/react-query-persist-client'] = path.dirname(
      require.resolve('@tanstack/react-query-persist-client/package.json')
    )
    config.resolve.alias['@tanstack/query-async-storage-persister'] = path.dirname(
      require.resolve('@tanstack/query-async-storage-persister/package.json')
    )
    if (isServer) {
      // One Mantine for the page and the shared screens, or the theme provider is not found.
      config.externals = [
        ({ request }, callback) =>
          /^@mantine\/[^/]+$|^@tabler\/icons-react$/.test(request || '') ? callback(null, `commonjs ${request}`) : callback(),
        ...(Array.isArray(config.externals) ? config.externals : [config.externals].filter(Boolean)),
      ]
    }
    return config
  },
}

module.exports = nextConfig
