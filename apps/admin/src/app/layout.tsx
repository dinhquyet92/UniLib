import '@fontsource-variable/source-sans-3';
import '@fontsource-variable/source-serif-4';
import '@unilib/ui/tokens.css';
import '@unilib/ui/components.css';
import './globals.css';
import type { Metadata } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { brand } from '../lib/brand';

export async function generateMetadata(): Promise<Metadata> {
  const { libraryName, favicon } = await brand();
  return { ...(favicon && { icons: { icon: `/nhan-dien/${favicon}` } }), title: { default: `Thủ thư · ${libraryName.vi}`, template: `%s · Thủ thư ${libraryName.vi}` }, robots: { index: false } };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const look = await brand();
  const theme = {
    '--primary': look.primaryColor,
    '--accent': look.accentColor,
    '--heading': look.headingFont === 'serif' ? "'Source Serif 4 Variable', serif" : "'Source Sans 3 Variable', sans-serif",
    '--radius': look.corner === 'square' ? '0' : '8px',
  } as CSSProperties;
  return (
    <html lang="vi" style={theme}>
      <body>{children}</body>
    </html>
  );
}
