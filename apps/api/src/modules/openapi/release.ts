import { readFileSync } from 'node:fs';

/** Phiên bản phát hành đọc từ apps/api/package.json (src/ và dist/ cùng độ sâu). */
export const release = (): string => (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
