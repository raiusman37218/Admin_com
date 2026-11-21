/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  compress: true,
  poweredByHeader: false,
  reactStrictMode: true,
  productionBrowserSourceMaps: false,
  httpAgentOptions: {
    keepAlive: false,
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "color-namer", "react-colorful"],
    proxyTimeout: 120000,
  },
  images: {
    unoptimized: true,
  },
  async redirects() {
    return [
      {
        source: "/admin",
        destination: "/",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
