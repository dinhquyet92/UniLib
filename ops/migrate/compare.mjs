// So hai bản `pg_dump --schema-only`, bỏ qua thứ tự các đối tượng và thứ tự cột trong bảng (ALTER TABLE ADD COLUMN
// luôn thêm vào cuối, còn tệp lược đồ đặt cột ở chỗ dễ đọc).

/** Mỗi đối tượng thành một khối "tiêu đề + nội dung đã chuẩn hoá". */
export function blocks(dump) {
  const result = [];
  let key = 'đầu tệp';
  let lines = [];
  const flush = () => {
    if (lines.length) result.push({ key, lines: sortColumns(lines) });
    lines = [];
  };
  for (const line of dump.split('\n')) {
    const header = /^-- (?:Data for )?Name: (.*); Type: (.*); Schema: (.*); Owner: .*$/.exec(line);
    if (header) {
      flush();
      key = `${header[2]} ${header[3] === '-' ? '' : `${header[3]}.`}${header[1]}`;
    } else if (line.trim() && line !== '--' && !/^(\\(un)?restrict\b|-- Dumped |-- PostgreSQL database dump)/.test(line)) {
      lines.push(line);
    }
  }
  flush();
  return result;
}

function sortColumns(lines) {
  const result = [];
  let columns = null;
  for (const line of lines) {
    if (columns && /^\)/.test(line)) {
      result.push(...columns.sort(), line);
      columns = null;
    } else if (columns) {
      columns.push(line.replace(/,$/, ''));
    } else {
      result.push(line);
      if (/^CREATE (UNLOGGED )?TABLE .* \($/.test(line)) columns = [];
    }
  }
  return columns ? [...result, ...columns] : result;
}

/** Rỗng là giống nhau. */
export function difference(expected, actual, names = ['lược đồ', 'baseline + migration']) {
  const collect = (dump) => {
    const map = new Map();
    for (const { key, lines } of blocks(dump)) map.set(key, [...(map.get(key) ?? []), lines.join('\n')]);
    return map;
  };
  const [a, b] = [collect(expected), collect(actual)];
  const report = [];
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const left = [...(a.get(key) ?? [])].sort().join('\n');
    const right = [...(b.get(key) ?? [])].sort().join('\n');
    if (left === right) continue;
    const only = (one, other) => {
      const rest = other.split('\n');
      return one.split('\n').filter((line) => {
        const at = rest.indexOf(line);
        if (at < 0) return line !== '';
        rest.splice(at, 1);
        return false;
      });
    };
    report.push(`* ${key}`, ...only(left, right).map((l) => `    chỉ ở ${names[0]}: ${l}`), ...only(right, left).map((l) => `    chỉ ở ${names[1]}: ${l}`));
  }
  return report.join('\n');
}
