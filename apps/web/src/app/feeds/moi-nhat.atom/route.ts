import { serveFeed } from '../../../features/seo/feed';

export const dynamic = 'force-dynamic'; // theo tên miền của từng trường

export const GET = (request: Request) => serveFeed(request, null, 'atom');
