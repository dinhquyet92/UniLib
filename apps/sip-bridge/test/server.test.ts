import { verify } from 'node:crypto';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checksum } from '../src/protocol.js';
import { harness } from './helpers.js';

let h: Awaited<ReturnType<typeof harness>>;
const start = async (options?: Parameters<typeof harness>[0]) => (h = await harness(options));
afterEach(() => h.close());

const DATE = '20261225    101500';
const CHECKOUT = `11NN${DATE}${' '.repeat(18)}AO|AASV1|ABB1|AC|`;
const sealed = (body: string) => `${body}AY1AZ${checksum(Buffer.from(`${body}AY1AZ`))}`;
const paths = () => h.calls.map((call) => call.path);

/** Kết nối thô: gửi nguyên văn, gom lại những gì nhận được. */
async function raw() {
  const socket = connect(h.server.port, '127.0.0.1');
  let received = '';
  socket.on('data', (chunk) => (received += chunk));
  socket.on('error', () => undefined);
  const closed = new Promise<void>((done) => socket.on('close', () => done()));
  await new Promise<void>((done) => socket.on('connect', () => done()));
  return {
    socket, closed,
    async next(): Promise<string> {
      await expect.poll(() => received.includes('\r'), { timeout: 5000 }).toBe(true);
      const line = received.slice(0, received.indexOf('\r'));
      received = received.slice(line.length + 1);
      return line;
    },
  };
}

describe('khung tin', () => {
  it('kiểm checksum, trả AY/AZ; sai thì trả 96 và không làm; 97 gửi lại câu trước', async () => {
    await start();
    const c = await raw();
    c.socket.write(`${sealed('9300CNtram1|COmat-khau|')}\r\n`);
    const login = await c.next();
    expect(login).toBe(sealed('941'));

    c.socket.write(`${CHECKOUT}AY2AZ0000\r`);
    const resend = await c.next();
    expect(resend).toBe(`96AZ${checksum(Buffer.from('96AZ'))}`);
    expect(paths()).toEqual(['session']);

    c.socket.write('97\r');
    expect(await c.next()).toBe(login);

    // Không có AY/AZ thì trả lời cũng không có; nhận cả LF.
    c.socket.write(`${CHECKOUT}\n`);
    expect(await c.next()).not.toContain('AZ');
    c.socket.destroy();
  });

  it('99 trước đăng nhập không gọi API; lệnh khác thì ngắt', async () => {
    await start();
    const c = await raw();
    c.socket.write('9900802.00\r');
    const status = await c.next();
    expect(status).toMatch(/^98YYYYNN250003\d{8} {4}\d{6}2\.00AOTRUONG\|BXYYYNYYYYYNYNNNYN\|$/);
    c.socket.write(`${CHECKOUT}\r`);
    await c.closed;
    expect(h.calls).toEqual([]);
    expect(h.tokens).toEqual([]);
  });

  it('tin dài quá 2048 byte thì ngắt', async () => {
    await start();
    const c = await raw();
    c.socket.write('9'.repeat(2049));
    await c.closed;
  });

  it('lệnh không hỗ trợ thì lờ đi', async () => {
    await start();
    const c = await raw();
    c.socket.write('9300CNtram1|COmat-khau|\r');
    await c.next();
    c.socket.write(`65${DATE}AO|AASV1|\r9900802.00\r`);
    expect((await c.next()).slice(0, 2)).toBe('98');
    expect(h.logs).toContain('bỏ qua lệnh 65');
    c.socket.destroy();
  });
});

