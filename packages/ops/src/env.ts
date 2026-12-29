import { readFileSync } from 'node:fs';

/**
 * `X_FILE=/đường/dẫn` nạp nội dung tệp vào `X` (khi `X` chưa đặt), để bí mật nằm ở tệp thay vì biến môi trường
 * (không lộ qua `docker inspect`). Bỏ đúng một dấu xuống dòng cuối. Chỉ áp cho các biến chứa bí mật dưới đây
 * (và `OPS_FILE_VARS=A,B` thêm biến khác): `PIP_CONFIG_FILE`, `KUBECONFIG_FILE`... của môi trường không được đụng tới.
 */
export const FILE_VARS = ['DATABASE_URL', 'MEDIA_GATEWAY_KEY', 'AUTH_FAILURE_KEY', 'S3_ADMIN_KEY', 'S3_ADMIN_SECRET', 'VALKEY_URL', 'OPENSEARCH_URL', 'SIP_PASSWORD'];

export function loadFileEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = [];
  const names = [...FILE_VARS, ...(env.OPS_FILE_VARS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];
  for (const name of names) {
    const key = `${name}_FILE`;
    const path = env[key];
    if (!path || env[name]) continue;
    try {
      env[name] = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
      loaded.push(name);
    } catch (error) {
      throw new Error(`${key}: không đọc được ${path}: ${(error as NodeJS.ErrnoException).code ?? 'lỗi'}`);
    }
  }
  return loaded;
}

/** Biến phải khai và không được trỏ về máy này, theo từng dịch vụ (docs/dac-ta/cai-dat-van-hanh.md mục 3.4). */
export const REMOTE_VARS: Readonly<Record<string, readonly string[]>> = {
  api: ['DATABASE_URL', 'S3_ENDPOINT', 'CLAMD_HOST'],
  worker: ['DATABASE_URL', 'S3_ENDPOINT', 'CLAMD_HOST', 'OPENSEARCH_URL'],
  web: ['API_URL', 'VALKEY_URL'],
  admin: ['API_URL', 'VALKEY_URL'],
  'media-gateway': ['API_URL', 'S3_ENDPOINT'],
};

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;

function hostOf(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return value; // CLAMD_HOST là tên máy trần
  }
}

/**
 * Máy thật không được chạy bằng địa chỉ mặc định của máy phát triển. Liệt kê TẤT CẢ biến sai một lượt.
 * `ALLOW_HTTP=1` (máy phát triển, bài thử) bỏ qua; `OPS_ALLOW_LOOPBACK=A,B` cho phép riêng từng biến (cùng pod).
 */
export function loopbackProblems(service: string | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!service || env.ALLOW_HTTP === '1') return [];
  const allowed = new Set((env.OPS_ALLOW_LOOPBACK ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const problems: string[] = [];
  for (const name of REMOTE_VARS[service] ?? []) {
    if (allowed.has(name)) continue;
    const value = env[name];
    if (!value) problems.push(`${name}: chưa khai`);
    else if (LOOPBACK.test(hostOf(value))) problems.push(`${name}: trỏ về máy này (${hostOf(value)})`);
  }
  return problems;
}
