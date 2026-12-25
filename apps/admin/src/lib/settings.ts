// Kiểu dữ liệu của phần cấu hình. Dùng ở cả máy chủ lẫn trình duyệt.

export interface BrandFields {
  readonly schoolName: { vi: string; en?: string };
  readonly libraryName: { vi: string; en?: string };
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly headingFont: 'serif' | 'sans';
  readonly corner: 'square' | 'soft' | 'round';
  readonly contact: { address?: string; phone?: string; email?: string; website?: string };
}
export interface BrandImageKeys {
  readonly logo: string | null;
  readonly favicon: string | null;
  readonly hero: string | null;
}
export interface BrandView {
  readonly published: (BrandFields & { version: number; images: BrandImageKeys }) | null;
  readonly draft: (BrandFields & { version: number; token: string; images: BrandImageKeys; problems: Record<string, string> }) | null;
  readonly history: { version: number; status: string; publishedAt: string | null; createdBy: string | null; primaryColor: string; accentColor: string; schoolName: string }[];
  readonly rules: { onPrimary: string; onAccent: string; minContrast: number };
}
export interface OrgUnit {
  readonly code: string;
  readonly name: { vi: string; en?: string };
  readonly active: boolean;
  readonly position: number;
}

/** Độ tương phản WCAG 2, cùng công thức với API và CSDL. */
export function contrast(a: string, b: string): number {
  const luminance = (hex: string) =>
    [0, 1, 2].reduce((sum, i) => {
      const c = Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
      return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export const RADIUS = { square: '0', soft: '8px', round: '22px' } as const;
