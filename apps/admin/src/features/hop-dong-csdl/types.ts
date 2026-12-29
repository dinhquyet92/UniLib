export const TERM_VALUES = { permitted: 'Cho phép', restricted: 'Hạn chế', prohibited: 'Cấm', unknown: 'Chưa rõ' } as const;
export type TermValue = keyof typeof TERM_VALUES;

export interface Term { readonly term: string; readonly value: TermValue; readonly note: string | null }
export interface Licence {
  readonly id: string;
  readonly name: string;
  readonly licensor: string | null;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly note: string | null;
  readonly status: 'draft' | 'active' | 'expired';
  readonly daysLeft: number | null;
  readonly terms: readonly Term[];
}
export interface Agreement {
  readonly id: string;
  readonly name: string;
  readonly resourceId: string;
  readonly resourceName: string;
  readonly licenceId: string | null;
  readonly autoRenew: boolean;
  readonly noticeDays: number;
  readonly cancelBy: string | null;
  readonly status: 'draft' | 'active' | 'closed';
  readonly note: string | null;
  readonly cancelDaysLeft: number | null;
  readonly subscriptionEnds: string | null;
}
export interface LicenceData {
  readonly enabled: boolean;
  readonly cancelDays: number;
  readonly termNames: Readonly<Record<string, string>>;
  readonly resources: readonly { readonly id: string; readonly name: string }[];
  readonly licences: readonly Licence[];
  readonly agreements: readonly Agreement[];
}

export interface KbartResource {
  readonly id: string;
  readonly name: string;
  readonly titles: number;
  readonly importedAt: string | null;
  readonly rowsOk: number | null;
  readonly rowsBad: number | null;
  readonly errors: readonly { readonly line: number; readonly message: string }[] | null;
}
export interface KbartData { readonly maxBytes: number; readonly resources: readonly KbartResource[] }

export type Mode = 'open' | 'proxy' | 'campus';
export const MODES: Record<Mode, string> = { open: 'Mở thẳng (không qua proxy)', proxy: 'Qua proxy của trường', campus: 'Chỉ trong khuôn viên' };
export interface AccessData {
  readonly featureOn: boolean;
  readonly config: { readonly loginPrefix: string; readonly enabled: boolean } | null;
  readonly resources: readonly { readonly id: string; readonly name: string; readonly url: string | null; readonly mode: Mode; readonly domains: readonly string[]; readonly opens30: number }[];
}

export const day = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '');
