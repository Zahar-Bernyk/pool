/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Payment return links can contain a private ticket identifier.
  async headers() {
    return ['/booking', '/hotel'].map(source => ({
      source, headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
    }));
  },
  async rewrites() {
    return [
      // Головна сторінка статичного сайту обслуговується на корені "/"
      // без зміни адреси. Дизайн сайту не змінюється.
      { source: '/', destination: '/index.html' },
    ];
  },
};

module.exports = nextConfig;
