import '../quay.css';
import type { Metadata } from 'next';
import type { Library } from '../../../components/desk/checkout';
import { type Transfer, Transfers } from '../../../components/desk/transfers';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { requireDesk } from '../../../lib/desk';
import { nameOf } from '../../../lib/desk-client';

export const metadata: Metadata = { title: 'Điều chuyển' };

export default async function TransfersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, token, manager } = await requireDesk('/quay/dieu-chuyen');
  const host = await currentHost();
  const libraries = (await callApi<Library[]>(host, '/v1/circulation/libraries', { token })).filter(({ desk }) => desk);
  const asked = (await searchParams)['co-so'];
  const library = libraries.find(({ id }) => id === asked) ?? libraries[0];
  const rows = library ? await callApi<Transfer[]>(host, `/v1/circulation/transfers?libraryId=${library.id}`, { token }) : [];
  return (
    <Shell user={user} at="/quay/dieu-chuyen">
      <div className="head"><h1>Điều chuyển</h1></div>
      {libraries.length > 1 && (
        <ul className="filters" aria-label="Cơ sở">
          {libraries.map(({ id, name }) => <li key={id}><a href={`/quay/dieu-chuyen?co-so=${id}`} aria-current={id === library?.id ? 'true' : undefined}>{nameOf(name)}</a></li>)}
        </ul>
      )}
      {library && <Transfers key={library.id} libraryId={library.id} rows={rows} manager={manager} />}
    </Shell>
  );
}
