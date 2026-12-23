import type { Segment } from '../lib/catalog';

export function Marked({ segments }: { segments: Segment[] }) {
  return segments.map(({ text, match }, i) => (match ? <mark key={i}>{text}</mark> : <span key={i}>{text}</span>));
}
