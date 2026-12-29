import type { CSSProperties } from 'react';
import { code128Path, encodable } from '../../lib/nhan/code128';
import { qrMatrix, qrPath } from '../../lib/nhan/qr';
import css from './in-nhan.module.css';
import { callLines, cellOrigin, type Look, type Placed, perPage, type Template } from './templates';
import { AFFILIATION, type CardLabel, dmy, isCard, type ItemLabel, type Label } from './types';

export interface SheetContext {
  readonly template: Template;
  readonly offset: { x: number; y: number };
  /** Địa chỉ cổng bạn đọc để dựng QR nhãn gáy; null thì không in QR. */
  readonly webBase: string | null;
  readonly school: string;
}

const mm = (value: number) => `${value}mm`;

/** Các trang đúng cỡ giấy (mm), mỗi trang một `section`. `mode='margin'`: trang thử lề, chỉ vẽ ô đầu và ô cuối. */
export function Sheets({ context, pages, mode = 'labels' }: { context: SheetContext; pages: readonly (readonly Placed<Label>[])[]; mode?: 'labels' | 'margin' }) {
  const { template } = context;
  const shown = mode === 'margin' ? [[...(pages[0] ?? [])]] : pages;
  return (
    <div className={css.sheets}>
      {shown.map((slots, page) => (
        <section key={page} className={css.sheet} style={{ width: mm(template.page.w), height: mm(template.page.h), '--page-h': mm(template.page.h) } as CSSProperties} aria-label={`Trang ${page + 1}`}>
          {slots.map((placed) => {
            if (mode === 'margin' && placed.slot !== 0 && placed.slot !== perPage(template) - 1) return null;
            const { left, top } = cellOrigin(template, placed.col, placed.row, context.offset);
            const style: CSSProperties = { left: mm(left), top: mm(top), width: mm(template.cell.w), height: mm(template.cell.h) };
            return (
              <div key={placed.slot} className={mode === 'margin' ? css.testcell : css.cell} style={style} data-slot={placed.slot + 1} data-used={placed.item ? '' : undefined}>
                {mode === 'margin' ? <Ruler template={template} left={left} top={top} slot={placed.slot + 1} /> : placed.item && <Face label={placed.item} context={context} />}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function Ruler({ template, left, top, slot }: { template: Template; left: number; top: number; slot: number }) {
  return (
    <>
      <span className={css.cross} aria-hidden="true" />
      <span className={css.rulertext}>Ô {slot}: {template.cell.w}×{template.cell.h} mm, cách mép giấy {left} và {top} mm</span>
    </>
  );
}

function Face({ label, context }: { label: Label; context: SheetContext }) {
  const { look } = context.template;
  return isCard(label) ? <Card label={label} context={context} /> : <Item label={label} look={look} context={context} />;
}

function Barcode({ text, high }: { text: string; high: number }) {
  if (!encodable(text)) return <span className={css.nobar}>{text}</span>;
  const { d, width, height } = code128Path(text, { height: 10, quiet: 4 });
  return (
    <svg className={css.barcode} style={{ height: mm(high) }} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

function Qr({ text, size }: { text: string; size: number }) {
  const matrix = qrMatrix(text);
  const quiet = 2;
  const side = matrix.length + quiet * 2;
  return (
    <svg className={css.qr} style={{ width: mm(size), height: mm(size) }} viewBox={`${-quiet} ${-quiet} ${side} ${side}`} shapeRendering="crispEdges" aria-hidden="true">
      <path d={qrPath(matrix)} fill="currentColor" />
    </svg>
  );
}

const where = ({ library, shelf }: ItemLabel) => [library, shelf].filter(Boolean).join(' · ');

function Item({ label, look, context }: { label: ItemLabel; look: Look; context: SheetContext }) {
  const lines = callLines(label.callNumber);
  const url = context.webBase ? `${context.webBase}/vi/tai-lieu/${label.instanceId}` : null;
  const call = lines.map((line, at) => <span key={at}>{line}</span>);
  switch (look) {
    case 'spine':
      return (
        <div className={`${css.face} ${css.spine}`}>
          {url && <Qr text={url} size={11} />}
          <div className={css.call}>{call}</div>
          <p className={css.small}>{where(label)}</p>
          <Barcode text={label.barcode} high={6} />
          <p className={css.code}>{label.barcode}</p>
        </div>
      );
    case 'spine-tall':
      return (
        <div className={`${css.face} ${css.tall}`}>
          <div className={css.vertical}>{call}</div>
          <Barcode text={label.barcode} high={5} />
          <p className={css.code}>{label.barcode}</p>
        </div>
      );
    case 'barcode':
      return (
        <div className={`${css.face} ${css.plain}`}>
          <p className={css.small}>{where(label)}</p>
          <Barcode text={label.barcode} high={9} />
          <p className={css.code}>{label.barcode}</p>
          <div className={`${css.call} ${css.row}`}>{call}</div>
        </div>
      );
    case 'small':
      return (
        <div className={`${css.face} ${css.plain}`}>
          <Barcode text={label.barcode} high={7} />
          <p className={css.code}>{label.barcode}</p>
          <div className={`${css.call} ${css.row}`}>{call}</div>
        </div>
      );
    default:
      return (
        <div className={`${css.face} ${css.wide}`}>
          <div className={css.side}>
            <div className={css.call}>{call}</div>
            <p className={css.title}>{label.title}</p>
            <p className={css.small}>{where(label)}</p>
          </div>
          {url && <Qr text={url} size={18} />}
          <div className={css.under}>
            <Barcode text={label.barcode} high={8} />
            <p className={css.code}>{label.barcode}</p>
          </div>
        </div>
      );
  }
}

function Card({ label, context }: { label: CardLabel; context: SheetContext }) {
  return (
    <div className={`${css.face} ${css.card}`}>
      <p className={css.school}>{context.school}</p>
      <p className={css.name}>{label.name}</p>
      <p className={css.kind}>{[label.kind && (AFFILIATION[label.kind] ?? label.kind), label.validTo && `Có giá trị đến ${dmy(label.validTo)}`].filter(Boolean).join(' · ')}</p>
      <div className={css.under}>
        <div className={css.cardbar}>
          <Barcode text={label.code} high={10} />
          <p className={css.code}>{label.code}</p>
        </div>
        <Qr text={label.code} size={20} />
      </div>
    </div>
  );
}
