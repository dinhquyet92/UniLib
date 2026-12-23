import { BlockList, isIP } from 'node:net';

/** Bỏ tiền tố ::ffff: của địa chỉ IPv4 viết dưới dạng IPv6. */
const plain = (ip: string) => ip.trim().replace(/^::ffff:(?=\d+\.)/i, '');

/**
 * Địa chỉ thật của bạn đọc. X-Forwarded-For chỉ được tin khi yêu cầu đến từ proxy của mình;
 * đi từ phải sang trái, địa chỉ đầu tiên không phải proxy là của bạn đọc. Phần bên trái nữa
 * do người gửi tự viết được nên không đọc.
 */
export class ClientIp {
  private readonly trusted = new BlockList();

  constructor(proxies: readonly string[]) {
    for (const entry of proxies) {
      const [address = '', bits] = entry.split('/');
      const version = isIP(address);
      if (!version) throw new Error(`TRUSTED_PROXIES có địa chỉ sai: ${entry}`);
      this.trusted.addSubnet(address, Number(bits ?? (version === 4 ? 32 : 128)), version === 4 ? 'ipv4' : 'ipv6');
    }
  }

  /** null: không xác định được. */
  of(peer: string | undefined, forwardedFor: string | string[] | undefined): string | null {
    const chain = [...[forwardedFor ?? []].flat().join(',').split(','), peer ?? ''].map(plain).filter(Boolean);
    while (chain.length > 0) {
      const ip = chain.pop() as string;
      const version = isIP(ip);
      if (!version) return null;
      if (!this.trusted.check(ip, version === 4 ? 'ipv4' : 'ipv6')) return ip;
    }
    return null;
  }
}
