import { bit } from '../lib/gf2';

interface BitRowProps {
  value: number;
  n: number;
  /** 1 起始的号位标注（默认 1..n）。 */
  positions?: number[];
  onFlip?: (index: number) => void;
  /** 高亮的下标集合（如参与某条校验式的位）。 */
  highlights?: ReadonlySet<number>;
  /** 标记为“翻转”的下标，加红色描边。 */
  flipMarkers?: ReadonlySet<number>;
  /** 与另一行的差异位，加青色下划标记。 */
  diffMarkers?: ReadonlySet<number>;
  label?: string;
  /** 单元格宽度。 */
  cellW?: number;
}

/** 横向 SVG 位行：号位、0/1 方块；可点击翻转、可高亮校验参与位。 */
export function BitRow({
  value,
  n,
  positions,
  onFlip,
  highlights,
  flipMarkers,
  diffMarkers,
  label,
  cellW = 30
}: BitRowProps) {
  const h = 46;
  const w = n * cellW + (label ? 84 : 8);
  return (
    <svg className="bit-row" width={w} height={h} role="img" aria-label={label ?? '位行'}>
      {label && (
        <text x={2} y={26} className="svgtext" style={{ fontWeight: 700 }}>
          {label}
        </text>
      )}
      {Array.from({ length: n }, (_, j) => {
        const x = (label ? 80 : 6) + j * cellW;
        const v = bit(value, j);
        const hl = highlights?.has(j);
        const flipped = flipMarkers?.has(j);
        const diff = diffMarkers?.has(j);
        return (
          <g
            key={j}
            className={onFlip ? 'bit-cell flip' : 'bit-cell'}
            onClick={onFlip ? () => onFlip(j) : undefined}
          >
            <rect
              x={x}
              y={8}
              width={cellW - 4}
              height={22}
              rx={4}
              fill={v === 1 ? 'var(--one)' : 'var(--zero)'}
              stroke={flipped ? 'var(--danger)' : hl ? 'var(--accent-2)' : 'var(--border)'}
              strokeWidth={flipped || hl ? 2 : 1}
            />
            <text x={x + (cellW - 4) / 2} y={23} textAnchor="middle" className="bit-value">
              {v}
            </text>
            <text x={x + (cellW - 4) / 2} y={42} textAnchor="middle" className="bit-pos">
              {positions ? positions[j] : j + 1}
            </text>
            {diff && <line x1={x + 3} x2={x + cellW - 7} y1={33} y2={33} stroke="var(--accent-2)" strokeWidth={2} />}
            {hl && <circle cx={x + cellW - 7} cy={11} r={2.6} fill="var(--accent-2)" />}
          </g>
        );
      })}
    </svg>
  );
}
