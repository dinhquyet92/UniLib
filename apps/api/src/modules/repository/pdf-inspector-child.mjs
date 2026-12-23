// Tiến trình con của pdf-inspector.ts. Nhận PDF qua stdin, in một dòng JSON. Chạy trên tệp
// chưa tin được, với --permission, nên không import gì ngoài PDF.js.
const [library] = process.argv.slice(2);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const answer = (value) => process.stdout.write(JSON.stringify(value));

// Phần tính toán hình học mà PDF.js tìm ở trình duyệt; ở đây không vẽ gì nên chỉ cần có tên.
for (const name of ['DOMMatrix', 'ImageData', 'Path2D']) globalThis[name] ??= class {};
console.log = console.warn = () => {};

const { getDocument } = await import(`${library}/legacy/build/pdf.mjs`);
const SAMPLE = 5;
try {
  const document = await getDocument({
    data: new Uint8Array(Buffer.concat(chunks)), isEvalSupported: false, useSystemFonts: false, verbosity: 0,
  }).promise;
  const active = [];
  if (await document.hasJSActions()) active.push('mã JavaScript');
  if (await document.getAttachments()) active.push('tệp đính kèm');
  const opening = await document.getOpenAction();
  if (opening?.has?.('action') || opening?.action) active.push('hành động tự chạy');
  let hasText = false;
  for (let n = 1; n <= document.numPages; n++) {
    const page = await document.getPage(n);
    if (!active.includes('mã JavaScript') && (await page.getJSActions())) active.push('mã JavaScript');
    const annotations = await page.getAnnotations();
    if (annotations.some(({ subtype }) => subtype === 'FileAttachment')) active.push('tệp đính kèm');
    if (!hasText && n <= SAMPLE) hasText = (await page.getTextContent()).items.some(({ str }) => str?.trim());
    page.cleanup();
  }
  answer(active.length
    ? { ok: false, problem: `Tệp PDF có ${[...new Set(active)].join(', ')}. Hãy xuất lại bản PDF không có các phần này` }
    : { ok: true, pages: document.numPages, hasText });
} catch (error) {
  answer({ ok: false, problem: error?.name === 'PasswordException' ? 'Tệp PDF đang đặt mật khẩu' : 'Tệp PDF hỏng, không mở được' });
}
process.exit(0);
