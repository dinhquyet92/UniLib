/**
 * Mã vạch Code 128, thuần TypeScript, không phụ thuộc gói ngoài (docs/dac-ta/ill-nhan-authority.md, mục 3.2).
 * Dùng bộ B (ký tự in được, 32 đến 126) và tự chuyển sang bộ C cho dãy chữ số dài. Bộ A không dùng vì
 * mã vạch thư viện không có ký tự điều khiển.
 */

/** Độ rộng các vạch và khoảng trắng xen kẽ (vạch trước), theo bảng mã của ISO/IEC 15417. 0 đến 102 là ký tự, 103 đến 105 là Start A, B, C. */
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232',
] as const;
const STOP = '2331112';
const [CODE_C, CODE_B, START_B, START_C] = [99, 100, 104, 105];

export class Code128Error extends Error {
  /** Vị trí ký tự đầu tiên không mã hoá được. */
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}

/** Ký tự mà bộ B mã hoá được: ASCII in được. Chữ có dấu tiếng Việt không nằm trong đó. */
export const encodable = (text: string): boolean => text.length > 0 && /^[\x20-\x7e]+$/.test(text);

const digitRun = (text: string, from: number): number => /^\d*/.exec(text.slice(from))![0].length;

/**
 * Dãy giá trị Code 128 (gồm ký tự Start, tổng kiểm và Stop) của một chuỗi.
 * Dãy chữ số chuyển sang bộ C khi dài từ 4 ở đầu hay cuối chuỗi, từ 6 ở giữa; dãy lẻ thì chữ số đầu ở bộ B.
 */
export function code128Values(text: string): number[] {
  if (!text) throw new Code128Error('Mã vạch trống', 0);
  const bad = [...text].findIndex((ch) => !/[\x20-\x7e]/.test(ch));
  if (bad >= 0) throw new Code128Error(`Ký tự thứ ${bad + 1} không mã hoá được bằng Code 128`, bad);

  const values: number[] = [];
  let set: 'B' | 'C' | null = null;
  let i = 0;
  while (i < text.length) {
    const run = digitRun(text, i);
    const useC = run >= (i === 0 || i + run === text.length ? 4 : 6);
    if (useC) {
      if (run % 2 === 1) {
        // Chữ số lẻ đứng trước ở bộ B, phần còn lại thành các cặp ở bộ C.
        if (set === null) { values.push(START_B); set = 'B'; }
        else if (set === 'C') { values.push(CODE_B); set = 'B'; }
        values.push(text.charCodeAt(i) - 32);
        i += 1;
      }
      if (set === null) values.push(START_C);
      else if (set === 'B') values.push(CODE_C);
      set = 'C';
      const end = i + (run - (run % 2));
      for (; i < end; i += 2) values.push(Number(text.slice(i, i + 2)));
      continue;
    }
    if (set === null) values.push(START_B);
    else if (set === 'C') values.push(CODE_B);
    set = 'B';
    // Chữ ở bộ B tới hết đoạn không đủ điều kiện sang bộ C.
    const stop = run > 0 ? i + run : i + 1;
    for (; i < stop; i++) values.push(text.charCodeAt(i) - 32);
  }
  const sum = values.reduce((total, value, at) => total + value * (at === 0 ? 1 : at), 0);
  values.push(sum % 103);
  return values;
}

/** Chuỗi '1' (vạch) và '0' (trắng), từng module một; đã gồm Stop, chưa gồm vùng trắng hai đầu. */
export function code128Modules(text: string): string {
  const values = code128Values(text);
  let bits = '';
  for (const value of values) bits += expand(PATTERNS[value]!);
  return bits + expand(STOP);
}

function expand(widths: string): string {
  let bits = '';
  [...widths].forEach((width, at) => { bits += (at % 2 === 0 ? '1' : '0').repeat(Number(width)); });
  return bits;
}

/** Các vạch gộp thành đoạn liên tiếp: x là module bắt đầu, w là số module. */
export function code128Bars(text: string): { bars: { x: number; w: number }[]; width: number } {
  const bits = code128Modules(text);
  const bars: { x: number; w: number }[] = [];
  for (let at = 0; at < bits.length; at++) {
    if (bits[at] !== '1') continue;
    const last = bars.at(-1);
    if (last && last.x + last.w === at) last.w += 1;
    else bars.push({ x: at, w: 1 });
  }
  return { bars, width: bits.length };
}

/** Số module của mã vạch (chưa tính vùng trắng hai đầu), để biết trước nó có vừa ô nhãn không. */
export const code128Width = (text: string): number => code128Modules(text).length;

/** Đường vẽ (`d` của <path>) và khung nhìn của mã vạch; đơn vị là module, `quiet` module trắng mỗi bên. */
export function code128Path(text: string, { height = 40, quiet = 10 }: { height?: number; quiet?: number } = {}): { d: string; width: number; height: number } {
  const { bars, width } = code128Bars(text);
  return { d: bars.map(({ x, w }) => `M${x + quiet} 0h${w}v${height}h-${w}z`).join(''), width: width + quiet * 2, height };
}

/**
 * SVG độc lập. Chiều rộng co theo khung chứa (`preserveAspectRatio="none"` chỉ co theo chiều ngang, vạch vẫn thẳng).
 */
export function code128Svg(text: string, options: { height?: number; quiet?: number } = {}): string {
  const { d, width, height } = code128Path(text, options);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${text.replace(/[&<>"]/g, '')}"><path d="${d}" fill="currentColor"/></svg>`;
}
