// Khuôn khối trang mã hoá của cổng media: [1 byte phiên bản = 1][nonce 12 byte][AES-256-GCM, tag 16 byte ở cuối], AAD riêng từng trang.
export const FORMAT = 1;
const MIN = 1 + 12 + 16;

/** null: sai khuôn, sai khoá, sai AAD (nhầm trang, tệp, máy) hay khối bị sửa. */
export async function decryptBlock(key: CryptoKey, block: ArrayBuffer, aad: string): Promise<ArrayBuffer | null> {
  const u8 = new Uint8Array(block);
  if (u8.length < MIN || u8[0] !== FORMAT) return null;
  try {
    return await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.slice(1, 13), additionalData: new TextEncoder().encode(aad) }, key, u8.slice(13));
  } catch {
    return null;
  }
}
