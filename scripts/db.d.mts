export function files(kind: 'schema' | 'verify', root?: string): string[];
export function schemaSql(): string;
export function verifyScript(only?: string[], root?: string): string;
