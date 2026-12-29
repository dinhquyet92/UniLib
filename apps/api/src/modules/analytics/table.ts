export type Cell = string | number | null;

/** Excel coi ô bắt đầu bằng =, +, -, @ là công thức. */
export const safe = (value: Cell): string => {
  const text = value === null ? '' : String(value);
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
};

/** UTF-8 có BOM để Excel mở đúng dấu. */
export const csv = (rows: readonly (readonly Cell[])[]): string =>
  `\ufeff${rows.map((row) => row.map((cell) => {
    const text = safe(cell);
    return /[",;\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(',')).join('\r\n')}\r\n`;

export const tsv = (rows: readonly (readonly Cell[])[]): string =>
  `${rows.map((row) => row.map((cell) => safe(cell).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\r\n')}\r\n`;
