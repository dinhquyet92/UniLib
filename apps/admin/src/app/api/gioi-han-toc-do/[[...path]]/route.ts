import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Giới hạn tốc độ của API (docs/dac-ta/api-cong-khai.md, mục 3.4). Chỉ JSON. */
const [one, all] = [proxyTo('/v1/rate-limit/'), proxyTo('/v1/rate-limit')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
