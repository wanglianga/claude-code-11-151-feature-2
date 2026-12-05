import {
  bit,
  columnsOf,
  gaussJordan,
  matVec,
  rankOf,
  solveLeftVector,
  vecMat,
  xor
} from './gf2';
import type { CodeDef, MatrixDraft, PublishIssue } from './types';

let seq = 0;
export function uid(prefix = 'id'): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

/** 新建全零草稿。 */
export function emptyDraft(n: number, k: number): MatrixDraft {
  return {
    n,
    k,
    g: Array.from({ length: k }, () => new Array<number>(n).fill(0)),
    h: Array.from({ length: n - k }, () => new Array<number>(n).fill(0))
  };
}

/** 0/1 二维数组 <-> 行位掩码。 */
export function rowsFromGrid(grid: number[][]): number[] {
  return grid.map((row) => {
    let m = 0;
    row.forEach((v, j) => {
      if (v) m |= 1 << j;
    });
    return m >>> 0;
  });
}

export function gridFromRows(rows: number[], n: number): number[][] {
  return rows.map((r) => {
    const out: number[] = [];
    for (let j = 0; j < n; j++) out.push(bit(r, j));
    return out;
  });
}

export function draftFromCode(code: CodeDef): MatrixDraft {
  return {
    n: code.n,
    k: code.k,
    g: gridFromRows(code.gRows, code.n),
    h: gridFromRows(code.hRows, code.n)
  };
}

/** 尺寸与取值检查，返回规范化错误列表（不含秩/正交这种代数检查）。 */
export function structuralIssues(d: MatrixDraft): PublishIssue[] {
  const issues: PublishIssue[] = [];
  const { n, k } = d;
  if (!Number.isInteger(n) || !Number.isInteger(k) || n <= 0 || k <= 0 || k >= n) {
    issues.push({ level: 'error', message: `尺寸非法：要求 0 < k < n（当前 n=${n}, k=${k}）` });
    return issues;
  }
  if (n > 32) issues.push({ level: 'error', message: `n=${n} 超过上限 32` });
  if (k > 16) issues.push({ level: 'error', message: `k=${k} 超过上限 16` });
  if (d.g.length !== k || d.g.some((r) => r.length !== n)) {
    issues.push({ level: 'error', message: `G 必须是 ${k}×${n} 的 0/1 矩阵` });
  }
  if (d.h.length !== n - k || d.h.some((r) => r.length !== n)) {
    issues.push({ level: 'error', message: `H 必须是 ${n - k}×${n} 的 0/1 矩阵` });
  }
  const bad = [...d.g.flat(), ...d.h.flat()].some((v) => v !== 0 && v !== 1);
  if (bad) issues.push({ level: 'error', message: '矩阵元素只能是 0 或 1' });
  return issues;
}

/**
 * 发布前代数检查：
 * 1) G 满行秩 k；2) H 满行秩 n-k；3) G·H^T = 0（尺寸合法时）。
 */
export function validateDraft(d: MatrixDraft): PublishIssue[] {
  const issues = structuralIssues(d);
  if (issues.some((i) => i.level === 'error')) return issues;
  const gRows = rowsFromGrid(d.g);
  const hRows = rowsFromGrid(d.h);
  const { n, k } = d;

  const rankG = rankOf(gRows, n);
  if (rankG !== k) {
    issues.push({ level: 'error', message: `G 不满行秩：rank(G)=${rankG}，要求 ${k}` });
  }
  const rankH = rankOf(hRows, n);
  if (rankH !== n - k) {
    issues.push({ level: 'error', message: `H 不满行秩：rank(H)=${rankH}，要求 ${n - k}` });
  }
  // G·H^T：每个 G 行与每个 H 行的 GF(2) 内积必须为 0。
  const gh: number[][] = [];
  let orthogonal = true;
  for (let i = 0; i < gRows.length; i++) {
    const row: number[] = [];
    for (let j = 0; j < hRows.length; j++) {
      const v = (() => {
        let x = gRows[i] & hRows[j];
        let c = 0;
        while (x) {
          x &= x - 1;
          c++;
        }
        return c & 1;
      })();
      row.push(v);
      if (v !== 0) orthogonal = false;
    }
    gh.push(row);
  }
  if (!orthogonal) {
    issues.push({
      level: 'error',
      message: '正交性失败：G·Hᵀ ≠ 0（矩阵内容见下方乘积表，非零项标红）'
    });
  }
  // 警告：H 存在重复列（仍可能满秩），提示会产生同重量歧义。
  const hCols = columnsOf(hRows, n);
  const seen = new Map<number, number[]>();
  hCols.forEach((c, j) => {
    const list = seen.get(c) ?? [];
    list.push(j);
    seen.set(c, list);
  });
  const dup = [...seen.entries()].filter(([, list]) => list.length > 1);
  if (dup.length > 0) {
    issues.push({
      level: 'warning',
      message: `H 有 ${dup.length} 组重复列（如位 ${dup[0][1].map((p) => p + 1).join('、')}）：单比特错误会产生歧义候选，但矩阵仍可发布`
    });
  }
  return issues;
}

