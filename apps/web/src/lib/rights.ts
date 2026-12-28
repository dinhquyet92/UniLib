import 'server-only';
import { ApiError, callApi } from './api';
import { currentHost } from './auth';

export type AccessState = 'open' | 'embargoed' | 'restricted' | 'metadata_only';

export interface Licence {
  readonly name: string;
  readonly basis: string;
  readonly rightsUri: string | null;
  readonly statement: Readonly<Record<string, string>> | null;
  readonly holder: string | null;
}
export interface FileRights {
  readonly label: string;
  readonly status: AccessState;
  readonly embargoUntil: string | null;
  readonly licence: Licence | null;
}
export interface Rights {
  readonly status: AccessState;
  readonly embargoUntil: string | null;
  /** Hôm nay theo máy chủ API (giờ Việt Nam). Số ngày còn lại tính từ đây, không dùng đồng hồ trình duyệt. */
  readonly today: string;
  readonly files: FileRights[];
}

/** null: tài liệu không công khai, hoặc không lấy được lúc này (trang tài liệu vẫn hiện, chỉ thiếu khối Giấy phép). */
export async function rightsOf(id: string): Promise<Rights | null> {
  try {
    return await callApi<Rights>(await currentHost(), `/v1/instances/${id}/rights`);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) console.error('Không lấy được giấy phép:', (error as Error).message);
    return null;
  }
}
