import '@fontsource-variable/source-sans-3';
import '@fontsource-variable/source-serif-4';
import './globals.css';
import type { Metadata } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { me } from '../lib/auth';
import { brand } from '../lib/brand';

export async function generateMetadata(): Promise<Metadata> {
  const { schoolName, libraryName } = await brand();
  return { title: `${libraryName.vi} · ${schoolName.vi}` };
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
          <a className="brand" href="/">
            <small>{look.schoolName.vi}</small>
            {look.libraryName.vi}
          </a>
          <nav aria-label="Tài khoản">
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
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
