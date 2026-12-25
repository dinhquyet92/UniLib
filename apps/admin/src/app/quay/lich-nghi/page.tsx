import '../quay.css';
import type { Metadata } from 'next';
import { type ClosedDay, LibraryCalendar } from '../../../components/desk/calendar';
import type { Library } from '../../../components/desk/checkout';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { requireDesk } from '../../../lib/desk';
import { nameOf } from '../../../lib/desk-client';

export const metadata: Metadata = { title: 'Lịch nghỉ' };

export default async function Holidays({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, token, manager } = await requireDesk('/quay/lich-nghi');
  const host = await currentHost();
  const libraries = await callApi<Library[]>(host, '/v1/circulation/libraries', { token });
  const asked = (await searchParams)['co-so'];
  const library = libraries.find(({ id }) => id === asked) ?? libraries[0];
  const days = library ? await callApi<ClosedDay[]>(host, `/v1/circulation/calendar?libraryId=${library.id}`, { token }) : [];
  return (
    <Shell user={user} at="/quay/lich-nghi">
      <div className="head"><h1>Lịch nghỉ</h1></div>
      {libraries.length > 1 && (
        <ul className="filters" aria-label="Cơ sở">
          {libraries.map(({ id, name }) => <li key={id}><a href={`/quay/lich-nghi?co-so=${id}`} aria-current={id === library?.id ? 'true' : undefined}>{nameOf(name)}</a></li>)}
        </ul>
      )}
      {library && <LibraryCalendar key={library.id} libraries={libraries} libraryId={library.id} days={days} manager={manager} />}
    </Shell>
  );
}
