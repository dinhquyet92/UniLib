import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  redirects: async () => [
    // Địa chỉ kiểu DSpace mà LMS dùng khi tài liệu chưa có handle.
    { source: '/items/:id([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})', destination: '/vi/tai-lieu/:id', statusCode: 301 },
  ],
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=()' },
        // Bản tối thiểu; chính sách nội dung đầy đủ làm cùng các trang thật.
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'none'; object-src 'none'" },
      ],
    },
    { source: '/pdfjs/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
  ],
};
export default config;
