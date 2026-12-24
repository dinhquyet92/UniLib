import '../quay.css';
import type { Metadata } from 'next';
import type { Library } from '../../../components/desk/checkout';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { requireDesk } from '../../../lib/desk';
import { date, nameOf } from '../../../lib/desk-client';

export const metadata: Metadata = { title: 'Sách chờ lấy' };

interface Ready { id: string; pickupUntil: string; fullName: string; code: string | null; barcode: string; title: string; expired: boolean }

export default async function WaitingShelf({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, token } = await requireDesk('/quay/cho-lay');
  const host = await currentHost();
  const libraries = (await callApi<Library[]>(host, '/v1/circulation/libraries', { token })).filter(({ desk }) => desk);
  const asked = (await searchParams)['co-so'];
  const library = libraries.find(({ id }) => id === asked) ?? libraries[0];
  const rows = library ? await callApi<Ready[]>(host, `/v1/circulation/holds?libraryId=${library.id}`, { token }) : [];
  return (
    <Shell user={user} at="/quay/cho-lay">
      <div className="head"><h1>Sách chờ lấy</h1></div>
      {libraries.length > 1 && (
        <ul className="filters" aria-label="Cơ sở">
          {libraries.map(({ id, name }) => <li key={id}><a href={`/quay/cho-lay?co-so=${id}`} aria-current={id === library?.id ? 'true' : undefined}>{nameOf(name)}</a></li>)}
        </ul>
      )}
      {rows.length === 0 ? <p className="empty">Không có sách nào đang giữ chờ bạn đọc đến lấy.</p> : (
        <div className="scroll ready-list" tabIndex={0} role="region" aria-label="Sách đang giữ">
          <table>
            <thead><tr><th scope="col">Mã vạch</th><th scope="col">Nhan đề</th><th scope="col">Giữ cho</th><th scope="col">Giữ đến hết</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.barcode}</th>
                  <td>{row.title}</td>
                  <td>{row.fullName}{row.code && ` (${row.code})`}</td>
                  <td className={row.expired ? 'expired' : undefined}>{date(row.pickupUntil)}{row.expired && ' · quá hạn, sắp chuyển người kế tiếp'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Shell>
  );
}
