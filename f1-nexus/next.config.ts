import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // A stray lockfile further up the drive makes Turbopack infer the wrong workspace root.
  turbopack: { root: path.resolve(__dirname) },

  async headers() {
    return [
      {
        // Prepped sessions are immutable — the filename changes when the data does.
        source: '/sessions/:file*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
};

export default nextConfig;
