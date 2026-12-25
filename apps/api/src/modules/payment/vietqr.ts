/** Chuỗi VietQR theo chuẩn EMVCo QR của NAPAS: các trường "mã hai số, độ dài hai số, giá trị", cuối cùng là CRC16. */
import type { PaymentGateway, PaymentRequest } from './public/gateway.js';

const field = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`;

/** CRC-16/CCITT-FALSE, viết hoa 4 chữ số hex. */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function vietQr({ account, amount, reference }: PaymentRequest): string {
  const receiver = field('00', account.bankBin) + field('01', account.accountNumber);
  const body =
    field('00', '01') +
    field('01', '12') + // có sẵn số tiền
    field('38', field('00', 'A000000727') + field('01', receiver) + field('02', 'QRIBFTTA')) +
    field('53', '704') +
    field('54', String(amount)) +
    field('58', 'VN') +
    field('62', field('08', reference)) +
    '6304';
  return body + crc16(body);
}

export const vietQrGateway: PaymentGateway = { qr: vietQr };
