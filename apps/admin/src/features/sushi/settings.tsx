import { Notice } from '@unilib/ui';
import { callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';
import { SushiClients } from './clients';
import type { SushiSettings } from './types';

export async function Settings({ token }: { token: string }) {
  let data: SushiSettings;
  try {
    data = await callApi(await currentHost(), '/v1/analytics/sushi/clients', { token });
  } catch (error) {
    console.error('Không tải được cấu hình SUSHI:', (error as Error).message);
    return <Notice tone="bad">Chưa tải được cấu hình. Máy chủ có thể đang bận. <a href="/thong-ke/sushi">Thử lại</a></Notice>;
  }
  return <SushiClients {...data} />;
}