describe('đăng nhập', () => {
  it('đúng mật khẩu thì xác nhận máy với API', async () => {
    await start();
    const station = await h.station();
    expect(paths()).toEqual(['session']);
    const status = await station.send('9900802.00');
    expect(status.fields).toMatchObject({ AO: 'TRUONG', AM: 'Thư viện Trung tâm' });
  });

  it('sai 3 lần thì ngắt; sai 10 lần thì chặn địa chỉ', async () => {
    await start();
    for (let i = 0; i < 3; i++) {
      const station = await h.connect();
      for (let j = 0; j < 3; j++) expect((await station.login(j ? 'tram1' : 'la', 'sai')).ok).toBe(false);
      await expect(station.login('tram1', 'mat-khau')).rejects.toThrow('ngắt');
    }
    const station = await h.connect();
    expect((await station.login('tram1', 'sai')).ok).toBe(false);
    const blocked = await h.connect();
    await expect(blocked.login('tram1', 'mat-khau')).rejects.toThrow('ngắt');
    expect(h.calls).toEqual([]);
  });

  it('đăng nhập đúng nhiều lần không bị tính là sai', async () => {
    await start();
    for (let i = 0; i < 12; i++) await h.station();
  });

  it('API không nhận máy thì đăng nhập không được', async () => {
    await start();
    h.answers.session = () => [403, { code: 'no_library', message: 'Máy chưa gắn cơ sở' }];
    const station = await h.connect();
    expect((await station.login('tram1', 'mat-khau')).ok).toBe(false);
  });

  it('địa chỉ ngoài dải cho phép bị ngắt ngay', async () => {
    await start({ allow: ['192.168.10.0/24'] });
    const station = await h.connect();
    await expect(station.login('tram1', 'mat-khau')).rejects.toThrow('ngắt');
    expect(h.tokens).toEqual([]);
  });
});

