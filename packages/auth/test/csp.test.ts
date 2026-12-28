import { describe, expect, it } from 'vitest';
import { buildCsp, cspHeaderName, cspMode, newNonce, originsOf } from '../src/index.js';

describe('CSP', () => {
  it('chế độ lạ hoặc thiếu thì chỉ báo cáo; tên header theo chế độ', () => {
    expect([cspMode(undefined), cspMode('x'), cspMode('enforce'), cspMode('off')]).toEqual(['report', 'report', 'enforce', 'off']);
    expect([cspHeaderName('report'), cspHeaderName('enforce'), cspHeaderName('off')]).toEqual(['Content-Security-Policy-Report-Only', 'Content-Security-Policy', null]);
  });
  it('nonce mới mỗi lần, đúng ký tự mà Next.js nhận', () => {
    const [x, y] = [newNonce(), newNonce()];
    expect(x).not.toBe(y);
    expect(x).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  });
  it('chính sách: không cho script nội tuyến, miền media chỉ vào connect/frame/form, issuer chỉ vào form-action', () => {
    const csp = buildCsp({ nonce: 'abc', media: ['https://tep.a.example'], issuer: ['https://dn.a.example'] });
    const part = (name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';
    expect(part('script-src')).toBe("script-src 'self' 'nonce-abc' 'strict-dynamic' 'wasm-unsafe-eval'");
    expect(part('script-src')).not.toContain('unsafe-inline');
    expect(part('connect-src')).toContain('https://tep.a.example');
    expect(part('form-action')).toContain('https://dn.a.example');
    expect(part('connect-src')).not.toContain('dn.a.example');
    expect(part('frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(buildCsp({ nonce: 'abc', dev: true })).toContain("'unsafe-eval'");
  });
  it('originsOf bỏ giá trị hỏng và chỉ giữ origin', () => {
    expect(originsOf({ issuer: 'https://dn.example/oauth2/token', origins: { media: 'http://m.example:8443/x' } })).toEqual({ media: ['http://m.example:8443'], issuer: ['https://dn.example'] });
    expect(originsOf({ issuer: 'không phải URL', origins: { media: null } })).toEqual({ media: [], issuer: [] });
  });
});
