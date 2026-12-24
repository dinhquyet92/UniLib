import type { ReactNode } from 'react';
import { hasRole, type Me } from '../lib/auth';
import { ROLE as PATRON_RECORDS } from '../lib/account-issues';
import { TENANT_ADMIN } from '../lib/tenant-admin';
import { brand } from '../lib/brand';

/** Mỗi chỗ hiện cho vai trò làm được việc ở đó. Ẩn chỉ để gọn; API vẫn tự xét quyền. */
const PLACES = [
  { href: '/bien-muc', label: 'Biểu ghi', role: 'cataloger' },
  { href: '/bien-muc/moi', label: 'Thêm biểu ghi', role: 'cataloger' },
  { href: '/bien-muc/nhap-marc', label: 'Nhập tệp MARC', role: 'cataloger' },
  { href: '/bien-muc/nhap-bang-tinh', label: 'Nhập bảng tính', role: 'cataloger' },
  { href: '/bien-muc/bo-suu-tap', label: 'Bộ sưu tập', role: 'cataloger' },
  { href: '/luan-van', label: 'Luận văn', role: 'repository_manager' },
  { href: '/tai-khoan-chua-khop', label: 'Tài khoản chưa khớp', role: PATRON_RECORDS },
  { href: '/cau-hinh/phan-quyen', label: 'Phân quyền', role: TENANT_ADMIN },
  { href: '/cau-hinh/dang-nhap', label: 'Đăng nhập', role: TENANT_ADMIN },
  { href: '/cau-hinh/nhan-dien', label: 'Nhận diện', role: TENANT_ADMIN },
  { href: '/cau-hinh/khoa', label: 'Danh mục khoa', role: TENANT_ADMIN },
];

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
        <ul>
          {PLACES.filter(({ role }) => hasRole(user, role)).map(({ href, label }) => (
            <li key={href}><a href={href} aria-current={href === at ? 'page' : undefined}>{label}</a></li>
          ))}
        </ul>
        <div className="shell-user">
          <span>{user.name}</span>
          <form action="/api/auth/logout" method="post"><button type="submit">Đăng xuất</button></form>
        </div>
      </nav>
      <main id="noi-dung" tabIndex={-1}>{children}</main>
    </div>
  );
}
