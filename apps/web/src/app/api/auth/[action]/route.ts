import { auth } from '../../../../lib/auth';

type Context = { params: Promise<{ action: string }> };

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { action } = await params;
  if (action === 'login') return auth().login(request);
  if (action === 'callback') return auth().callback(request);
  return new Response(null, { status: 404 });
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { action } = await params;
  if (action === 'logout') return auth().logout(request);
  if (action === 'backchannel-logout') return auth().backchannelLogout(request);
  return new Response(null, { status: 404 });
}
