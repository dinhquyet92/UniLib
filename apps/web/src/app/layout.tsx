import '@fontsource-variable/source-sans-3';
import '@fontsource-variable/source-serif-4';
import '@unilib/ui/tokens.css';
import '@unilib/ui/components.css';
import './globals.css';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { CSSProperties, ReactNode } from 'react';
import { dict, otherLang, pick } from '../i18n';
import { getLang } from '../i18n/server';
import { me } from '../lib/auth';
import { brand } from '../lib/brand';

async function currentPath() {
  return (await headers()).get('x-path') ?? '/';
}

export async function generateMetadata(): Promise<Metadata> {
  const [{ schoolName, libraryName, favicon }, lang] = await Promise.all([brand(), getLang()]);
  const [library, school] = [pick(libraryName, lang), pick(schoolName, lang)];
  return {
    ...(favicon && { icons: { icon: `/nhan-dien/${favicon}` } }),
    title: { default: `${library} · ${school}`, template: `%s · ${library}` },
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [look, user, lang, path] = await Promise.all([brand(), me(), getLang(), currentPath()]);
  const t = dict(lang).nav;
  const [library, school] = [pick(look.libraryName, lang), pick(look.schoolName, lang)];
  const theme = {
    '--primary': look.primaryColor,
    '--accent': look.accentColor,
    '--heading': look.headingFont === 'serif' ? "'Source Serif 4 Variable', serif" : "'Source Sans 3 Variable', sans-serif",
    '--radius': look.corner === 'square' ? '0' : '8px',
  } as CSSProperties;
  return (
    <html lang={lang} style={theme}>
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
                {library}
                <small>{school}</small>
              </span>
            </a>
            <nav aria-label={t.main}>
              <a href={`/${lang}/tim-kiem`}>{t.search}</a>
              <a href="/vi/duyet-kho">{t.browse}</a>
              <a href={`/api/lang?to=${otherLang(lang)}&back=${encodeURIComponent(path)}`} lang={otherLang(lang)} hrefLang={otherLang(lang)} aria-label={t.switchLabel}>{t.switchTo}</a>
              {user ? (
              <>
                <a href="/tai-khoan">{user.name ?? t.guest}</a>
                <form action="/api/auth/logout" method="post">
                  <button type="submit">{t.logout}</button>
                </form>
              </>
            ) : (
              <a className="button" href="/api/auth/login">
                {t.login}
              </a>
            )}
            </nav>
          </div>
        </header>
        {children}
        <footer>
          <div className="wide">{library}, {school}</div>
        </footer>
      </body>
    </html>
  );
}
