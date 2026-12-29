import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Khai máy gọi API công khai (docs/dac-ta/api-cong-khai.md, mục 3.6). Chỉ JSON. */
const [one, all] = [proxyTo('/v1/api-clients/'), proxyTo('/v1/api-clients')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
