import type { Detail } from './types';
import { PERSON_STATUS } from './types';
import styles from './du-lieu-ca-nhan.module.css';

/** Bản xem trước việc xoá: làm được hết hay chỉ phần tuỳ chọn, và vì sao. Không hiện dữ liệu của người đó. */
export function ErasePreview({ detail }: { detail: Pick<Detail, 'canErase' | 'holds' | 'person'> }) {
  const { canErase, holds, person } = detail;
  if (canErase) {
    return <p><strong>Xoá được toàn bộ.</strong> Hồ sơ được ẩn danh, phiên đăng nhập bị thu hồi, ghi chú và dữ liệu tuỳ chọn bị xoá hẳn. Sổ phí và chứng từ phải giữ theo quy định vẫn còn nhưng không còn tên người này.</p>;
  }
  return (
    <div>
      <p><strong>Chỉ xoá phần tuỳ chọn</strong> vì:</p>
      <ul className={styles.holds}>
        {holds.map((hold) => <li key={`${hold.source}-${hold.code}`}>{hold.message.vi}</li>)}
        {person && person.status !== 'departed' && <li>Hồ sơ {PERSON_STATUS[person.status] ?? person.status}, chưa ở trạng thái đã rời trường</li>}
      </ul>
      <p className={styles.sub}>Phần còn lại giữ nguyên cho tới khi hết nghĩa vụ; người gửi được báo rõ phần giữ và lý do.</p>
    </div>
  );
}
