export class OpenSearchError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'OpenSearchError';
  }
}

/** Vài lệnh REST của OpenSearch mà module này cần. */
export class OpenSearch {
  private readonly base: string;
  private readonly authorization: string | undefined;

  constructor(url: string) {
    const parsed = new URL(url);
    if (parsed.username) {
      const credentials = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
      this.authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
      parsed.username = parsed.password = '';
    }
    this.base = parsed.href.replace(/\/$/, '');
  }

  /** body là chuỗi thì gửi nguyên văn (dạng NDJSON của _bulk). */
  async call<T>(method: string, path: string, body?: object | string, timeoutMs = 10_000): Promise<T> {
    const response = await fetch(this.base + path, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...(this.authorization && { authorization: this.authorization }),
        ...(body !== undefined && {
          'content-type': typeof body === 'string' ? 'application/x-ndjson' : 'application/json',
        }),
      },
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new OpenSearchError(response.status, `OpenSearch ${method} ${path}: ${response.status} ${text.slice(0, 500)}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }
}
