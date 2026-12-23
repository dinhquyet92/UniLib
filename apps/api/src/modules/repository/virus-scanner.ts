import { connect } from 'node:net';

export type ScanResult = { readonly clean: true } | { readonly clean: false; readonly found: string };

/** Quét bằng clamd qua lệnh INSTREAM. Mọi trục trặc đều ném lỗi, không bao giờ coi là sạch. */
export class VirusScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 300_000,
  ) {}

  async scan(content: AsyncIterable<Buffer>, signal?: AbortSignal): Promise<ScanResult> {
    signal?.throwIfAborted();
    const socket = connect(this.port, this.host);
    const abort = () => socket.destroy(signal?.reason as Error);
    signal?.addEventListener('abort', abort);
    socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error('Máy quét virus không trả lời')));
    const chunks: Buffer[] = [];
    const answered = new Promise<string>((resolve, reject) => {
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('error', reject);
      socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8').replace(/\0$/, '')));
    });
    answered.catch(() => {}); // lỗi được báo ở await bên dưới, kể cả khi còn đang gửi
    try {
      socket.write('zINSTREAM\0');
      for await (const chunk of content) {
        if (socket.destroyed) break; // clamd đã trả lời sớm, thường vì tệp quá lớn
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        if (!socket.write(chunk)) await new Promise<void>((resolve) => {
          const done = () => (socket.off('drain', done), socket.off('close', done), resolve());
          socket.on('drain', done).on('close', done);
        });
      }
      if (!socket.destroyed) socket.end(Buffer.alloc(4));
      const reply = await answered;
      if (reply === 'stream: OK') return { clean: true };
      const found = /^stream: (.+) FOUND$/.exec(reply)?.[1];
      if (found) return { clean: false, found };
      throw new Error(`Máy quét virus trả lời lạ: ${reply || '(rỗng)'}`);
    } finally {
      signal?.removeEventListener('abort', abort);
      socket.destroy();
    }
  }
}
