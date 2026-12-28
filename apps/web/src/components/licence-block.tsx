import type { AccessState, FileRights, Licence, Rights } from '../lib/rights';

const STATE: Record<AccessState, { tag: string; className: string; help: string }> = {
  open: { tag: 'Mở', className: 'tag good', help: 'Ai cũng đọc và tải được, không cần đăng nhập.' },
  embargoed: { tag: 'Chưa mở', className: 'tag shelf', help: 'Tác giả hoặc nhà xuất bản yêu cầu chờ tới ngày mở.' },
  restricted: { tag: 'Hạn chế', className: 'tag', help: 'Chỉ một số bạn đọc đọc được, xem mục "Các cách đọc" ở trên.' },
  metadata_only: { tag: 'Chỉ có thông tin mô tả', className: 'tag', help: 'Thư viện chưa có bản số cho bạn đọc.' },
};
const BASIS: Record<string, string> = {
  open_licence: 'Giấy phép mở', public_domain: 'Đã hết thời hạn bảo hộ bản quyền', author_grant: 'Tác giả hoặc chủ sở hữu cho phép',
  publisher_contract: 'Hợp đồng với nhà xuất bản', statutory_exception: 'Pháp luật cho phép dùng không cần xin phép',
};

const dmy = (day: string) => day.slice(0, 10).split('-').reverse().join('/');
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function stateText(state: AccessState, until: string | null, today: string): string {
  if (state !== 'embargoed' || !until) return STATE[state].tag;
  const days = daysBetween(today, until);
  return `Mở từ ngày ${dmy(until)}${days > 0 ? ` (còn ${days} ngày)` : ''}`;
}

/** Chỉ hiện địa chỉ http(s): giá trị đã được API kiểm, đây là lớp phòng thêm. */
const safe = (uri: string | null) => (uri && /^https?:\/\//.test(uri) ? uri : null);

function Terms({ licence, language }: { licence: Licence | null; language: string }) {
  if (!licence) return <p className="muted">Chưa khai báo giấy phép.</p>;
  const link = safe(licence.rightsUri);
  const statement = licence.statement && (licence.statement[language] ?? licence.statement.vi ?? Object.values(licence.statement)[0]);
  return (
    <>
      <p>
        {link ? <a href={link} rel="license noopener noreferrer">{licence.name}</a> : licence.name}
        <span className="muted">{BASIS[licence.basis] && `. ${BASIS[licence.basis]}`}</span>
      </p>
      {statement && <p>{statement}</p>}
      {licence.holder && <p className="muted">Chủ sở hữu bản quyền: {licence.holder}</p>}
      {!statement && !licence.holder && !link && <p className="muted">Chưa khai báo câu bản quyền.</p>}
    </>
  );
}

const sameTerms = (a: FileRights, b: FileRights) => a.status === b.status && a.embargoUntil === b.embargoUntil && JSON.stringify(a.licence) === JSON.stringify(b.licence);

/** Trạng thái truy cập và giấy phép của tài liệu. Số ngày còn lại do máy chủ tính, không dùng đồng hồ trình duyệt. */
export function LicenceBlock({ rights, language }: { rights: Rights; language: string }) {
  const { status, embargoUntil, today, files } = rights;
  const state = STATE[status];
  // Mọi tệp như nhau thì nói một lần; khác nhau thì kể từng tệp.
  const uniform = files.length <= 1 || files.every((file) => sameTerms(file, files[0] as FileRights));
  return (
    <section aria-labelledby="giay-phep">
      <h2 id="giay-phep">Giấy phép</h2>
      <p>
        <span className={state.className}>{stateText(status, embargoUntil, today)}</span>
        {' '}<span className="muted">{state.help}</span>
      </p>
      {files.length === 0 ? null : uniform ? (
        <Terms licence={files[0]?.licence ?? null} language={language} />
      ) : (
        <ul>
          {files.map((file, i) => (
            <li key={`${file.label}${i}`}>
              <strong>{file.label}</strong>: <span className={STATE[file.status].className}>{stateText(file.status, file.embargoUntil, today)}</span>
              <Terms licence={file.licence} language={language} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
