import '@fontsource-variable/source-sans-3';
import '@fontsource-variable/source-serif-4';
import '@unilib/ui/tokens.css';
import '@unilib/ui/components.css';
import './globals.css';
import type { Metadata } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { me } from '../lib/auth';
import { brand } from '../lib/brand';

export async function generateMetadata(): Promise<Metadata> {
  const { schoolName, libraryName, favicon } = await brand();
  return {
    ...(favicon && { icons: { icon: `/nhan-dien/${favicon}` } }),
    title: { default: `${libraryName.vi} · ${schoolName.vi}`, template: `%s · ${libraryName.vi}` },
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [look, user] = await Promise.all([brand(), me()]);
  const theme = {
    '--primary': look.primaryColor,
    '--accent': look.accentColor,
    '--heading': look.headingFont === 'serif' ? "'Source Serif 4 Variable', serif" : "'Source Sans 3 Variable', sans-serif",
    '--radius': look.corner === 'square' ? '0' : '8px',
  } as CSSProperties;
  return (
    <html lang="vi" style={theme}>
      <body>
        <header>
          <div className="wide">
            <a className="brand" href="/">
              {look.logo ? (
                <img src={`/nhan-dien/${look.logo}`} alt="" style={{ height: 50, maxWidth: 150, objectFit: 'contain' }} />
              ) : (
                <svg width="44" height="50" viewBox="0 0 44 50" aria-hidden="true">
                  <path d="M2 2 H42 V28 Q42 42 22 48 Q2 42 2 28 Z" fill="var(--primary)" />
                  <path d="M9 16 Q16 12 22 17 Q28 12 35 16 V31 Q28 27 22 32 Q16 27 9 31 Z" fill="#fff" />
                  <path d="M22 17 V32" stroke="var(--primary)" strokeWidth="2" />
                </svg>
              )}
              <span>
                {look.libraryName.vi}
                <small>{look.schoolName.vi}</small>
              </span>
            </a>
            <nav aria-label="Chính">
              <a href="/vi/tim-kiem">Tìm tài liệu</a>
              <a href="/vi/duyet-kho">Duyệt kho</a>
              {user ? (
              <>
                <a href="/tai-khoan">{user.name ?? 'Khách'}</a>
                <form action="/api/auth/logout" method="post">
                  <button type="submit">Đăng xuất</button>
                </form>
              </>
            ) : (
              <a className="button" href="/api/auth/login">
                Đăng nhập
              </a>
            )}
            </nav>
          </div>
        </header>
        {children}
        <footer>
          <div className="wide">{look.libraryName.vi}, {look.schoolName.vi}</div>
        </footer>
      </body>
    </html>
  );
}