describe('bạn đọc và sách', () => {
  it('63 trả tên, số cuốn, số tiền; 24 trả trạng thái', async () => {
    await start();
    const station = await h.station();
    const info = await station.patron('SV1');
    expect(info.raw.slice(0, 19)).toBe(`64${' '.repeat(14)}000`);
    expect(info.raw.slice(37, 61)).toBe('000300010002    00000004');
    expect(info.fields).toMatchObject({ AA: 'SV1', AE: 'Nguyễn Văn Đức', BL: 'Y', CQ: 'Y', BH: 'VND', BV: '0' });
    const brief = await station.send(`23001${DATE}AO|AASV1|AC|AD|`);
    expect(brief.code).toBe('24');
    expect(brief.raw.slice(16, 19)).toBe('001');
    expect(brief.fields.AE).toBe('Nguyễn Văn Đức');
  });

  it('bạn đọc bị chặn thì bật cờ tương ứng', async () => {
    await start();
    h.answers['patrons/lookup'] = () => [200, {
      code: 'SV1', name: 'A', openLoans: 0, overdueLoans: 1, holdsReady: 0, holdsWaiting: 0, balance: 5000,
      blocks: [{ code: 'has_debt', message: 'Còn nợ' }, { code: 'has_overdue', message: 'Có sách quá hạn' }],
    }];
    const info = await (await h.station()).patron('SV1');
    expect(info.raw.slice(2, 16)).toBe('Y     Y   Y   ');
    expect(info.fields.AF).toBe('Còn nợ. Có sách quá hạn');
  });

  it('không có mã bạn đọc thì BL=N kèm lời của API', async () => {
    await start();
    h.answers['patrons/lookup'] = () => [404, { code: 'unknown_patron', message: 'Không có bạn đọc này' }];
    const info = await (await h.station()).patron('XYZ');
    expect(info.raw.slice(2, 16)).toBe('YY Y          ');
    expect(info.fields).toMatchObject({ BL: 'N', AE: '', AF: 'Không có bạn đọc này' });
  });

  it('mượn và gia hạn', async () => {
    await start();
    const station = await h.station();
    const out = await station.checkout('SV1', 'B1');
    expect(out.ok).toBe(true);
    expect(out.raw.slice(0, 6)).toBe('121NUY');
    expect(out.fields).toMatchObject({ AA: 'SV1', AB: 'B1', AJ: 'Đại số tuyến tính', AH: '05/01/2027 17:00' });
    const renewed = await station.renew('SV1', 'B1');
    expect(renewed.raw.slice(0, 6)).toBe('301YUN');
    expect(renewed.fields.AH).toBe('05/01/2027 17:00');
    expect(h.calls[1]).toMatchObject({ method: 'POST', path: 'checkout', body: { patron: 'SV1', barcode: 'B1' } });
  });

  it('API từ chối thì ok=0, AF là lời của API', async () => {
    await start();
    h.answers.checkout = () => [409, { code: 'has_debt', message: 'Bạn còn nợ | phí\r\n10.000 đ' }];
    const out = await (await h.station()).checkout('SV1', 'B1');
    expect(out.ok).toBe(false);
    expect(out.raw.slice(0, 6)).toBe('120NUN');
    expect(out.fields).toMatchObject({ AJ: '', AH: '', AF: 'Bạn còn nợ   phí 10.000 đ' });
    expect(paths()).toEqual(['session', 'checkout']);
  });

  it('trả sách: thường, có phạt, không ai mượn', async () => {
    await start();
    const station = await h.station();
    const plain = await station.checkin('B1');
    expect(plain.raw.slice(0, 6)).toBe('101YUN');
    expect(plain.fields).toMatchObject({ AB: 'B1', AQ: 'CS1' });
    expect(plain.fields.AA).toBeUndefined();
    h.answers.checkin = () => [200, { returned: false, barcode: 'B1', title: 'X', daysLate: 3, fine: 15000, hold: null }];
    const odd = await station.checkin('B1');
    expect(odd.ok).toBe(true);
    expect(odd.fields.AF).toBe('Cuốn này không có ai mượn. Trả trễ 3 ngày, tiền phạt 15.000 đ');
  });

  it('trả sách: báo động khi phải để riêng, chuyển cơ sở hoặc mã lạ', async () => {
    await start();
    const station = await h.station();
    const back = (more: object) => () => [200, { returned: true, barcode: 'B1', title: 'X', daysLate: 0, fine: 0, hold: null, ...more }] as [number, unknown];
    const hold = { libraryId: 'l1', pickupUntil: '2027-01-01', here: true };

    h.answers.checkin = back({ hold });
    let reply = await station.checkin('B1');
    expect([reply.raw[5], reply.fields.CV]).toEqual(['Y', '01']);

    h.answers.checkin = back({ hold: { ...hold, here: false }, transferTo: 'CS2' });
    reply = await station.checkin('B1');
    expect(reply.fields).toMatchObject({ CV: '02', CL: 'CS2' });

    h.answers.checkin = back({ transferTo: 'CS2' });
    reply = await station.checkin('B1');
    expect([reply.raw[5], reply.fields.CV, reply.fields.CL]).toEqual(['Y', '04', 'CS2']);

    h.answers.checkin = () => [404, { code: 'unknown_barcode', message: 'Không có mã vạch này' }];
    reply = await station.checkin('??');
    expect(reply.raw.slice(0, 6)).toBe('100NUY');
    expect(reply.fields.AF).toBe('Không có mã vạch này');
  });

  it('17 đổi tình trạng sang mã SIP2; 35 kết thúc phiên', async () => {
    await start();
    const station = await h.station();
    const item = await station.item('B1');
    expect(item.raw.slice(0, 8)).toBe('18040201');
    expect(item.fields).toMatchObject({ AB: 'B1', AJ: 'Giải tích', AH: '05/01/2027 17:00', AQ: 'CS1' });
    h.answers['items/lookup'] = () => [404, { code: 'unknown_barcode', message: 'Không có mã vạch này' }];
    const unknown = await station.item('??');
    expect(unknown.raw.slice(0, 4)).toBe('1801');
    expect(unknown.fields.AF).toBe('Không có mã vạch này');
    const end = await station.send(`35${DATE}AO|AASV1|`);
    expect([end.code, end.raw[2], end.fields.AA]).toEqual(['36', 'Y', 'SV1']);
  });

  it('encoding ascii thì bỏ dấu', async () => {
    await start({ encoding: 'ascii' });
    const info = await (await h.station()).patron('SV1');
    expect(info.fields.AE).toBe('Nguyen Van Duc');
  });

  it('log không có mã bạn đọc, tên, tên sách, mật khẩu hay token', async () => {
    await start();
    const station = await h.station();
    h.answers.checkout = () => [409, { code: 'has_debt', message: 'Nguyễn Văn Đức còn nợ' }];
    await station.patron('SV999');
    await station.checkout('SV999', 'B1');
    expect(h.logs.join('\n')).not.toMatch(/SV999|Nguyễn|mat-khau|tok1/);
  });
});

