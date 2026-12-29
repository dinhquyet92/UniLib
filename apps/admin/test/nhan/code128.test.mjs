// Bài thử Code 128 (docs/dac-ta/ill-nhan-authority.md, mục 8). Chạy: node --test test/nhan
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { code128Bars, code128Modules, code128Svg, code128Values, code128Width, encodable } from '../../src/lib/nhan/code128.ts';

// (Chỉ lấy ca mà hai bên chọn cùng bộ; với dãy 2 đến 3 chữ số thì JsBarcode dùng bộ C còn ta ở bộ B, cả hai đều giải mã đúng.)
// Chuỗi module do gói JsBarcode (MIT, chỉ dùng để lấy vector, không nằm trong mã) sinh ra với cùng đầu vào.
const VECTORS = {
  'TV-000101': '1101001000011011100010111010110001001101110010111011110110110011001100110110011001101100100010111101100011101011',
  '12345678': '1101001110010110011100100010110001110001011011000010100100011101101100011101011',
  A1234: '1101001000010100011000101110111101011001110010001011000101111010001100011101011',
  PJJ123C: '1101001000011101110110101101110001011011100010011100110110011100101100101110010001000110111010001101100011101011',
  'a b~': '1101001000010010110000110110011001001000011010001011110110011101001100011101011',
};

for (const [text, bits] of Object.entries(VECTORS)) {
  test(`vector ${text}`, () => assert.equal(code128Modules(text), bits));
}


test('tổng kiểm theo công thức: PJJ123C, bộ B', () => {
  // 104 + 48*1 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7 = 879; 879 mod 103 = 55
  const values = code128Values('PJJ123C');
  assert.deepEqual(values, [104, 48, 42, 42, 17, 18, 19, 35, 55]);
});

test('chuyển bộ: toàn chữ số chẵn vào bộ C ngay từ đầu', () => {
  assert.deepEqual(code128Values('12345678'), [105, 12, 34, 56, 78, (105 + 12 + 68 + 168 + 312) % 103]);
});

test('chuyển bộ: số lẻ ở đầu, dãy giữa chuỗi ngắn ở lại bộ B, dãy dài sang bộ C', () => {
  assert.deepEqual(code128Values('12345').slice(0, 4), [104, 17, 99, 23]); // B '1' rồi C 23 45
  assert.ok(!code128Values('A12345B').includes(99)); // 5 chữ số giữa chuỗi: chưa đủ 6
  assert.ok(code128Values('A123456B').includes(99)); // 6 chữ số: sang bộ C
  assert.ok(code128Values('TV-000101').includes(99));
});

test('mọi mẫu dài 11 module, số module vạch chẵn, không trùng', () => {
  const seen = new Set();
  // Duyệt toàn bộ ký tự in được: mọi ký tự Start/dữ liệu/kiểm đều dài 11, Stop dài 13.
  for (let code = 32; code < 127; code++) {
    const bits = code128Modules(String.fromCharCode(code));
    assert.equal((bits.length - 13) % 11, 0);
    for (let at = 0; at + 11 <= bits.length - 13; at += 11) {
      const chunk = bits.slice(at, at + 11);
      const bars = chunk.match(/1+/g).length;
      assert.equal(bars, 3);
      const barModules = (chunk.match(/1/g) ?? []).length;
      assert.equal(barModules % 2, 0, `ký tự ${code}: số module vạch phải chẵn`);
      seen.add(chunk);
    }
  }
  assert.ok(seen.size > 90);
});

test('giải mã ngược ra đúng chuỗi, cho nhiều dạng mã vạch thư viện', () => {
  for (const text of ['TV-000101', 'A1234', '0012345678', 'ABC123456XY', ' x~', '99', '1', 'KP/2026-0007', '12345678901234567']) {
    assert.equal(decode(code128Modules(text)), text);
  }
});

test('ký tự ngoài ASCII in được bị từ chối, nói rõ vị trí', () => {
  assert.equal(encodable('TV-001'), true);
  assert.equal(encodable('Sách'), false);
  assert.equal(encodable(''), false);
  assert.throws(() => code128Values('TVá1'), (error) => error.at === 2);
  assert.throws(() => code128Values('a\tb'), /không mã hoá/);
});

test('hình vẽ: vạch gộp đúng, SVG có viền trắng và không chứa ký tự nguy hiểm', () => {
  const { bars, width } = code128Bars('A');
  assert.equal(width, code128Width('A'));
  assert.equal(bars.reduce((sum, { w }) => sum + w, 0), (code128Modules('A').match(/1/g) ?? []).length);
  const svg = code128Svg('A"<b>', { height: 10, quiet: 10 }) ;
  assert.match(svg, new RegExp(`viewBox="0 0 ${code128Width('A"<b>') + 20} 10"`));
  assert.ok(!svg.includes('<b>'));
});

// --- bộ giải mã tham chiếu: đọc độ rộng vạch, tra bảng chép riêng, kiểm tổng kiểm; không dùng code128Values ---
const decode = finish;

function finish(bits) {
  const PAT = patterns();
  const stop = '2331112';
  const widths = bits.match(/1+|0+/g).map((s) => s.length).join('');
  assert.ok(widths.endsWith(stop));
  const body = widths.slice(0, -stop.length);
  const values = [];
  for (let at = 0; at < body.length; at += 6) {
    const value = PAT.indexOf(body.slice(at, at + 6));
    assert.ok(value >= 0, `mẫu lạ ${body.slice(at, at + 6)}`);
    values.push(value);
  }
  const check = values.pop();
  const sum = values.reduce((total, value, at) => total + value * (at === 0 ? 1 : at), 0);
  assert.equal(check, sum % 103, 'tổng kiểm');
  let set = { 103: 'A', 104: 'B', 105: 'C' }[values[0]];
  assert.ok(set === 'B' || set === 'C');
  let text = '';
  for (const value of values.slice(1)) {
    if (value === 99) set = 'C';
    else if (value === 100) set = 'B';
    else if (set === 'C') text += String(value).padStart(2, '0');
    else text += String.fromCharCode(32 + value);
  }
  return text;
}

// Bảng mẫu chép riêng từ đặc tả ISO/IEC 15417 để đối chiếu với bảng trong mã (hai bản phải trùng).
function patterns() {
  return `212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232`.split(' ');
}