/** 最近一次校验的 G·Hᵀ 乘积（供 UI 展示）。 */
export function ghProduct(d: MatrixDraft): number[][] {
  const gRows = rowsFromGrid(d.g);
  const hRows = rowsFromGrid(d.h);
  return gRows.map((gr) =>
    hRows.map((hr) => {
      let x = gr & hr;
      let c = 0;
      while (x) {
        x &= x - 1;
        c++;
      }
      return c & 1;
    })
  );
}

/** 把合格草稿发布为新的 CodeDef（新版本号使旧索引失效）。 */
export function publishDraft(d: MatrixDraft, name: string, note?: string): CodeDef {
  const issues = validateDraft(d);
  if (issues.some((i) => i.level === 'error')) {
    throw new Error('草稿未通过发布检查，不能发布');
  }
  return {
    id: uid('code'),
    name,
    n: d.n,
    k: d.k,
    gRows: rowsFromGrid(d.g),
    hRows: rowsFromGrid(d.h),
    createdAt: Date.now(),
    version: 1,
    note
  };
}

/** 用编辑后的草稿重新发布：保留 id，version+1，旧综合表作废。 */
export function republish(code: CodeDef, d: MatrixDraft): CodeDef {
  const issues = validateDraft(d);
  if (issues.some((i) => i.level === 'error')) {
    throw new Error('草稿未通过发布检查，不能重新发布');
  }
  return {
    ...code,
    n: d.n,
    k: d.k,
    gRows: rowsFromGrid(d.g),
    hRows: rowsFromGrid(d.h),
    version: code.version + 1
  };
}

/** 编码：c = m·G。不假设前 k 位是消息位。 */
export function encode(code: CodeDef, message: number): number {
  return vecMat(message, code.gRows, code.n);
}

/** 综合：s = H·rᵀ。 */
export function syndrome(code: CodeDef, r: number): number {
  return matVec(code.hRows, r, code.n);
}

/** 由修正码字反求消息：解 m·G = c；返回 null 表示 c 不在码空间。 */
export function recoverMessage(code: CodeDef, corrected: number): number | null {
  return solveLeftVector(code.gRows, code.n, corrected);
}

export interface RecoverTrace {
  /** 转置增广系统 Gᵀ mᵀ = cᵀ 的每一行：系数项（G 的列）+ 右端 c_j。 */
  equations: Array<{ coefficients: number; rhs: 0 | 1 }>;
  /** 消元过程的人类可读步骤。 */
  steps: string[];
  /** 自由变量（取 0）。 */
  freeVars: number[];
  /** 主元变量及其解出的值。 */
  pivotVars: Array<{ variable: number; value: 0 | 1 }>;
  solution: number | null;
  /** 回代验证 m·G 是否等于修正字。 */
  verified: boolean;
}

