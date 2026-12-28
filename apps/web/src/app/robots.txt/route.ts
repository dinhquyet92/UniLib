import { origin, textResponse } from '../../features/seo/serve';
import { robots } from '../../features/seo/xml';

export const dynamic = 'force-dynamic'; // theo tên miền của từng trường

export async function GET(request: Request) {
  return textResponse(request, robots(await origin()), 'text/plain; charset=utf-8', 300);
}
