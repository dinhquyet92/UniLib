import { type AddressInfo, createServer, isIP, type Socket } from 'node:net';
import { ApiClient } from './api.js';
import { Commands } from './commands.js';
import type { Config } from './config.js';
import { NOBODY, verifyPassword } from './password.js';
import { encode, fieldsOf, message, parseFrame, seal, sipDate } from './protocol.js';

export const MAX_MESSAGE = 2048;
const MAX_CONNECTIONS = 32;
const MAX_QUEUE = 32;
const LOGINS_PER_CONNECTION = 3;
const FAILURES_PER_ADDRESS = 10;
const FAILURE_WINDOW_MS = 5 * 60_000;
const BAR_MS = 15 * 60_000;

/** Cờ BX trước khi trạm đăng nhập: chỉ các lệnh luôn bật. Sau đăng nhập thì tính theo cấu hình của trạm (Commands.supported). */
const SUPPORTED = 'YYYNYYYYYNYNNNYN';

/** Đếm lần sai mật khẩu theo địa chỉ. */
class Lockout {
  private readonly failures = new Map<string, number[]>();
  private readonly barred = new Map<string, number>();

  blocked(address: string): boolean {
    const until = this.barred.get(address);
    if (until !== undefined && until <= Date.now()) this.barred.delete(address);
    return this.barred.has(address);
  }

  /** Tính trước là sai (để nhiều kết nối cùng lúc không vượt giới hạn); đúng mật khẩu thì gọi hàm trả lại. */
  charge(address: string): () => void {
    const now = Date.now();
    const times = this.failures.get(address) ?? [];
    while (times.length && now - times[0]! >= FAILURE_WINDOW_MS) times.shift();
    times.push(now);
    this.failures.set(address, times);
    if (times.length >= FAILURES_PER_ADDRESS) this.barred.set(address, now + BAR_MS);
    return () => {
      times.splice(times.lastIndexOf(now), 1);
      if (times.length < FAILURES_PER_ADDRESS) this.barred.delete(address);
    };
  }
}

export interface Server {
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}

export async function startServer(config: Config, log: (line: string) => void = (line) => console.error(line)): Promise<Server> {
  const clients = new Map([...config.stations.values()].map((station) => [station.login, new ApiClient(config, station)]));
  const lockout = new Lockout();
  const sockets = new Set<Socket>();

  function serve(socket: Socket, address: string): void {
    let commands: Commands | null = null;
    let failed = 0;
    let last: Buffer | null = null;
    let pending = Buffer.alloc(0);
    const queue: Buffer[] = [];
    let busy = false;

    async function login(body: string): Promise<string | null> {
      if (lockout.blocked(address)) return null;
      commands = null;
      const { CN = '', CO = '' } = fieldsOf(body, 2);
      const refund = lockout.charge(address);
      const station = config.stations.get(CN);
      const matches = await verifyPassword(CO, station?.password ?? NOBODY);
      // Chỉ nhận thuật toán "0": tên và mật khẩu gửi thẳng.
      if (station && matches && body.slice(2, 4) === '00') {
        refund();
        const opened = new Commands(config, station, clients.get(station.login)!, log);
        try {
          await opened.open();
          commands = opened;
          log(`trạm ${station.login} đăng nhập từ ${address}`);
        } catch {
          log(`trạm ${station.login}: mật khẩu đúng nhưng máy chủ không nhận máy này`);
        }
      } else {
        log(`đăng nhập sai từ ${address}`);
      }
      if (!commands) failed++;
      return commands ? '941' : '940';
    }

    function acsStatus(): string {
      // Thời gian chờ tính bằng phần mười giây: 25 giây, đủ cho một lần gọi API và một lần gọi lại.
      const flags = `${commands && !commands.online ? 'N' : 'Y'}YYYNN`;
      return message(`98${flags}250003${sipDate(new Date(), config.timeZone)}2.00`, [
        ['AO', config.institution], ['AM', commands?.library?.name], ['BX', commands?.supported() ?? SUPPORTED],
      ]);
    }

    async function handle(line: Buffer): Promise<void> {
      const frame = parseFrame(line);
      if (frame.check === 'bad') {
        socket.write(seal(Buffer.from('96'), null, true));
        return;
      }
      const code = frame.body.slice(0, 2);
      if (!commands && code !== '93' && code !== '99') {
        socket.destroy();
        return;
      }
      if (code === '97') {
        if (last) socket.write(last);
        return;
      }
      let reply: string | null;
      if (code === '93') {
        reply = await login(frame.body);
        if (reply === null) {
          socket.destroy();
          return;
        }
      } else {
        reply = commands ? await commands.run(code, frame.body) : null;
        if (code === '99') reply = acsStatus();
      }
      if (reply === null) {
        log(`bỏ qua lệnh ${/^\d\d$/.test(code) ? code : 'lạ'}`);
        return;
      }
      last = seal(encode(reply, config.encoding), frame.seq, frame.check === 'ok');
      socket.write(last);
      if (failed >= LOGINS_PER_CONNECTION) socket.end(() => socket.destroy());
    }

    /** Xử lý lần lượt, đúng thứ tự nhận. */
    async function drain(): Promise<void> {
      if (busy) return;
      busy = true;
      while (queue.length && socket.writable) await handle(queue.shift()!);
      busy = false;
    }

    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      let start = 0;
      for (let i = 0; i < pending.length; i++) {
        if (pending[i] !== 13 && pending[i] !== 10) continue;
        if (i - start > MAX_MESSAGE) return void socket.destroy();
        if (i > start) queue.push(Buffer.from(pending.subarray(start, i)));
        start = i + 1;
      }
      pending = Buffer.from(pending.subarray(start));
      if (pending.length > MAX_MESSAGE || queue.length > MAX_QUEUE || socket.writableLength > 64 * 1024) return void socket.destroy();
      drain().catch((error: unknown) => {
        log(`lỗi khi xử lý tin: ${(error as Error).name}`);
        socket.destroy();
      });
    });
  }

  const server = createServer((socket) => {
    const raw = socket.remoteAddress ?? '';
    const address = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
    socket.on('error', () => socket.destroy());
    if (!isIP(address) || !config.allow.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4') || lockout.blocked(address)) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setTimeout(config.idleMs, () => socket.destroy());
    serve(socket, address);
  });
  server.maxConnections = MAX_CONNECTIONS;

  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(config.listen.port, config.listen.host, done);
  });
  server.on('error', (error) => log(`lỗi máy chủ SIP2: ${error.message}`));
  const { port } = server.address() as AddressInfo;

  return {
    host: config.listen.host,
    port,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        for (const socket of sockets) socket.destroy();
      }),
  };
}
