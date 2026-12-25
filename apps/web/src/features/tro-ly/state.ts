import 'server-only';
import { callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';
import type { AssistantState } from './types';

export async function myAssistant(): Promise<AssistantState> {
  return callApi<AssistantState>(await currentHost(), '/v1/assistant/me', { token: (await accessToken()) ?? '' });
}
