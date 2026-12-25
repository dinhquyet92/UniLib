import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Kiểm kê kho (docs/dac-ta/inventory.md, mục 5). */
const [one, all] = [proxyTo('/v1/inventory/sessions/'), proxyTo('/v1/inventory/sessions')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
