/** Ghi MARC ra tệp, gom lại cho public/marc.ts: tệp trong public/ không import thẳng thư mục con của module. */
export { toIso2709 } from './marc/iso2709.js';
export { toMarcXml } from './marc/marcxml.js';
export { MarcError, type MarcRecord } from './marc/record.js';
