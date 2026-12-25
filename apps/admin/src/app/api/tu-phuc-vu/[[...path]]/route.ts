import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Trạm tự mượn (docs/dac-ta/inventory.md, mục 2). */
const [one, all] = [proxyTo('/v1/self-service/stations/'), proxyTo('/v1/self-service/stations')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
