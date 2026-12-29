/**
 * Phần tính toán thuần của gộp và hoàn tác: `from` đem gì sang `into`, phần nào thật sự là mới, và khi hoàn tác thì lấy lại phần nào.
 * Mọi thứ là tập chuỗi để ba loại (tên khác, uri, tham chiếu) dùng chung một luật.
 */
const PARTS = ['variants', 'sameAs', 'refs', 'person'] as const;
type Part = (typeof PARTS)[number];

export type RefKind = 'see_also' | 'broader' | 'narrower';
export interface Ref { readonly to: string; readonly kind: RefKind }
export const INVERSE: Readonly<Record<RefKind, RefKind>> = { see_also: 'see_also', broader: 'narrower', narrower: 'broader' };

/** Nguyên dòng trong CSDL (to_jsonb), để hoàn tác dựng lại đúng từng cột. */
export interface Snapshot {
  readonly authority: { readonly id: string; readonly kind: string; readonly label: string; readonly variants: string[]; readonly uri: string | null; readonly person_id: string | null };
  readonly ext: { readonly same_as: string[]; readonly [column: string]: unknown } | null;
  readonly refs: readonly Ref[];
}
/** Phần một lần gộp đã thêm vào `into`. ext: lần gộp này tạo ra dòng mở rộng của `into`. */
export type Added = Readonly<Record<Part, readonly string[]>> & { readonly ext: boolean };

export const refKey = ({ to, kind }: Ref) => `${kind}:${to}`;
export const refOf = (key: string): Ref => {
  const at = key.indexOf(':');
  return { kind: key.slice(0, at) as RefKind, to: key.slice(at + 1) };
};
const unique = (values: readonly string[]) => [...new Set(values)];

/** Mọi thứ `from` có thể đem sang. */
function given({ authority, ext, refs }: Snapshot, intoId: string): Record<Part, string[]> {
  return {
    variants: unique([authority.label, ...authority.variants]),
    sameAs: unique([...(authority.uri ? [authority.uri] : []), ...(ext?.same_as ?? [])]),
    refs: refs.filter(({ to }) => to !== intoId).map(refKey),
    person: authority.person_id ? [authority.person_id] : [],
  };
}

/** Những gì `into` chưa có. */
export function additions(from: Snapshot, into: Snapshot): Added {
  const all = given(from, into.authority.id);
  const { label, variants, uri, person_id: person } = into.authority;
  const targets = new Set(into.refs.map(({ to }) => to));
  return {
    variants: all.variants.filter((name) => name !== label && !variants.includes(name)),
    sameAs: all.sameAs.filter((other) => other !== uri && !into.ext?.same_as.includes(other)),
    refs: all.refs.filter((key) => !targets.has(refOf(key).to)),
    person: person ? [] : all.person,
    ext: into.ext === null,
  };
}

export interface OtherMerge { readonly id: string; readonly from: Snapshot; readonly added: Added }

/**
 * Hoàn tác một lần gộp khi `into` còn nhận những lần gộp khác. Phần mà lần gộp khác cũng đem tới thì ở lại, và từ đây lần gộp đó
 * đứng tên; nhờ vậy hoàn tác theo thứ tự nào cũng về đúng dữ liệu ban đầu.
 */
export function release(added: Added, others: readonly OtherMerge[], intoId: string): { remove: Added; heirs: Map<string, Added> } {
  const heirs = new Map<string, Added>();
  const current = (merge: OtherMerge) => heirs.get(merge.id) ?? merge.added;
  const remove = { variants: [] as string[], sameAs: [] as string[], refs: [] as string[], person: [] as string[], ext: false };
  for (const part of PARTS) {
    for (const value of added[part]) {
      const heir = others.find((merge) => given(merge.from, intoId)[part].includes(value));
      if (!heir) remove[part].push(value);
      else heirs.set(heir.id, { ...current(heir), [part]: unique([...current(heir)[part], value]) });
    }
  }
  if (added.ext) {
    const heir = others[0];
    if (heir) heirs.set(heir.id, { ...current(heir), ext: true });
    else remove.ext = true;
  }
  return { remove, heirs };
}
