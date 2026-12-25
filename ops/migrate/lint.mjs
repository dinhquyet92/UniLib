// Soát THÔ một tệp migration trước khi chạy. Đây không phải trình phân tích SQL: chỉ bắt các lỗi hay gặp, không thay
// được người duyệt. Ví dụ không thấy lệnh nằm trong chuỗi của EXECUTE, trong thân hàm, hay ràng buộc mới làm bản cũ
// ghi không được.

/** Dòng chú thích đặt ngay trước một câu để bỏ qua luật "mở rộng không được xoá, đổi" cho đúng câu đó. */
const WAIVER = /^--\s*an-to[aà]n:\s*\S/i;

/**
 * Cắt SQL thành từng câu; bỏ chú thích, thay chuỗi bằng '' và tên trong nháy kép bằng "x" để từ khoá nằm trong đó
 * không bị nhận nhầm. Thân $$...$$ giữ riêng ở bodies.
 */
export function statements(sql) {
  const found = [];
  let text = '';
  let bodies = [];
  let waived = false;
  let i = 0;
  const flush = () => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean) found.push({ text: clean, bodies, waived });
    text = '';
    bodies = [];
    waived = false;
  };
  const unterminated = (what) => new Error(`${what} chưa đóng`);

  while (i < sql.length) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end < 0 ? sql.length : end;
      // Chỉ nhận lời miễn đứng riêng một dòng: chú thích cuối câu trước không được miễn nhầm cho câu sau.
      const alone = sql.slice(sql.lastIndexOf('\n', i) + 1, i).trim() === '';
      if (alone && WAIVER.test(sql.slice(i, stop))) waived = true;
      i = stop;
    } else if (c === '/' && sql[i + 1] === '*') {
      let depth = 1;
      for (i += 2; depth && i < sql.length; i++) {
        if (sql[i] === '*' && sql[i + 1] === '/') (depth--, i++);
        else if (sql[i] === '/' && sql[i + 1] === '*') (depth++, i++);
      }
      if (depth) throw unterminated('Chú thích /*');
      text += ' ';
    } else if (c === "'" || c === '"') {
      const escaped = c === "'" && /(^|[^\w$])[eE]$/.test(text);
      for (i++; ; i++) {
        if (i >= sql.length) throw unterminated(c === "'" ? 'Chuỗi' : 'Tên trong nháy kép');
        if (escaped && sql[i] === '\\') i++;
        else if (sql[i] === c) {
          if (sql[i + 1] === c) i++;
          else break;
        }
      }
      i++;
      text += c === "'" ? "''" : '"x"';
    } else if (c === '$' && !/[\w$]/.test(sql[i - 1] ?? '') && /^\$([A-Za-z_]\w*)?\$/.test(sql.slice(i))) {
      const tag = /^\$([A-Za-z_]\w*)?\$/.exec(sql.slice(i))[0];
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) throw unterminated(`Khối ${tag}`);
      bodies.push(sql.slice(i + tag.length, end));
      text += '$$ $$';
      i = end + tag.length;
    } else if (c === ';') {
      flush();
      i++;
    } else {
      text += c;
      i++;
    }
  }
  flush();
  return found;
}

/** Bỏ mọi thứ trong ngoặc: (x IS NOT NULL) trong CHECK không phải là cột NOT NULL. */
function withoutParentheses(text) {
  let result = text;
  for (let previous; previous !== result; ) {
    previous = result;
    result = result.replace(/\([^()]*\)/g, ' ');
  }
  return result;
}

const addsRequiredColumn = (text) =>
  /^ALTER TABLE\b/i.test(text) &&
  withoutParentheses(text)
    .split(',')
    .some((action) =>
      /\bADD\s+(?!CONSTRAINT\b|CHECK\b|UNIQUE\b|PRIMARY\b|FOREIGN\b|EXCLUDE\b)/i.test(action) &&
      /\bNOT\s+NULL\b/i.test(action) &&
      !/\b(DEFAULT|GENERATED)\b/i.test(action));

const EXPAND_RULES = [
  ['DROP', (t) => /\bDROP\b(?!\s+NOT\s+NULL\b)/i.test(t.replace(/\bON COMMIT DROP\b/gi, ''))],
  ['RENAME', (t) => /\bRENAME\b/i.test(t)],
  ['SET SCHEMA', (t) => /\bALTER\b.*\bSET\s+SCHEMA\b/i.test(t)],
  ['đổi kiểu cột', (t) => /\bALTER\s+(COLUMN\s+)?\S+\s+(SET\s+DATA\s+)?TYPE\b/i.test(t)],
  ['SET NOT NULL', (t) => /\bSET\s+NOT\s+NULL\b/i.test(t)],
  ['thêm cột NOT NULL không có DEFAULT', addsRequiredColumn],
  ['TRUNCATE', (t) => /^(?:.*\b(?:BEGIN|THEN|LOOP|ELSE)\s+)?TRUNCATE\b/i.test(t)],
  ['DELETE FROM', (t) => /\bDELETE\s+FROM\b/i.test(t)],
];

/** Trả về danh sách lỗi (rỗng là đạt). phase: 'expand' | 'contract'. */
export function lint(sql, phase) {
  const problems = [];
  let parsed;
  try {
    parsed = statements(sql);
  } catch (error) {
    return [error.message];
  }
  if (!parsed.length) return ['Tệp không có câu lệnh nào'];
  const short = (text) => (text.length > 90 ? `${text.slice(0, 90)}…` : text);
  for (const { text, bodies, waived } of parsed) {
    // Tệp chạy trong một giao dịch của runner: tự kết thúc giao dịch hay dùng lệnh psql là thoát khỏi nó.
    if (/^(BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE TRANSACTION)\b/i.test(text)) {
      problems.push(`Không được tự điều khiển giao dịch: ${short(text)}`);
    }
    if (text.includes('\\')) problems.push(`Không được dùng lệnh psql (\\...): ${short(text)}`);
    if (/\bCONCURRENTLY\b/i.test(text)) problems.push(`CONCURRENTLY không chạy được trong giao dịch: ${short(text)}`);
    if (phase !== 'expand' || waived) continue;
    // Khối DO chạy ngay lúc migration nên soát cả bên trong. Thân hàm thì chưa chạy, không soát.
    const inner = /^DO\b/i.test(text) ? bodies.flatMap((body) => statements(body)) : [];
    for (const one of [{ text }, ...inner.filter((s) => !s.waived)]) {
      for (const [name, broken] of EXPAND_RULES) {
        if (broken(one.text)) problems.push(`Tệp mở rộng không được ${name}: ${short(one.text)}`);
      }
    }
  }
  return problems;
}
