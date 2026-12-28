/**
 * Component bố cục dùng chung (docs/dac-ta/giao-dien-thong-nhat.md, mục 4 và 5.2).
 * Chỉ có component chạy được ở máy chủ (không hook, không trạng thái); phần cần trình duyệt (hộp thoại, toast) làm riêng.
 * Lớp CSS có tiền tố `ul-` để không đụng kiểu cũ của từng ứng dụng.
 */
import type { ReactNode } from 'react';

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info';

export interface Crumb { readonly label: string; readonly href?: string }

export function Breadcrumb({ items }: { items: readonly Crumb[] }) {
  return (
    <nav aria-label="Vị trí">
      <ol className="ul-crumbs">
        {items.map(({ label, href }, index) => (
          <li key={label} aria-current={index === items.length - 1 ? 'page' : undefined}>{href && index < items.length - 1 ? <a href={href}>{label}</a> : label}</li>
        ))}
      </ol>
    </nav>
  );
}

/** Đầu trang: đường dẫn, tiêu đề một, hành động chính ở bên phải. Mỗi trang đúng một `PageHead`. */
export function PageHead({ title, crumbs, actions, lead }: { title: string; crumbs?: readonly Crumb[]; actions?: ReactNode; lead?: ReactNode }) {
  return (
    <header className="ul-pagehead">
      {crumbs && crumbs.length > 0 && <Breadcrumb items={crumbs} />}
      <div className="ul-pagehead-row">
        <h1>{title}</h1>
        {actions && <div className="ul-actions">{actions}</div>}
      </div>
      {lead && <p className="ul-lead">{lead}</p>}
    </header>
  );
}

export interface TabItem { readonly label: string; readonly href: string; readonly current?: boolean; readonly count?: number }

/** Tab chuyển trạng thái bằng liên kết (có địa chỉ riêng, bấm lùi được), không phải nút. */
export function Tabs({ label, items }: { label: string; items: readonly TabItem[] }) {
  return (
    <nav aria-label={label}>
      <ul className="ul-tabs">
        {items.map(({ label: text, href, current, count }) => (
          <li key={href}>
            <a href={href} aria-current={current ? 'page' : undefined}>
              {text}
              {count !== undefined && count > 0 && <> <span className="ul-count">{count}</span></>}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function Tag({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`ul-tag ul-${tone}`}>{children}</span>;
}

/** Thông báo trong trang. `bad` dùng role="alert", còn lại role="status". */
export function Notice({ tone = 'warn', children }: { tone?: Exclude<Tone, 'neutral'>; children: ReactNode }) {
  return <div className={`ul-notice ul-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>{children}</div>;
}

export function Tile({ value, label, hint, tone }: { value: ReactNode; label: string; hint?: string; tone?: Exclude<Tone, 'neutral'> }) {
  return (
    <div className="ul-tile">
      <b>{value}</b>
      <span>{label}</span>
      {hint && <i className={tone ? `ul-hint-${tone}` : undefined}>{hint}</i>}
    </div>
  );
}

export function Tiles({ children }: { children: ReactNode }) {
  return <div className="ul-tiles">{children}</div>;
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="ul-filterbar" role="search">{children}</div>;
}

/** Trang rỗng: nói vì sao rỗng và việc tiếp theo, không chỉ "Không có dữ liệu". */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="ul-empty">
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action && <div className="ul-actions">{action}</div>}
    </div>
  );
}

export function DescriptionList({ items }: { items: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="ul-kv">
      {items.map(([term, value]) => (
        <div key={term}><dt>{term}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

export interface Step { readonly label: string; readonly state: 'done' | 'now' | 'todo' }

export function Stepper({ steps, label }: { steps: readonly Step[]; label: string }) {
  return (
    <ol className="ul-steps" aria-label={label}>
      {steps.map(({ label: text, state }) => (
        <li key={text} className={`ul-step-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
          {text}{state === 'done' && <span className="ul-vh"> (xong)</span>}
        </li>
      ))}
    </ol>
  );
}

/** Phân trang theo địa chỉ: `href(trang)` trả về đường dẫn của trang đó. Trang bắt đầu từ 1. */
export function Pager({ page, pageSize, total, href }: { page: number; pageSize: number; total: number; href: (page: number) => string }) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className="ul-pager" aria-label="Phân trang">
      <span>{total === 0 ? 'Không có mục nào' : `${from} đến ${to} trong ${total.toLocaleString('vi-VN')}`}</span>
      <span className="ul-actions">
        {page > 1 ? <a className="ul-btn sm" href={href(page - 1)} rel="prev">Trước</a> : <span className="ul-btn sm" aria-disabled="true">Trước</span>}
        {page < last ? <a className="ul-btn sm" href={href(page + 1)} rel="next">Sau</a> : <span className="ul-btn sm" aria-disabled="true">Sau</span>}
      </span>
    </nav>
  );
}

/**
 * Mẫu "Danh sách" (mục 5.2, mẫu 1): đầu trang, tab trạng thái, thanh lọc, nội dung (bảng hoặc danh sách), phân trang.
 * Trang chỉ điền các phần; thứ tự và khoảng cách do mẫu quyết.
 */
export function ListPage({ title, crumbs, actions, lead, tabs, filters, children, pager }: {
  title: string; crumbs?: readonly Crumb[]; actions?: ReactNode; lead?: ReactNode;
  tabs?: ReactNode; filters?: ReactNode; children: ReactNode; pager?: ReactNode;
}) {
  return (
    <div className="ul-page">
      <PageHead title={title} crumbs={crumbs} actions={actions} lead={lead} />
      {tabs}
      {filters}
      <div className="ul-content">{children}</div>
      {pager}
    </div>
  );
}

/** Mẫu "Chi tiết" (mẫu 2): đầu trang + tab, nội dung chính bên trái, cột phụ (thông tin, thao tác phụ) bên phải. */
export function DetailPage({ title, crumbs, actions, status, tabs, children, aside }: {
  title: string; crumbs?: readonly Crumb[]; actions?: ReactNode; status?: ReactNode; tabs?: ReactNode; children: ReactNode; aside?: ReactNode;
}) {
  return (
    <div className="ul-page">
      <PageHead title={title} crumbs={crumbs} actions={actions} lead={status} />
      {tabs}
      <div className="ul-two">
        <div className="ul-main">{children}</div>
        {aside && <aside className="ul-aside">{aside}</aside>}
      </div>
    </div>
  );
}

/** Mẫu "Biểu mẫu" (mẫu 3): một cột hẹp. Nút chính nằm ở `footer`. */
export function FormPage({ title, crumbs, lead, children, footer }: { title: string; crumbs?: readonly Crumb[]; lead?: ReactNode; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="ul-page">
      <PageHead title={title} crumbs={crumbs} lead={lead} />
      <div className="ul-form">
        {children}
        <div className="ul-actions ul-form-foot">{footer}</div>
      </div>
    </div>
  );
}

/** Mẫu "Báo cáo" (mẫu 4): bộ lọc, hàng chỉ số, biểu đồ, bảng, nút xuất. */
export function ReportPage({ title, crumbs, actions, filters, tiles, children }: {
  title: string; crumbs?: readonly Crumb[]; actions?: ReactNode; filters?: ReactNode; tiles?: ReactNode; children: ReactNode;
}) {
  return (
    <div className="ul-page">
      <PageHead title={title} crumbs={crumbs} actions={actions} />
      {filters}
      {tiles}
      <div className="ul-content">{children}</div>
    </div>
  );
}
