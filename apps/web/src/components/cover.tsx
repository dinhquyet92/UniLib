const LOOKS = [
  { background: 'var(--primary)', color: '#fff' },
  { background: 'var(--accent)', color: '#23181a' },
  { background: '#8a4b28', color: '#fff' },
  { background: '#2f4a5c', color: '#fff' },
];

/** Bìa vẽ sẵn cho tài liệu chưa có ảnh bìa. Màu cố định theo mã tài liệu. */
export function Cover({ id, title, large = false }: { id: string; title: string; large?: boolean }) {
  const look = LOOKS[Number.parseInt(id.slice(-2), 16) % LOOKS.length];
  return (
    <div className={large ? 'cover large' : 'cover'} style={look} aria-hidden="true">
      <span>{title}</span>
    </div>
  );
}
