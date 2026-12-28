/** Trạm tự mượn giả, dùng để thử cầu nối khi chưa có thiết bị. */
import { realpathSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { fieldsOf, parseFrame, seal, sipDate } from './protocol.js';

export interface Reply {
  code: string;
  fields: Record<string, string>;
  raw: string;
  ok: boolean;
}

/** Số ký tự cố định sau mã lệnh của từng loại trả lời. */
const FIXED: Record<string, number> = { '94': 1, '98': 34, '24': 35, '64': 59, '12': 22, '10': 22, '30': 22, '18': 24, '36': 19, '38': 19, '96': 0 };

export class SimStation {
  private pending = Buffer.alloc(0);
  private readonly lines: Buffer[] = [];
  private waiting: { done: (line: Buffer) => void; fail: (error: Error) => void } | null = null;
  private closed = false;
  private seq = 0;
  private turn: Promise<unknown> = Promise.resolve();

  private constructor(private readonly socket: Socket, private readonly errorDetection: boolean) {
    socket.on('data', (chunk) => {
      this.pending = Buffer.concat([this.pending, chunk]);
      for (let end = this.pending.indexOf(13); end >= 0; end = this.pending.indexOf(13)) {
        this.lines.push(this.pending.subarray(0, end));
        this.pending = this.pending.subarray(end + 1);
      }
      this.deliver();
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.closed = true;
      this.deliver();
    });
  }

  static connect(o: { host: string; port: number; errorDetection?: boolean }): Promise<SimStation> {
    return new Promise((done, reject) => {
      const socket = connect({ host: o.host, port: o.port });
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.off('error', reject);
        done(new SimStation(socket, o.errorDetection ?? true));
      });
    });
  }

  private deliver(): void {
    if (!this.waiting) return;
    const line = this.lines.shift();
    if (line) this.waiting.done(line);
    else if (this.closed) this.waiting.fail(new Error('Cầu nối đã ngắt kết nối'));
    else return;
    this.waiting = null;
  }

  send(body: string): Promise<Reply> {
    const result = this.turn.then(() => this.exchange(body));
    this.turn = result.catch(() => undefined);
    return result;
  }

  private async exchange(body: string): Promise<Reply> {
    const seq = String(this.seq++ % 10);
    this.socket.write(seal(Buffer.from(body), seq, this.errorDetection));
    const line = await new Promise<Buffer>((done, fail) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        fail(new Error('Cầu nối không trả lời'));
      }, 45_000);
      this.waiting = {
        done: (value) => (clearTimeout(timer), done(value)),
        fail: (error) => (clearTimeout(timer), fail(error)),
      };
      this.deliver();
    });
    const frame = parseFrame(line);
    if (frame.check === 'bad') throw new Error('Trả lời sai checksum');
    const code = frame.body.slice(0, 2);
    const ok = ['94', '12', '10', '30'].includes(code) ? frame.body[2] === '1' : code === '38' ? frame.body[2] === 'Y' : true;
    return { code, fields: fieldsOf(frame.body, FIXED[code] ?? 0), raw: line.toString('utf8'), ok };
  }

  private now(): string {
    return sipDate(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  }

  login(user: string, password: string): Promise<Reply> {
    return this.send(`9300CN${user}|CO${password}|`);
  }
  patron(code: string): Promise<Reply> {
    return this.send(`63000${this.now()}${' '.repeat(10)}AO|AA${code}|`);
  }
  checkout(patron: string, barcode: string): Promise<Reply> {
    return this.send(`11NN${this.now()}${' '.repeat(18)}AO|AA${patron}|AB${barcode}|AC|`);
  }
  checkin(barcode: string): Promise<Reply> {
    const now = this.now();
    return this.send(`09N${now}${now}AP|AO|AB${barcode}|AC|`);
  }
  renew(patron: string, barcode: string): Promise<Reply> {
    return this.send(`29NN${this.now()}${' '.repeat(18)}AO|AA${patron}|AB${barcode}|`);
  }
  block(patron: string, retained = false): Promise<Reply> {
    return this.send(`01${retained ? 'Y' : 'N'}${this.now()}AO|AL|AA${patron}|AC|`);
  }
  feePaid(patron: string, amount: string, reference: string, currency = 'VND'): Promise<Reply> {
    return this.send(`37${this.now()}0100${currency}AO|AA${patron}|BV${amount}|BK${reference}|`);
  }
  item(barcode: string): Promise<Reply> {
    return this.send(`17${this.now()}AO|AB${barcode}|`);
  }
  close(): void {
    this.socket.destroy();
  }
}

const COMMANDS = { patron: 1, checkout: 2, checkin: 1, renew: 2, item: 1, block: 1 } as const;
const USAGE = `Cách dùng: node dist/simulator.js <địa chỉ> <cổng> <tên đăng nhập> [<mật khẩu>] <lệnh> <tham số...>
Lệnh: patron <mã> | checkout <mã> <mã vạch> | checkin <mã vạch> | renew <mã> <mã vạch> | item <mã vạch> | block <mã>
Không ghi mật khẩu trên dòng lệnh thì đặt biến SIP_PASSWORD.`;

async function cli(argv: string[]): Promise<void> {
  const [host, port, user, ...rest] = argv;
  const env = process.env.SIP_PASSWORD;
  const password = env !== undefined && Object.hasOwn(COMMANDS, rest[0] ?? '') ? env : rest.shift();
  const [command = '', ...args] = rest;
  if (!host || !port || !user || password === undefined || !Object.hasOwn(COMMANDS, command) || args.length !== COMMANDS[command as keyof typeof COMMANDS]) {
    throw new Error(USAGE);
  }
  const station = await SimStation.connect({ host, port: Number(port) });
  try {
    if (!(await station.login(user, password)).ok) throw new Error('Đăng nhập không được');
    const run = station[command as keyof typeof COMMANDS] as (this: SimStation, ...a: string[]) => Promise<Reply>;
    const reply = await run.apply(station, args);
    console.log(reply.raw);
    if (!reply.ok) process.exitCode = 1;
  } finally {
    station.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  cli(process.argv.slice(2)).catch((error: unknown) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}
