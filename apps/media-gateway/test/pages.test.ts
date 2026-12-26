import { randomBytes } from 'node:crypto';
import { KeyRing } from '@unilib/storage';
import { describe, expect, it } from 'vitest';
import type { PageGrant } from '../src/api.js';
import { DekCache, Keys, stamp } from '../src/pages.js';
import { pageImage } from './pages-fixture.js';

describe('Khoá dữ liệu trong bộ nhớ', () => {
  it('Hết hạn sau 60 giây và được xoá sạch', () => {
    let now = 1_000;
    const cache = new DekCache(() => now);
    const dek = Buffer.alloc(32, 7);
    cache.set('x:1', dek);
    now += 59_000;
    expect(cache.get('x:1')).toBe(dek);
    now += 1_001;
    expect(cache.get('x:1')).toBeNull();
    expect(dek.equals(Buffer.alloc(32))).toBe(true);
    expect(cache.size).toBe(0);
  });

  it('Có trần số mục: đầy thì bỏ mục cũ nhất', () => {
    const cache = new DekCache(() => 0);
    for (let i = 0; i < 700; i++) cache.set(`k${i}`, Buffer.alloc(32, 1));
    expect(cache.size).toBeLessThanOrEqual(500);
    expect(cache.get('k0')).toBeNull();
    expect(cache.get('k699')).not.toBeNull();
  });

  it('Mở DEK một lần rồi dùng lại; nhầm tệp hoặc nhầm trường thì lỗi', async () => {
    const ring = new KeyRing(new Map([[1, randomBytes(32)]]));
    const [tenant, file] = ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000f1'];
    const { dek, wrapped } = ring.newDek(tenant!, file!);
    const grant = {
      fileId: file, tenantId: tenant, kekVersion: 1, nonce: wrapped.nonce.toString('base64'), wrapped: wrapped.wrapped.toString('base64'),
    } as PageGrant;
    const keys = new Keys('/không/có/thư/mục', ring);
    expect((await keys.dek(grant)).equals(dek)).toBe(true);
    expect(keys.cached).toBe(1);
    await expect(new Keys('/x', ring).dek({ ...grant, tenantId: '00000000-0000-0000-0000-000000000002' })).rejects.toThrow();
  });
});

describe('Đóng dấu', () => {
  it('Cùng trang, chữ khác thì ảnh khác; giữ nguyên kích thước', async () => {
    const page = await pageImage(1);
    const [x, y] = await Promise.all([stamp(page, 'BD-AAAAAAAA · 2026-12-26 10:00 · abc123'), stamp(page, 'BD-BBBBBBBB · 2026-12-26 10:00 · abc123')]);
    expect(x.image.equals(y.image)).toBe(false);
    expect([x.width, x.height]).toEqual([620, 801]);
    expect(x.image.equals(page)).toBe(false);
  });

  it('Chữ có ký tự đặc biệt không phá được hình', async () => {
    const out = await stamp(await pageImage(1), '<script>"&\'</script>');
    expect(out.width).toBe(620);
  });
});
