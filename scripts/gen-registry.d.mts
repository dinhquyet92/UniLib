export type Target = 'api' | 'admin' | 'web';
export function render(target: Target, root?: string): string;
export function generate(target: Target, root?: string): void;
