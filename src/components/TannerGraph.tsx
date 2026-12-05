import { useState } from 'react';
import { bit } from '../lib/gf2';
import type { CodeDef } from '../lib/types';

interface TannerGraphProps {
  code: CodeDef;
  /** 接收字 r（译码器视角）。 */
  received: number;
  syndromeValue: number;
}

/**
 * H 的二部校验图（SVG）：上排接收位节点 r_j，下排校验式节点 s_i，
 * H[i][j]=1 处连边。点某个综合位即高亮参与该 GF(2) 校验式的全部接收位，
 * 并展示异或方程；直观回答“哪条校验式发现了问题”。
 */
export function TannerGraph({ code, received, syndromeValue }: TannerGraphProps) {
  const { n, hRows } = code;
  const rows = hRows.length;
  const [selected, setSelected] = useState<number | null>(null);
  const cellW = Math.max(22, Math.min(30, Math.floor(900 / n)));
  const topX = (j: number): number => 24 + j * cellW;
  const bottomX = (i: number): number => 60 + i * 90;
  const width = Math.max(n * cellW + 48, rows * 90 + 120);
  const height = 150;

  const participating = selected === null ? new Set<number>() : new Set(
    Array.from({ length: n }, (_, j) => j).filter((j) => bit(hRows[selected], j) === 1)
  );

  return (
    <div>
      <svg width={width} height={height} role="img" aria-label="校验矩阵二部图">
        {/* 边 */}
        {hRows.map((row, i) =>
          Array.from({ length: n }, (_, j) =>
            bit(row, j) === 1 ? (
              <line
                key={`e${i}-${j}`}
                className={`edge${selected === i ? ' hl' : ''}`}
                x1={topX(j)}
                y1={30}
                x2={bottomX(i)}
                y2={108}
              />
            ) : null
          )
        )}
        {/* 接收位节点 */}
        {Array.from({ length: n }, (_, j) => (
          <g key={`b${j}`} className={`bitnode${participating.has(j) ? ' hl' : ''}`}>
            <circle cx={topX(j)} cy={30} r={9} />
            <text x={topX(j)} y={26} textAnchor="middle" className="svgtext">
              {bit(received, j)}
            </text>
            <text x={topX(j)} y={52} textAnchor="middle" className="bit-pos">
              {j + 1}
            </text>
          </g>
        ))}
        {/* 综合（校验式）节点 */}
        {hRows.map((_, i) => {
          const s = bit(syndromeValue, i);
          return (
            <g
              key={`s${i}`}
              className="synd-node"
              onClick={() => setSelected(selected === i ? null : i)}
            >
              <circle
                cx={bottomX(i)}
                cy={108}
                r={13}
                stroke={s === 1 ? 'var(--danger)' : selected === i ? 'var(--accent-2)' : 'var(--border)'}
                strokeWidth={s === 1 || selected === i ? 2.4 : 1}
              />
              <text x={bottomX(i)} y={112} textAnchor="middle" className="svgtext" style={{ fontWeight: 700 }}>
                {s}
              </text>
              <text x={bottomX(i)} y={138} textAnchor="middle" className="bit-pos">
                s{i + 1}
              </text>
            </g>
          );
        })}
      </svg>
      {selected === null ? (
        <p className="legend">点击下方综合位 sᵢ，高亮参与第 i 条校验式的接收位（红色描边的综合位表示该式校验失败）。</p>
      ) : (
        <div className="panel" style={{ margin: '8px 0 0', padding: 10 }}>
          <strong>校验式 s{selected + 1}：</strong>
          <span className="mono">
            {[...participating].map((j) => `r${j + 1}`).join(' ⊕ ')} ={' '}
            {[...participating].reduce((acc, j) => acc ^ bit(received, j), 0 as number)}
          </span>
          <span className={`tag ${bit(syndromeValue, selected) === 1 ? 'err' : 'ok'}`} style={{ marginLeft: 10 }}>
            综合位 s{selected + 1} = {bit(syndromeValue, selected)}
            {bit(syndromeValue, selected) === 1 ? '（该式发现问题）' : '（通过）'}
          </span>
          <div className="muted" style={{ marginTop: 6 }}>
            参与位（号位）：{[...participating].map((j) => j + 1).join('、') || '无（H 该行为零）'}
          </div>
        </div>
      )}
    </div>
  );
}
