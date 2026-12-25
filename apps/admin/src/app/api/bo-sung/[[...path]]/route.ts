import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

const [one, all] = [proxyTo('/v1/acquisitions/'), proxyTo('/v1/acquisitions')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : all)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
