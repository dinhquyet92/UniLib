import { createPrivateKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { parseHash, type PasswordHash } from './password.js';

export type Auth =
  | { readonly method: 'private_key_jwt'; readonly key: KeyObject; readonly alg: 'RS256' | 'ES256'; readonly kid: string | undefined }
  | { readonly method: 'client_secret_basic'; readonly secret: string };

export interface Station {
  readonly login: string;
  readonly password: PasswordHash;
  readonly clientId: string;
  readonly auth: Auth;
}

export interface Config {
  readonly listen: { readonly host: string; readonly port: number };
  readonly allow: BlockList;
  readonly institution: string;
  readonly api: { readonly url: URL; readonly host: string | undefined };
  readonly token: { readonly url: URL };
  readonly encoding: 'utf-8' | 'ascii';
  readonly timeZone: string;
  readonly idleMs: number;
  readonly stations: ReadonlyMap<string, Station>;
}

export class ConfigError extends Error {}

function fail(where: string, why: string): never {
  throw new ConfigError(`Cấu hình sai ở "${where}": ${why}`);
}

/** Loopback và mạng nội bộ. SIP2 không mã hoá nên không được nghe ở đâu khác. */
const internal = new BlockList();
for (const [net, prefix] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16]] as const) {
  internal.addSubnet(net, prefix, 'ipv4');
}
internal.addAddress('::1', 'ipv6');
internal.addSubnet('fc00::', 7, 'ipv6');
internal.addSubnet('fe80::', 10, 'ipv6');

export function isInternalAddress(host: string): boolean {
  const family = isIP(host);
  if (family === 4) return internal.check(host, 'ipv4');
  // Dạng ::ffff:a.b.c.d bị từ chối: hãy viết thẳng địa chỉ IPv4.
  return family === 6 && !host.includes('.') && internal.check(host.split('%')[0]!, 'ipv6');
}

type Obj = Record<string, unknown>;

function object(value: unknown, where: string, keys: string[]): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(where, 'phải là một đối tượng {...}');
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) fail(where, `có mục lạ "${extra}"`);
  return value as Obj;
}

function text(value: unknown, where: string, max = 500): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}|]/u.test(value)) {
    fail(where, `phải là chuỗi không rỗng, tối đa ${max} ký tự, không có "|" hay ký tự điều khiển`);
  }
  return value;
}

function integer(value: unknown, where: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) fail(where, `phải là số nguyên từ ${min} đến ${max}`);
  return value as number;
}

