import { useMemo, useState } from 'react';
import { recoverMessageTrace } from '../lib/code';
import { toBits, weight } from '../lib/gf2';
import type { CodeDef, DecodeResult, ErrorCandidate } from '../lib/types';
import { BitRow } from './BitRow';

interface CandidatePanelProps {
  code: CodeDef;
  received: number;
  result: DecodeResult;
}

/** 候选列表：点候选显示修正前后位行差异，以及由 G 反求消息的完整消元过程。 */
export function CandidatePanel({ code, received, result }: CandidatePanelProps) {
  const [selectedMask, setSelectedMask] = useState<number | null>(null);
  const selected: ErrorCandidate | undefined =
    result.candidates.find((c) => c.mask === selectedMask) ?? result.candidates[0];

  const trace = useMemo(
    () => (selected ? recoverMessageTrace(code, selected.corrected) : null),
    [code, selected]
  );

  if (result.candidates.length === 0) {
    return <p className="muted">半径内无候选。</p>;
  }

  const diffBits = new Set<number>();
  if (selected) {
    const d = (received ^ selected.corrected) >>> 0;
    for (let j = 0; j < code.n; j++) if (((d >>> j) & 1) === 1) diffBits.add(j);
  }

  return (
    <div>
      <div className="scroll">
        {result.candidates.map((c) => (
          <div
            key={c.mask}
            className={`candidate${selected?.mask === c.mask ? ' selected' : ''}`}
            onClick={() => setSelectedMask(c.mask)}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong>
                错误掩码 e = <span className="mono">{toBits(c.mask, code.n)}</span>
              </strong>
              <span className="tag info">重量 {c.weight}</span>
            </div>
            <div className="muted mono" style={{ fontSize: 12, marginTop: 4 }}>
              翻位（号位）：
              {Array.from({ length: code.n }, (_, j) => j)
                .filter((j) => ((c.mask >>> j) & 1) === 1)
                .map((j) => j + 1)
                .join('、') || '无（零掩码）'}
            </div>
          </div>
        ))}
      </div>

      {selected && trace && (
        <div className="panel" style={{ marginTop: 10 }}>
          <h3>修正前后对比（c′ = r ⊕ e）</h3>
          <div style={{ overflowX: 'auto' }}>
            <BitRow value={received} n={code.n} label="接收 r" diffMarkers={diffBits} />
            <br />
            <BitRow value={selected.corrected} n={code.n} label="修正 c′" diffMarkers={diffBits} />
          </div>
          <p className="muted" style={{ fontSize: 12 }}>
            共 {diffBits.size} 位不同；修正字重量 {weight(selected.corrected)}。
          </p>

          <h3>由 G 反求消息：解 m·G = c′（不假设前 k 位即消息）</h3>
          <dl className="kv">
            <dt>增广系统</dt>
            <dd>
              {trace.equations.map((eq, j) => (
                <span key={j} className="pill" style={{ marginRight: 4, display: 'inline-block', marginBottom: 3 }}>
                  {toBits(eq.coefficients, code.k)}|{eq.rhs}
                </span>
              ))}
              <div className="muted" style={{ marginTop: 4 }}>
                每行是转置增广矩阵 [Gᵀ | c′ᵀ] 的第 j 行：左侧 k 个系数为 G 的第 j 列，右端为修正字的第 j 位。
              </div>
            </dd>
            {trace.freeVars.length > 0 && (
              <>
                <dt>自由变量</dt>
                <dd>{trace.freeVars.map((v) => `m${v}`).join('、')}（取 0）</dd>
              </>
            )}
            <dt>解出消息</dt>
            <dd>
              {trace.solution === null
                ? '无解：修正字不在码空间'
                : `m = ${toBits(trace.solution, code.k)}（整数 ${trace.solution}），回代验证 ${trace.verified ? '✓ 成立' : '✗'}`}
            </dd>
          </dl>
          <details>
            <summary className="muted" style={{ cursor: 'pointer' }}>
              展开 GF(2) 消元步骤（{trace.steps.length} 步）
            </summary>
            <div className="steps">
              {trace.steps.map((s, i) => (
                <div key={i}>{s}</div>
              ))}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
