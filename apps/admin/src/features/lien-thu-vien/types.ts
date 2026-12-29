import type { Tone } from '@unilib/ui';

export const ILL_LIBRARIAN = 'ill_librarian';
export const PATH = '/lien-thu-vien';
export type Role = 'borrower' | 'lender';
export type Kind = 'loan' | 'copy';
export type State = 'requested' | 'approved' | 'shipped' | 'received' | 'returned' | 'cancelled';
export interface Library { readonly id: string; readonly name: Record<string, string> }
export interface Partner {
  readonly id: string; readonly name: string; readonly email: string | null; readonly address: string | null; readonly note: string | null; readonly active: boolean;
}
export interface Summary {
  readonly id: string; readonly role: Role; readonly kind: Kind; readonly state: State; readonly title: string; readonly author: string | null;
  readonly libraryId: string | null; readonly library: Record<string, string> | null; readonly partnerId: string | null; readonly partner: string | null;
  readonly personName: string | null; readonly personCode: string | null; readonly neededBy: string | null; readonly dueAt: string | null;
  readonly feeAmount: number | null; readonly createdAt: string; readonly closed: boolean; readonly overdue: boolean;
}
export interface Listing {
  readonly enabled: boolean; readonly page: number; readonly pageSize: number; readonly total: number;
  readonly open: Record<Role, number>; readonly libraries: Library[]; readonly requests: Summary[];
}
export interface Detail extends Summary {
  readonly isbn: string | null; readonly issn: string | null; readonly citation: string | null; readonly pages: string | null; readonly note: string | null;
  readonly reason: string | null; readonly feeNote: string | null; readonly barcode: string | null; readonly callNumber: string | null; readonly anonymized: boolean;
  readonly events: { readonly state: State; readonly actorKind: 'reader' | 'staff'; readonly by: string | null; readonly at: string }[];
  readonly libraries: Library[];
}
export interface Slip {
  readonly code: string; readonly school: string; readonly library: string; readonly dueOn: string | null;
  readonly partner: { readonly name: string; readonly email: string | null; readonly address: string | null } | null;
  readonly letter: { readonly to: string | null; readonly subject: string; readonly body: string };
}

export const ROLES: Record<Role, string> = { borrower: 'Chúng tôi mượn', lender: 'Chúng tôi cho mượn' };
export const KINDS: Record<Kind, string> = { loan: 'Mượn sách', copy: 'Bản sao' };
export const STATES: Record<State, readonly [string, Tone]> = {
  requested: ['Chờ duyệt', 'warn'], approved: ['Đã duyệt', 'info'], shipped: ['Đã gửi', 'info'], received: ['Đã nhận', 'ok'], returned: ['Đã trả', 'neutral'], cancelled: ['Đã huỷ', 'neutral'],
};
export const isState = (value: unknown): value is State => typeof value === 'string' && Object.hasOwn(STATES, value);
export const nameOf = (name: Record<string, string> | null) => name?.vi ?? Object.values(name ?? {})[0] ?? '';
export const money = (amount: number) => `${amount.toLocaleString('vi')} đ`;
export const dayOf = (iso: string) => new Intl.DateTimeFormat('vi', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
export const dmy = (day: string) => day.split('-').reverse().join('/');
