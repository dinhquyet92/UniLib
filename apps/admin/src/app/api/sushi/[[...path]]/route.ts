import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Khoá SUSHI (docs/dac-ta/bao-quan-thong-ke.md, mục 3.7). Chỉ JSON. */
const [one, all] = [proxyTo('/v1/analytics/sushi/clients/'), proxyTo('/v1/analytics/sushi/clients')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
