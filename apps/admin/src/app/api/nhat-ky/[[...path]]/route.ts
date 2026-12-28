import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Nhật ký thao tác (docs/dac-ta/api-cong-khai.md, mục 3.9): xem và xuất CSV. Chỉ đọc. */
const [one, all] = [proxyTo('/v1/audit/'), proxyTo('/v1/audit')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET };
