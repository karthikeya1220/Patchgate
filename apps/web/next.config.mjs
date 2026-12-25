/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@ai/harness', '@ai/sandbox'],
  serverExternalPackages: [],
};

export default nextConfig;
