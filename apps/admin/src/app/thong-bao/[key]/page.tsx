import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import { TemplateForm } from '../../../features/thong-bao/template-form';
import styles from '../../../features/thong-bao/thong-bao.module.css';
import { NOTIFICATION_ADMIN, type Template } from '../../../features/thong-bao/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Mẫu thư' };

export default async function TemplatePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!/^[a-z_]+$/.test(key)) notFound();
  const { user, token } = await requireRole(NOTIFICATION_ADMIN, `/thong-bao/${key}`);
  const { templates } = await callApi<{ templates: Template[] }>(await currentHost(), '/v1/notifications/templates', { token });
  const template = templates.find((one) => one.key === key);
  if (!template) notFound();
  return (
    <Shell user={user} at="/thong-bao">
      <p className="back"><Link href="/thong-bao">Thông báo</Link></p>
      <div className="head"><h1>{template.label}</h1></div>
      <p className="muted lead">{template.about}</p>
      <section className="panel tinted" aria-labelledby="cho-dien">
        <h2 id="cho-dien">Chỗ điền dùng được</h2>
        <ul className={styles.vars}>
          {template.vars.map(({ name, about }) => <li key={name}><code>{`{{${name}}}`}</code> {about}</li>)}
        </ul>
        <p className="hint">Khi gửi, máy thay chỗ điền bằng giá trị thật. Thư không có nhan đề sách, vì hộp thư có thể bị người khác thấy.</p>
      </section>
      {template.wordings.map((wording) => <TemplateForm key={wording.lang} template={template.key} wording={wording} />)}
    </Shell>
  );
}
