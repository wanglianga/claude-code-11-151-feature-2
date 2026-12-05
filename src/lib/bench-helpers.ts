import { bit, gaussJordan, rankOf } from './gf2';
import { publishDraft, republish, validateDraft } from './code';
import type { CodeDef, MatrixDraft } from './types';

/** bench 专用：由 H 直接构造满秩 G 并发布（H 必须已满行秩）。 */
export function makeCodeFromH(name: string, h: number[][], n: number, k: number): CodeDef {
  const hRows = h.map((row) => {
    let m = 0;
    row.forEach((v, j) => {
      if (v) m |= 1 << j;
    });
    return m >>> 0;
  });
  if (rankOf(hRows, n) !== n - k) {
    throw new Error('bench H 不满行秩');
  }
  const { pivots, rref } = gaussJordan(hRows, n);
  const pivotCols = [...pivots.keys()];
  const freeCols: number[] = [];
  for (let j = 0; j < n; j++) if (!pivots.has(j)) freeCols.push(j);
  const gRows: number[] = [];
  for (const f of freeCols) {
    let v = 1 << f;
    for (let ri = 0; ri < pivotCols.length; ri++) {
      if ((rref[ri] & (1 << f)) !== 0) v |= 1 << pivotCols[ri];
    }
    gRows.push(v >>> 0);
  }
  const draft: MatrixDraft = {
    n,
    k,
    g: gRows.map((row) => {
      const out: number[] = [];
      for (let j = 0; j < n; j++) out.push((row >>> j) & 1);
      return out;
    }),
    h: h.map((r) => [...r])
  };
  const issues = validateDraft(draft);
  if (issues.some((i) => i.level === 'error')) throw new Error(issues.map((i) => i.message).join('; '));
  const code = publishDraft(draft, name);
  // 正交性二次确认
  for (const g of code.gRows) for (const hh of code.hRows) {
    let x = g & hh;
    let c = 0;
    while (x) {
      x &= x - 1;
      c++;
    }
    if (c & 1) throw new Error('G·Hᵀ ≠ 0');
  }
  return code;
}

export function ghOrthogonal(code: CodeDef): boolean {
  for (const g of code.gRows) {
    for (const h of code.hRows) {
      let x = g & h;
      let c = 0;
      while (x) {
        x &= x - 1;
        c++;
      }
      if (c & 1) return false;
    }
  }
  return true;
}

/** 由新 H 的零空间重建 G 并重新发布（模拟教师改一个校验式后重新发布码表）。 */
export function republishWithNewH(code: CodeDef, h: number[][]): CodeDef {
  const n = code.n;
  const k = code.k;
  const hRows = h.map((row) => {
    let m = 0;
    row.forEach((v, j) => {
      if (v) m |= 1 << j;
    });
    return m >>> 0;
  });
  const { pivots, rref } = gaussJordan(hRows, n);
  const pivotCols = [...pivots.keys()];
  const freeCols: number[] = [];
  for (let j = 0; j < n; j++) if (!pivots.has(j)) freeCols.push(j);
  const gRows: number[] = [];
  for (const f of freeCols) {
    let v = 1 << f;
    for (let ri = 0; ri < pivotCols.length; ri++) {
      if (bit(rref[ri], f) === 1) v |= 1 << pivotCols[ri];
    }
    gRows.push(v >>> 0);
  }
  const draft: MatrixDraft = {
    n,
    k,
    g: gRows.map((row) => {
      const out: number[] = [];
      for (let j = 0; j < n; j++) out.push(bit(row, j));
      return out;
    }),
    h: h.map((r) => [...r])
  };
  const issues = validateDraft(draft);
  if (issues.some((i) => i.level === 'error')) {
    throw new Error(issues.map((i) => i.message).join('; '));
  }
  return republish(code, draft);
}
