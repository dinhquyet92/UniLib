export const EICAR: string;
export function makePdf(options?: {
  pages?: number; padding?: number; javascript?: boolean; attachment?: string | null; text?: boolean;
}): Buffer;
