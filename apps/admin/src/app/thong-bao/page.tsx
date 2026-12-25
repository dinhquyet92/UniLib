import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../components/shell';
import styles from '../../features/thong-bao/thong-bao.module.css';
import { LANG_NAMES, NOTIFICATION_ADMIN, type Status, type Template } from '../../features/thong-bao/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Thông báo' };

const at = (iso: string) =>
  new Intl.DateTimeFormat('vi', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));

/** Tình trạng gửi email và các mẫu thư (docs/dac-ta/notification.md). Không có tên hay địa chỉ người nhận. */
export default async function Notifications() {
  const { user, token } = await requireRole(NOTIFICATION_ADMIN, '/thong-bao');
  const host = await currentHost();
  const [status, { templates }] = await Promise.all([
    callApi<Status>(host, '/v1/notifications/status', { token }),
    callApi<{ templates: Template[] }>(host, '/v1/notifications/templates', { token }),
  ]);
  const { week } = status;
  return (
    <Shell user={user} at="/thong-bao">
      <div className="head"><h1>Thông báo qua email</h1></div>
      {!status.enabled && <p className="notice">Đang tắt, bạn đọc chưa nhận được thư nào. Quản trị trường bật ở mục Tính năng.</p>}
      {!status.server && <p className="notice">Chưa có máy chủ thư. Hãy nhờ người vận hành khai máy chủ thư của trường, nếu không thư sẽ bị bỏ sau 48 giờ.</p>}
      <section className="panel" aria-labelledby="tuan">
        <h2 id="tuan">7 ngày qua</h2>
        <dl className={styles.week}>
          <div><dt>Đã gửi</dt><dd>{week.sent}</dd></div>
          <div><dt>Đang chờ</dt><dd>{week.waiting}</dd></div>
          <div><dt>Không gửi được</dt><dd>{week.failed}</dd></div>
          <div><dt>Không cần gửi</dt><dd>{week.skipped}</dd></div>
        </dl>
        <p className="hint">Không cần gửi: bạn đọc đã tắt email, chưa có địa chỉ, hoặc việc đã xong trước khi thư đi. Một thư có thể gộp nhiều thông báo.</p>
        {status.errors.length > 0 && (
          <>
            <h3>Lỗi gần đây</h3>
            <ul>
              {status.errors.map((error) => <li key={error.message}>{error.message} ({error.count} thông báo, gần nhất lúc {at(error.lastAt)})</li>)}
            </ul>
          </>
        )}
      </section>
      <section className="panel" aria-labelledby="mau">
        <h2 id="mau">Mẫu thư</h2>
        <ul className="records">
          {templates.map((template) => {
            const edited = template.wordings.filter(({ custom }) => custom).map(({ lang }) => LANG_NAMES[lang].toLowerCase());
            return (
              <li key={template.key}>
                <div>
                  <h2><Link href={`/thong-bao/${template.key}`}>{template.label}</Link></h2>
                  <p>{template.about}</p>
                </div>
                <div className="record-side"><span className="tag">{edited.length ? `Đã sửa ${edited.join(', ')}` : 'Mẫu gốc'}</span></div>
              </li>
            );
          })}
        </ul>
      </section>
    </Shell>
  );
}