function address(value: unknown, where: string, allowHttp: boolean): URL {
  let url: URL;
  try {
    url = new URL(text(value, where));
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    fail(where, 'không phải địa chỉ URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail(where, 'phải bắt đầu bằng https://');
  if (url.protocol === 'http:' && !allowHttp) fail(where, 'http:// không mã hoá; chỉ dùng được khi đặt "allowHttp": true');
  if (url.username || url.password || url.search || url.hash) fail(where, 'không được có tài khoản, "?" hay "#"');
  return url;
}

function allowList(value: unknown): BlockList {
  if (!Array.isArray(value) || value.length === 0) fail('allow', 'phải có ít nhất một dải địa chỉ, ví dụ "192.168.10.0/24"');
  const list = new BlockList();
  value.forEach((entry, i) => {
    const [net = '', prefix = '', ...rest] = text(entry, `allow[${i}]`).split('/');
    const family = isIP(net);
    const bits = /^\d{1,3}$/.test(prefix) ? Number(prefix) : 0;
    if (!family || rest.length || bits < 1 || bits > (family === 4 ? 32 : 128)) fail(`allow[${i}]`, 'phải có dạng "địa chỉ/số bit"');
    list.addSubnet(net, bits, family === 4 ? 'ipv4' : 'ipv6');
  });
  return list;
}

function file(base: string, value: unknown, where: string): string {
  const path = resolve(base, text(value, where));
  try {
    return readFileSync(path, 'utf8');
  } catch {
    fail(where, `không đọc được tệp ${path}`);
  }
}

function auth(value: unknown, where: string, base: string): Auth {
  const method = (value as Obj | undefined)?.method;
  if (method === 'client_secret_basic') {
    const o = object(value, where, ['method', 'secretFile']);
    const secret = file(base, o.secretFile, `${where}.secretFile`).trim();
    if (!secret) fail(`${where}.secretFile`, 'tệp rỗng');
    return { method, secret };
  }
  if (method !== 'private_key_jwt') fail(`${where}.method`, 'phải là "private_key_jwt" hoặc "client_secret_basic"');
  const o = object(value, where, ['method', 'keyFile', 'kid']);
  const pem = file(base, o.keyFile, `${where}.keyFile`);
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    fail(`${where}.keyFile`, 'không phải khoá riêng PEM (không đặt mật khẩu)');
  }
  const rsa = key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
  const ec = key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  if (!rsa && !ec) fail(`${where}.keyFile`, 'cần khoá RSA từ 2048 bit hoặc EC P-256');
  return { method, key, alg: rsa ? 'RS256' : 'ES256', kid: o.kid === undefined ? undefined : text(o.kid, `${where}.kid`) };
}

/** `base`: thư mục để hiểu các đường dẫn tương đối (khoá, bí mật). */
export function parseConfig(input: unknown, base: string): Config {
  const top = object(input, 'tệp', ['listen', 'allow', 'institution', 'api', 'token', 'allowHttp', 'encoding', 'timeZone', 'idleMinutes', 'stations']);

  const listen = object(top.listen, 'listen', ['host', 'port']);
  const host = text(listen.host, 'listen.host');
  if (!isInternalAddress(host)) fail('listen.host', 'phải là địa chỉ IP loopback hoặc mạng nội bộ, không nhận 0.0.0.0, ::, tên máy hay địa chỉ công cộng');

  const allowHttp = top.allowHttp ?? false;
  if (typeof allowHttp !== 'boolean') fail('allowHttp', 'phải là true hoặc false');
  const api = object(top.api, 'api', ['url', 'host']);
  const token = object(top.token, 'token', ['url']);

  const encoding = top.encoding ?? 'utf-8';
  if (encoding !== 'utf-8' && encoding !== 'ascii') fail('encoding', 'phải là "utf-8" hoặc "ascii"');
  const timeZone = text(top.timeZone ?? 'Asia/Ho_Chi_Minh', 'timeZone');
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    fail('timeZone', 'không phải múi giờ hợp lệ');
  }

  if (!Array.isArray(top.stations) || top.stations.length === 0) fail('stations', 'phải có ít nhất một trạm');
  const stations = new Map<string, Station>();
  top.stations.forEach((entry, i) => {
    const where = `stations[${i}]`;
    const o = object(entry, where, ['login', 'passwordHash', 'clientId', 'auth']);
    const login = text(o.login, `${where}.login`, 100);
    if (stations.has(login)) fail(`${where}.login`, 'bị trùng');
    const password = parseHash(text(o.passwordHash, `${where}.passwordHash`));
    if (!password) fail(`${where}.passwordHash`, 'không đúng dạng; tạo bằng lệnh hash-password');
    stations.set(login, { login, password, clientId: text(o.clientId, `${where}.clientId`, 200), auth: auth(o.auth, `${where}.auth`, base) });
  });

  return {
    listen: { host, port: integer(listen.port, 'listen.port', 0, 65535) },
    allow: allowList(top.allow),
    institution: text(top.institution, 'institution', 50),
    api: { url: address(api.url, 'api.url', allowHttp), host: api.host === undefined ? undefined : text(api.host, 'api.host', 255) },
    token: { url: address(token.url, 'token.url', allowHttp) },
    encoding,
    timeZone,
    idleMs: integer(top.idleMinutes ?? 30, 'idleMinutes', 1, 1440) * 60_000,
    stations,
  };
}

export function loadConfig(path: string): Config {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    // Không in lỗi của JSON.parse: nó trích lại nội dung tệp.
    throw new ConfigError(error instanceof SyntaxError ? `Tệp cấu hình ${path} không phải JSON hợp lệ` : `Không đọc được tệp cấu hình ${path}`);
  }
  return parseConfig(json, dirname(resolve(path)));
}
