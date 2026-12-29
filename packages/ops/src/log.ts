const MAX = 2048;
// Che thứ trông như email, token, mật khẩu trong chuỗi kết nối. Thứ không nhận ra thì không che được: đừng ghi bí mật vào log.
const SCRUB: Array<[RegExp, string]> = [
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]'],
  [/Bearer\s+[\w.~+/=-]+/gi, 'Bearer [token]'],
  [/(\w+:\/\/[^:\s/@]+):[^@\s/]+@/g, '$1:[che]@'],
];

export function scrub(text: string): string {
  let out = text.length > MAX ? `${text.slice(0, MAX)}…[cắt]` : text;
  for (const [pattern, to] of SCRUB) out = out.replace(pattern, to);
  return out;
}

/** Bọc stdout và stderr: dòng đã là JSON giữ nguyên, dòng chữ thường được gói thành JSON một dòng. */
export function installJsonLogs(service: string, stdout = process.stdout, stderr = process.stderr): void {
  for (const [stream, level] of [[stdout, 'info'], [stderr, 'error']] as const) {
    const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
    let pending = '';
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = pending + (typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
      const lines = text.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) write(`${wrap(line, service, level)}\n`);
      const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      callback?.();
      return true;
    }) as typeof stream.write;
  }
}

export function wrap(line: string, service: string, level: string): string {
  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      JSON.parse(line);
      return line;
    } catch {
      // không phải JSON thật: gói như chữ thường
    }
  }
  const lowered = /\b(warn|cảnh báo)/i.test(line) && level === 'error' ? 'warn' : level;
  return JSON.stringify({ ts: new Date().toISOString(), level: lowered, service, msg: scrub(line) });
}
