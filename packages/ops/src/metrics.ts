// Bộ đếm Prometheus tối thiểu (định dạng văn bản), không phụ thuộc thư viện. Tên theo https://prometheus.io/docs/practices/naming/.
type Labels = Record<string, string>;
const key = (labels: Labels) => Object.entries(labels).sort().map(([k, v]) => `${k}="${v.replace(/[\\"\n]/g, '_')}"`).join(',');
const BUCKETS = [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export class Registry {
  private readonly counters = new Map<string, Map<string, number>>();
  private readonly gauges = new Map<string, Map<string, number>>();
  private readonly histograms = new Map<string, Map<string, { buckets: number[]; sum: number; count: number }>>();
  private readonly help = new Map<string, string>();

  describe(name: string, text: string): void {
    this.help.set(name, text);
  }

  inc(name: string, labels: Labels = {}, by = 1): void {
    const series = this.counters.get(name) ?? this.counters.set(name, new Map()).get(name)!;
    const k = key(labels);
    series.set(k, (series.get(k) ?? 0) + by);
  }

  set(name: string, value: number, labels: Labels = {}): void {
    (this.gauges.get(name) ?? this.gauges.set(name, new Map()).get(name)!).set(key(labels), value);
  }

  observe(name: string, seconds: number, labels: Labels = {}): void {
    const series = this.histograms.get(name) ?? this.histograms.set(name, new Map()).get(name)!;
    const k = key(labels);
    const h = series.get(k) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((le, i) => { if (seconds <= le) h.buckets[i]! += 1; });
    h.sum += seconds;
    h.count += 1;
    series.set(k, h);
  }

  render(): string {
    const out: string[] = [];
    const head = (name: string, type: string) => out.push(`# HELP ${name} ${this.help.get(name) ?? name}`, `# TYPE ${name} ${type}`);
    const line = (name: string, labels: string, value: number) => out.push(`${name}${labels ? `{${labels}}` : ''} ${value}`);
    for (const [name, series] of this.counters) { head(name, 'counter'); for (const [k, v] of series) line(name, k, v); }
    for (const [name, series] of this.gauges) { head(name, 'gauge'); for (const [k, v] of series) line(name, k, v); }
    for (const [name, series] of this.histograms) {
      head(name, 'histogram');
      for (const [k, h] of series) {
        const sep = k ? `${k},` : '';
        BUCKETS.forEach((le, i) => line(`${name}_bucket`, `${sep}le="${le}"`, h.buckets[i]!));
        line(`${name}_bucket`, `${sep}le="+Inf"`, h.count);
        line(`${name}_sum`, k, h.sum);
        line(`${name}_count`, k, h.count);
      }
    }
    return `${out.join('\n')}\n`;
  }
}

/** Đường dẫn → mẫu: bỏ mã, số, chuỗi dài để nhãn không phình ra (không bao giờ đưa chuỗi truy vấn hay mã người dùng vào nhãn). */
export function routeOf(url: string): string {
  const path = url.split('?')[0] ?? '/';
  const parts = path.split('/').slice(0, 7).map((seg) => {
    if (!seg) return seg;
    if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(seg)) return ':id';
    if (/^\d+$/.test(seg) || seg.length > 24 || /\d{4,}/.test(seg)) return ':id';
    return seg;
  });
  return parts.join('/') || '/';
}
