import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../src/config.js';
import { hashPassword } from '../src/password.js';
import { type Server, startServer } from '../src/server.js';
import { SimStation } from '../src/simulator.js';

export interface Call {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
}
type Answer = [status: number, body: unknown] | 'drop';

export const SESSION = { station: 'Trạm 1', library: { id: 'l1', code: 'CS1', name: 'Thư viện Trung tâm' }, school: {} };
const DUE = '2027-01-05T10:00:00.000Z';

const DEFAULTS: Record<string, (body: any) => Answer> = {
  session: () => [200, SESSION],
  'patrons/lookup': (b) => [200, { code: b.code, name: 'Nguyễn Văn Đức', blocks: [], openLoans: 2, overdueLoans: 1, holdsReady: 3, holdsWaiting: 4, balance: 0 }],
  'items/lookup': (b) => [200, { barcode: b.barcode, title: 'Giải tích', state: 'on_loan', dueAt: DUE, library: SESSION.library, here: true }],
  checkout: (b) => [200, { already: false, loanId: '1', barcode: b.barcode, title: 'Đại số tuyến tính', dueAt: DUE }],
  checkin: (b) => [200, { returned: true, barcode: b.barcode, title: 'Đại số', daysLate: 0, fine: 0, hold: null }],
  'patrons/block': () => [200, { already: false }],
  'fees/paid': (b) => [200, { accepted: true, already: false, balance: 0, amount: b.amount }],
  renew: (b) => [200, { loanId: '1', barcode: b.barcode, title: 'Đại số', dueAt: DUE }],
};

export async function harness(options: { allow?: string[]; encoding?: 'ascii'; secretAuth?: boolean } = {}) {
  const calls: Call[] = [];
  const tokens: { headers: IncomingHttpHeaders; form: URLSearchParams }[] = [];
  const answers: Record<string, (body: any) => Answer> = { ...DEFAULTS };
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });

  const fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const reply = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/token') {
        tokens.push({ headers: req.headers, form: new URLSearchParams(raw) });
        return reply(200, { access_token: `tok${tokens.length}`, expires_in: 3600 });
      }
      const path = req.url!.replace('/v1/self-service/', '');
      const body = raw ? JSON.parse(raw) : undefined;
      calls.push({ method: req.method!, path, headers: req.headers, body });
      const answer = answers[path]!(body);
      if (answer === 'drop') return req.socket.destroy();
      reply(...answer);
    });
  });
  await new Promise<void>((done) => fake.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  const dir = mkdtempSync(join(tmpdir(), 'sip-'));
  writeFileSync(join(dir, 'key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(join(dir, 'secret'), 'bi-mat\n');
  const logs: string[] = [];
  const config = parseConfig({
    listen: { host: '127.0.0.1', port: 0 },
    allow: options.allow ?? ['127.0.0.0/8'],
    institution: 'TRUONG',
    api: { url: base },
    token: { url: `${base}/token` },
    allowHttp: true,
    encoding: options.encoding ?? 'utf-8',
    stations: [{
      login: 'tram1',
      passwordHash: await hashPassword('mat-khau'),
      clientId: 'client-1',
      auth: options.secretAuth ? { method: 'client_secret_basic', secretFile: 'secret' } : { method: 'private_key_jwt', keyFile: 'key.pem', kid: 'k1' },
    }],
  }, dir);
  const server: Server = await startServer(config, (line) => logs.push(line));
  const stations: SimStation[] = [];

  const connect = async (errorDetection?: boolean) => {
    const station = await SimStation.connect({ host: server.host, port: server.port, errorDetection });
    stations.push(station);
    return station;
  };
  return {
    calls, tokens, answers, logs, server, connect,
    publicKey: publicKey as KeyObject,
    base,
    /** Trạm đã đăng nhập. */
    async station() {
      const station = await connect();
      const reply = await station.login('tram1', 'mat-khau');
      if (!reply.ok) throw new Error('không đăng nhập được');
      return station;
    },
    async close() {
      for (const station of stations) station.close();
      await server.close();
      fake.closeAllConnections();
      await new Promise((done) => fake.close(done));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
