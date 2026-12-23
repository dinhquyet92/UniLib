// Sinh PDF cho bài thử. Không dùng tài liệu thật nào.
// EICAR: chuỗi thử vô hại mà mọi máy quét virus đều nhận ra. Ghép lúc chạy để kho mã không bị báo.
export const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR', 'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('-');

/** padding: số byte rác mỗi trang, để tệp đủ lớn cho việc đọc theo dải. */
export function makePdf({ pages = 3, padding = 0, javascript = false, attachment = null, text = true } = {}) {
  const objects = [];
  const add = (body) => objects.push(body);
  const stream = (dict, data) => `<< ${dict} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`;
  const first = 5; // 1 catalog, 2 pages, 3 font, 4 outlines; mỗi trang gồm trang, nội dung, đệm, mục lục
  const names = [];
  const after = first + pages * 4;
  if (javascript) names.push(`/JavaScript << /Names [(a) ${after} 0 R] >>`);
  if (attachment !== null) names.push(`/EmbeddedFiles << /Names [(a) ${after + 1} 0 R] >>`);
  add(`<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R /Names << ${names.join(' ')} >> >>`);
  add(`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${first + i * 4} 0 R`).join(' ')}] >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add(`<< /Type /Outlines /First ${first + 3} 0 R /Last ${first + (pages - 1) * 4 + 3} 0 R /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) {
    const at = first + i * 4;
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents ${at + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> /PieceInfo ${at + 2} 0 R >>`);
    add(stream('', text ? `BT /F1 20 Tf 60 500 Td (Trang so ${i + 1}) Tj 0 -40 Td (tu khoa ${i % 2 ? 'chan' : 'le'} ${i + 1}) Tj ET` : '60 400 200 80 re f'));
    let noise = '';
    for (let x = i + 1; noise.length < padding; x = (x * 48271) % 2147483647) noise += x.toString(36);
    add(stream('', noise));
    add(`<< /Title (Chuong ${i + 1}) /Parent 4 0 R /Dest [${at} 0 R /Fit]${i ? ` /Prev ${at - 1} 0 R` : ''}${i < pages - 1 ? ` /Next ${at + 7} 0 R` : ''} >>`);
  }
  add(javascript ? '<< /S /JavaScript /JS (app.alert\\(1\\);) >>' : 'null');
  add(attachment !== null ? `<< /Type /Filespec /F (a.txt) /EF << /F ${after + 2} 0 R >> >>` : 'null');
  add(attachment !== null ? stream('/Type /EmbeddedFile', attachment) : 'null');

  let out = '%PDF-1.7\n';
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
