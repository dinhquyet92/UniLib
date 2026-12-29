import type { PersonalData, PersonalDataSourceDef } from './public/source.js';

/** Các nguồn dữ liệu cá nhân mà module khác đã khai; PrivacyModule nạp lúc khởi động. */
export class PersonalDataRegistry {
  private readonly byKey = new Map<string, PersonalDataSourceDef>();

  register({ def }: PersonalData): void {
    if (this.byKey.has(def.key)) throw new Error(`Hai module cùng khai nguồn dữ liệu cá nhân "${def.key}"`);
    this.byKey.set(def.key, def);
  }

  list(): PersonalDataSourceDef[] {
    return [...this.byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
}