/** 带完整消元轨迹的消息反求，供界面展示“由 G 反求消息”的每一步。 */
export function recoverMessageTrace(code: CodeDef, corrected: number): RecoverTrace {
  const { gRows, n, k } = code;
  const equations: RecoverTrace['equations'] = [];
  const a: number[] = new Array(n);
  for (let j = 0; j < n; j++) {
    let line = 0;
    for (let i = 0; i < k; i++) {
      if (bit(gRows[i], j) === 1) line |= 1 << i;
    }
    const rhs = bit(corrected, j);
    if (rhs === 1) line |= 1 << k;
    a[j] = line >>> 0;
    equations.push({ coefficients: line & ((1 << k) - 1), rhs });
  }
  const steps: string[] = [];
  steps.push(`建立转置增广系统 [Gᵀ | cᵀ]：共 ${n} 行、${k} 个未知量 m₀..m${k - 1}，在 GF(2) 上高斯-若尔当消元。`);
  let r = 0;
  const pivotVar = new Map<number, number>();
  for (let c = 0; c < k && r < n; c++) {
    let sel = -1;
    for (let i = r; i < n; i++) if (bit(a[i], c) === 1) { sel = i; break; }
    if (sel === -1) {
      steps.push(`变量 m${c} 在第 ${r + 1} 行起无主元，记为自由变量。`);
      continue;
    }
    if (sel !== r) {
      [a[r], a[sel]] = [a[sel], a[r]];
      steps.push(`交换增广矩阵第 ${r + 1}、${sel + 1} 行，使 m${c} 成为主元。`);
    }
    for (let i = 0; i < n; i++) {
      if (i !== r && bit(a[i], c) === 1) {
        a[i] = xor(a[i], a[r]);
        steps.push(`第 ${i + 1} 行 ← 第 ${i + 1} 行 ⊕ 第 ${r + 1} 行（消去 m${c}）。`);
      }
    }
    pivotVar.set(c, r);
    r++;
  }
  const coefMask = (1 << k) - 1;
  let consistent = true;
  for (let i = 0; i < n; i++) {
    if ((a[i] & coefMask) === 0 && bit(a[i], k) === 1) {
      consistent = false;
      steps.push(`第 ${i + 1} 行系数全零而右端为 1：系统不一致，修正字不在码空间。`);
      break;
    }
  }
  const freeVars: number[] = [];
  for (let v = 0; v < k; v++) if (!pivotVar.has(v)) freeVars.push(v);
  const pivotVars: RecoverTrace['pivotVars'] = [];
  let solution: number | null = null;
  if (consistent) {
    if (freeVars.length > 0) steps.push(`自由变量 ${freeVars.map((v) => `m${v}`).join('、')} 取 0（求一个特解）。`);
    let m = 0;
    for (const [variable, rowIdx] of pivotVar) {
      const value = bit(a[rowIdx], k);
      pivotVars.push({ variable, value });
      if (value === 1) m |= 1 << variable;
      steps.push(`主元变量 m${variable} = 增广位 = ${value}。`);
    }
    solution = m >>> 0;
  }
  const verified = solution !== null && vecMat(solution, gRows, n) === (corrected >>> 0);
  if (solution !== null) steps.push(verified ? '回代验证 m·G = c：成立。' : '回代验证 m·G = c：不成立（不应发生）。');
  return { equations, steps, freeVars, pivotVars, solution, verified };
}

/** 接收字 = 码字 XOR 错误掩码。 */
export function applyError(codeword: number, mask: number): number {
  return xor(codeword, mask);
}

/**
 * 求 H 的零空间的一组基底（共 n-rank(H) 个线性无关行向量掩码），
 * 用于由校验矩阵直接构造生成矩阵。
 */
export function nullspaceBasis(hRows: number[], n: number): number[] {
  const { rank, pivots, rref } = gaussJordan(hRows, n);
  const pivotCols = [...pivots.keys()];
  const freeCols: number[] = [];
  for (let j = 0; j < n; j++) if (!pivots.has(j)) freeCols.push(j);
  const basis: number[] = [];
  for (const f of freeCols) {
    let v = 1 << f; // 自由变量取 1，其余自由变量 0
    for (let ri = 0; ri < rank; ri++) {
      const pc = pivotCols[ri];
      // 主元变量 = 该主元行在自由列 f 上的系数（RREF 中主元列为单位形）
      if (bit(rref[ri], f) === 1) v |= 1 << pc;
    }
    basis.push(v >>> 0);
  }
  return basis;
}
