import '../quay.css';
import type { Metadata } from 'next';
import type { Library } from '../../../components/desk/checkout';
import { type Rule, Rules, TryRule } from '../../../components/desk/rules';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { requireDesk } from '../../../lib/desk';

export const metadata: Metadata = { title: 'Luật mượn' };

export default async function LoanRules() {
  const { user, token, manager } = await requireDesk('/quay/luat');
  const host = await currentHost();
  const [rules, libraries] = await Promise.all([
    callApi<Rule[]>(host, '/v1/circulation/rules', { token }),
    callApi<Library[]>(host, '/v1/circulation/libraries', { token }),
  ]);
  return (
    <Shell user={user} at="/quay/luat">
      <div className="head"><h1>Luật mượn</h1></div>
      {rules.length === 0 && <p className="alert" role="alert">Trường chưa có luật mượn nào nên chưa cho mượn được. Hãy thêm ít nhất một dòng áp cho mọi cơ sở, mọi nhóm.</p>}
      <Rules rules={rules} libraries={libraries} manager={manager} />
      <TryRule />
    </Shell>
  );
}
