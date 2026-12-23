/** Số định danh chuẩn hoá đúng như cột catalog.identifier.value. null: sai số kiểm tra hoặc sai dạng. */
export function normalizeIsbn(raw: string): string | null {
  const compact = raw.replace(/[\s\u2010-\u2015-]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(compact)) {
    const sum = [...compact].reduce((total, char, i) => total + (char === 'X' ? 10 : Number(char)) * (10 - i), 0);
    if (sum % 11 !== 0) return null;
    const body = `978${compact.slice(0, 9)}`;
    return body + ean13Check(body);
  }
  return /^97[89]\d{10}$/.test(compact) && ean13Check(compact.slice(0, 12)) === compact[12] ? compact : null;
}

export function normalizeIssn(raw: string): string | null {
  const compact = raw.replace(/[\s\u2010-\u2015-]/g, '').toUpperCase();
  if (!/^\d{7}[\dX]$/.test(compact)) return null;
  const sum = [...compact].reduce((total, char, i) => total + (char === 'X' ? 10 : Number(char)) * (8 - i), 0);
  return sum % 11 === 0 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : null;
}

/** DOI không có số kiểm tra, chỉ kiểm được dạng. */
export function normalizeDoi(raw: string): string | null {
  const doi = raw.trim().toLowerCase().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/, '');
  return /^10\.\d{4,9}\/\S{1,200}$/.test(doi) ? doi : null;
}

function ean13Check(body: string): string {
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}
