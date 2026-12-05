import { useEffect, useMemo } from 'react';
import { ghProduct, validateDraft } from '../lib/code';
import type { MatrixDraft, PublishIssue } from '../lib/types';

interface MatrixEditorProps {
  draft: MatrixDraft;
  onChange: (d: MatrixDraft) => void;
  /** 额外展示的校验结果（外部复用同一份检查）。 */
  onIssues?: (issues: PublishIssue[]) => void;
}

/** G / H 的 0/1 点击式矩阵编辑器，实时显示发布检查与 G·Hᵀ 乘积。 */
export function MatrixEditor({ draft, onChange, onIssues }: MatrixEditorProps) {
  const issues = useMemo(() => validateDraft(draft), [draft]);
  useEffect(() => {
    onIssues?.(issues);
  }, [issues, onIssues]);
  const gh = useMemo(() => {
    const structural = issues.some((i) => i.level === 'error' && i.message.includes('尺寸'));
    return structural ? null : ghProduct(draft);
  }, [draft, issues]);

  const toggle = (which: 'g' | 'h', i: number, j: number): void => {
    const next: MatrixDraft = {
      ...draft,
      g: draft.g.map((r) => [...r]),
      h: draft.h.map((r) => [...r])
    };
    next[which][i][j] = next[which][i][j] === 1 ? 0 : 1;
    onChange(next);
  };

  const renderMatrix = (which: 'g' | 'h', grid: number[][], name: string): JSX.Element => (
    <div>
      <h3>
        {name}（{grid.length}×{draft.n}）
      </h3>
      <table className="matrix">
        <thead>
          <tr>
            <th />
            {Array.from({ length: draft.n }, (_, j) => (
              <th key={j}>{j + 1}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row, i) => (
            <tr key={i}>
              <th>
                {which === 'g' ? `g${i + 1}` : `h${i + 1}`}
              </th>
              {row.map((v, j) => (
                <td key={j}>
                  <button
                    type="button"
                    className={`cell v${v}`}
                    onClick={() => toggle(which, i, j)}
                    aria-label={`${name}[${i + 1}][${j + 1}]=${v}`}
                  >
                    {v}
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div>
      <div className="grid2">
        {renderMatrix('g', draft.g, '生成矩阵 G')}
        {renderMatrix('h', draft.h, '校验矩阵 H')}
      </div>
      {gh && (
        <h3>
          G·Hᵀ 乘积（必须全零；非零项标红）
        </h3>
      )}
      {gh && (
        <table className="gh-table">
          <tbody>
            {gh.map((row, i) => (
              <tr key={i}>
                {row.map((v, j) => (
                  <td key={j} className={v === 1 ? 'bad' : ''}>
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {issues.length > 0 && (
        <ul className="issues">
          {issues.map((iss, idx) => (
            <li key={idx} className={iss.level}>
              <span className={`tag ${iss.level === 'error' ? 'err' : 'warn'}`}>{iss.level === 'error' ? '错误' : '警告'}</span>{' '}
              {iss.message}
            </li>
          ))}
        </ul>
      )}
      {issues.length === 0 && <p className="tag ok">尺寸、满行秩与 G·Hᵀ=0 全部通过，可发布</p>}
    </div>
  );
}
