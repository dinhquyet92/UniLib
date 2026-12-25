export const SHARED: readonly (readonly [RegExp, string])[];
export function sharedAmong(paths: readonly string[]): { path: string; instead: string }[];
