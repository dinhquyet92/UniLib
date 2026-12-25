import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isInternalAddress, parseConfig } from '../src/config.js';
import { KeyBook } from '../src/keys.js';
import { hashPassword, parseHash, verifyPassword } from '../src/password.js';
import { checksum, sipDate } from '../src/protocol.js';

const dir = mkdtempSync(join(tmpdir(), 'sip-cfg-'));
mkdirSync(join(dir, 'khoa'));
writeFileSync(join(dir, 'khoa/tram1.pem'), generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
writeFileSync(join(dir, 'khoa/tram2.secret'), 'bi-mat');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sample = () => JSON.parse(readFileSync(new URL('../cau-hinh.mau.json', import.meta.url), 'utf8'));
const withChange = (change: (config: any) => void) => () => {
  const config = sample();
  change(config);
  return parseConfig(config, dir);
};

describe('cấu hình', () => {
  it('tệp mẫu hợp lệ', () => {
    expect(parseConfig(sample(), dir).stations.size).toBe(2);
  });

  it('chỉ nghe trên loopback hoặc mạng nội bộ viết bằng số', () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.1.1', '::1', 'fd00::1', 'fe80::1']) {
      expect(isInternalAddress(host), host).toBe(true);
    }
    for (const host of ['0.0.0.0', '::', '8.8.8.8', '172.32.0.1', '2001:db8::1', 'localhost', 'kiosk.lan', '::ffff:8.8.8.8']) {
      expect(isInternalAddress(host), host).toBe(false);
      expect(withChange((c) => (c.listen.host = host)), host).toThrow('listen.host');
    }
  });

  it.each([
    ['allow', (c: any) => (c.allow = [])],
    ['allow[0]', (c: any) => (c.allow = ['192.168.1.1'])],
    ['allow[0]', (c: any) => (c.allow = ['0.0.0.0/0'])],
    ['api.url', (c: any) => (c.api.url = 'http://lib.truong.example')],
    ['token.url', (c: any) => (c.token.url = 'http://sso.truong.example/token')],
    ['stations[0].passwordHash', (c: any) => (c.stations[0].passwordHash = 'mat-khau')],
    ['stations[1].login', (c: any) => (c.stations[1].login = 'tram1')],
    ['stations[0].auth.keyFile', (c: any) => (c.stations[0].auth.keyFile = 'khong-co.pem')],
    ['encoding', (c: any) => (c.encoding = 'latin1')],
    ['timeZone', (c: any) => (c.timeZone = 'Sao/Hoa')],
    ['mục lạ "alow"', (c: any) => (c.alow = [])],
  ])('từ chối khi sai %s', (where, change) => {
    expect(withChange(change)).toThrow(where);
  });
});

describe('lặt vặt', () => {
  it('checksum theo đặc tả SIP2: tổng các byte cộng checksum bằng 0', () => {
    const data = Buffer.from('09N19980821    085721AY2AZ');
    const sum = data.reduce((total, byte) => total + byte, 0);
    expect((sum + parseInt(checksum(data), 16)) & 0xffff).toBe(0);
  });

  it('ngày 18 ký tự theo múi giờ', () => {
    expect(sipDate(new Date('2026-12-31T17:00:05Z'), 'Asia/Ho_Chi_Minh')).toBe('20270101    000005');
  });

  it('băm và kiểm mật khẩu', async () => {
    const hash = parseHash(await hashPassword('abc'))!;
    expect(await verifyPassword('abc', hash)).toBe(true);
    expect(await verifyPassword('abd', hash)).toBe(false);
  });

  it('khoá hết hạn sau 10 phút; bảng khoá có giới hạn', () => {
    let now = 0;
    const keys = new KeyBook(2, () => now);
    const first = keys.keyFor('B1', 's', 'x');
    now = 599_000;
    expect(keys.keyFor('B1', 's', 'x')).toBe(first);
    now = 600_000;
    const second = keys.keyFor('B1', 's', 'x');
    expect(second).not.toBe(first);
    keys.keyFor('B2', 's', 'x');
    keys.keyFor('B3', 's', 'x');
    expect(keys.keyFor('B1', 's', 'x')).not.toBe(second);
  });
});
