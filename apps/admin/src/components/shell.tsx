import type { ReactNode } from 'react';
import type { Me } from '../lib/auth';
import { FEATURES } from '../features.generated';
import { brand } from '../lib/brand';
import { byOrder, holds, NAV_GROUPS } from '../lib/feature';

/** Mỗi tính năng tự khai mục của mình ở features/<tên>/feature.ts, không thêm vào đây. */
const PLACES = FEATURES.flatMap(({ nav }) => nav).sort(byOrder);

export function Crest() {
  return (
    <svg width="32" height="36" viewBox="0 0 44 50" aria-hidden="true">
      <path d="M2 2 H42 V28 Q42 42 22 48 Q2 42 2 28 Z" fill="var(--accent)" />
      <path d="M9 16 Q16 12 22 17 Q28 12 35 16 V31 Q28 27 22 32 Q16 27 9 31 Z" fill="var(--primary)" />
      <path d="M22 17 V32" stroke="var(--accent)" strokeWidth="2" />
    </svg>
  );
}

export async function Shell({ user, at, children }: { user: Me; at: string; children: ReactNode }) {
  const { libraryName } = await brand();
  return (
    <div className="shell">
      <a className="skip" href="#noi-dung">Tới nội dung</a>
      <nav aria-label="Nghiệp vụ">
        <div className="shell-name"><Crest />{libraryName.vi}</div>
        {NAV_GROUPS.map(({ id, label }) => {
          const places = PLACES.filter((place) => place.group === id && holds(user, place.roles));
          if (!places.length) return null;
          return (
            <details key={id} className="nav-group" open>
              <summary>{label}</summary>
              <ul>
                {places.map(({ href, label: text }) => (
                  <li key={href}><a href={href} aria-current={href === at ? 'page' : undefined}>{text}</a></li>
                ))}
              </ul>
            </details>
          );
        })}
        <div className="shell-user">
          <span>{user.name}</span>
          <form action="/api/auth/logout" method="post"><button type="submit">Đăng xuất</button></form>
        </div>
      </nav>
      <main id="noi-dung" tabIndex={-1}>{children}</main>
    </div>
  );
}
