export const TENANT_ADMIN = 'tenant_admin';

export interface RoleInfo {
  readonly role: string;
  readonly label: string;
  readonly perLibrary: boolean;
  readonly about: string;
}
export interface Library {
  readonly id: string;
  readonly name: Record<string, string>;
}
export interface Grant {
  readonly id: string;
  readonly role: string;
  readonly person: { readonly name: string; readonly code: string | null; readonly status: string };
  readonly library: Library | null;
  readonly expiresAt: string | null;
  readonly expired: boolean;
  readonly grantedBy: string | null;
  readonly mine: boolean;
}
export interface RolesView {
  readonly roles: RoleInfo[];
  readonly libraries: Library[];
  readonly grants: Grant[];
}
export interface LoginView {
  readonly issuer: string;
  readonly webClientId: string;
  readonly adminClientId: string;
  readonly codeClaim: string;
  readonly scope: string;
  readonly secondFactors: string[];
  readonly version: string;
}

export const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';
export const day = (iso: string) =>
  new Intl.DateTimeFormat('vi', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(new Date(iso).getTime() - 1));