describe('gọi API', () => {
  it('mất nối: ok=0, nhắc ra quầy, gọi lại một lần cùng khoá, 98 báo offline rồi tự hồi', async () => {
    await start();
    const station = await h.station();
    h.answers.checkout = () => 'drop';
    h.answers.session = () => [503, {}];
    const out = await station.checkout('SV1', 'B1');
    expect(out.ok).toBe(false);
    expect(out.fields.AF).toBe('Không nối được máy chủ thư viện, hãy mang sách ra quầy');
    const tries = h.calls.filter((call) => call.path === 'checkout');
    expect(tries).toHaveLength(2);
    expect(tries[0]!.body.key).toBe(tries[1]!.body.key);
    expect((await station.send('9900802.00')).raw[2]).toBe('N');
    h.answers.session = () => [200, { library: { id: 'l1', code: 'CS1', name: 'TT' } }];
    expect((await station.send('9900802.00')).raw[2]).toBe('Y');
  });

  it('5xx một lần rồi được thì vẫn xong, cùng khoá', async () => {
    await start();
    let n = 0;
    h.answers.renew = () => (n++ ? [200, { loanId: '1', barcode: 'B1', title: 'X', dueAt: '2027-01-01T00:00:00Z' }] : [502, {}]);
    expect((await (await h.station()).renew('SV1', 'B1')).ok).toBe(true);
    const tries = h.calls.filter((call) => call.path === 'renew');
    expect(tries).toHaveLength(2);
    expect(tries[0]!.body.key).toBe(tries[1]!.body.key);
  });

  it('gửi lại tin dùng lại khoá; thao tác khác trên cuốn đó thì khoá mới', async () => {
    await start();
    const station = await h.station();
    const checkin = `09N${DATE}${DATE}AP|AO|ABB1|AC|`;
    await station.send(CHECKOUT);
    await station.send(CHECKOUT);
    await station.send(checkin);
    await station.send(CHECKOUT);
    const [first, again, , later] = h.calls.slice(1).map((call) => call.body.key as string);
    expect(again).toBe(first);
    expect(later).not.toBe(first);
  });

  it('API trả 401 thì xin token mới một lần', async () => {
    await start();
    const station = await h.station();
    let n = 0;
    h.answers['patrons/lookup'] = () => (n++ ? [200, { name: 'A', blocks: [] }] : [401, {}]);
    expect((await station.patron('SV1')).fields.AE).toBe('A');
    expect(h.tokens).toHaveLength(2);
    expect(h.calls.at(-1)!.headers.authorization).toBe('Bearer tok2');
  });

  it('private_key_jwt: chữ ký và nội dung assertion đúng, token được dùng lại', async () => {
    await start();
    await (await h.station()).patron('SV1');
    expect(h.tokens).toHaveLength(1);
    const { form } = h.tokens[0]!;
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('scope')).toBe('sip:session');
    expect(form.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    const [head, claims, signature] = form.get('client_assertion')!.split('.') as [string, string, string];
    const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
    expect(read(head)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'k1' });
    const c = read(claims);
    expect(c).toMatchObject({ iss: 'client-1', sub: 'client-1', aud: `${h.base}/token` });
    expect(c.exp - c.iat).toBe(60);
    expect(c.jti).toBeTruthy();
    const key = { key: h.publicKey, dsaEncoding: 'ieee-p1363' as const };
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, 'base64url'))).toBe(true);
  });

  it('client_secret_basic', async () => {
    await start({ secretAuth: true });
    await h.station();
    expect(h.tokens[0]!.headers.authorization).toBe(`Basic ${Buffer.from('client-1:bi-mat').toString('base64')}`);
  });
});
