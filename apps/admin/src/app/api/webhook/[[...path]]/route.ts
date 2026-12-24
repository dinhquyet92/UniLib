import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Nơi nhận webhook (docs/dac-ta/events.md, mục 4). Chỉ JSON. */
const [one, all] = [proxyTo('/v1/webhooks/'), proxyTo('/v1/webhooks')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
