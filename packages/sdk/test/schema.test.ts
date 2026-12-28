import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('kiểu sinh từ spec', () => {
  it('src/schema.ts khớp openapi.json (chạy `pnpm --filter @unilib/sdk gen` nếu hỏng)', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'sdk-')), 'schema.ts');
    execFileSync('pnpm', ['exec', 'openapi-typescript', 'openapi.json', '-o', out], { cwd: new URL('..', import.meta.url), stdio: 'pipe' });
    expect(readFileSync(out, 'utf8')).toBe(readFileSync(new URL('../src/schema.ts', import.meta.url), 'utf8'));
  });
});
