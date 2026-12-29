import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path: string[] }> };

const PARTS = ['vendors', 'fiscal-years', 'funds', 'invoices', 'orders'];
const forward = proxyTo('/v1/');
/** Chỉ mở các phần của màn hình này, cộng việc gán quỹ cho đề nghị mua. */
const handle = async (request: Request, context: Context) => {
  const { path } = await context.params;
  const allowed = PARTS.includes(path[0]!) || (path.length === 4 && path[0] === 'acquisitions' && path[1] === 'requests' && path[3] === 'fund');
  return allowed ? forward(request, context) : Response.json({}, { status: 404 });
};
export { handle as GET, handle as POST, handle as PUT };
