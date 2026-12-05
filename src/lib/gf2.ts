/**
 * GF(2) 基础运算。
 * 位向量用 number（uint32）表示，n <= 32；最高位下标 31 用 >>> 0 处理。
 * 矩阵用 number[] 表示，每个元素是一行（位掩码），位 j 表示第 j 列（j 从 0 开始）。
 */

export const MAX_N = 32;

/** 两个位向量在 GF(2) 上相加（按位异或）。 */
export function xor(a: number, b: number): number {
  return (a ^ b) >>> 0;
}

/** 位向量的汉明重量（1 的个数）。 */
export function weight(v: number): number {
  let x = v >>> 0;
  let c = 0;
  while (x !== 0) {
    x &= x - 1;
    c++;
  }
  return c;
}

/** 取第 j 位。 */
export function bit(v: number, j: number): 0 | 1 {
  return ((v >>> j) & 1) as 0 | 1;
}

/** 翻转第 j 位。 */
export function flip(v: number, j: number): number {
  return (v ^ (1 << j)) >>> 0;
}

/** 点积（GF(2)）：两个位向量对应位相乘之和模 2，等价于 popcount(a & b) mod 2。 */
export function dot(a: number, b: number): 0 | 1 {
  return (weight((a & b) >>> 0) & 1) as 0 | 1;
}

/** 矩阵（行向量数组）与列向量 v 的乘积，返回列向量；列向量也以位掩码表示。 */
export function matVec(rows: number[], v: number, _cols: number): number {
  let out = 0;
  for (let i = 0; i < rows.length; i++) {
    if (dot(rows[i], v) === 1) out |= 1 << i;
  }
  return out >>> 0;
}

/** 行向量 m（位掩码，位 i 表示第 i 个消息位）乘矩阵 rows，返回行向量位掩码。 */
export function vecMat(m: number, rows: number[], _cols: number): number {
  let out = 0;
  for (let i = 0; i < rows.length; i++) {
    if (bit(m, i) === 1) out = xor(out, rows[i]);
  }
  return out;
}

/** 矩阵转置后的行（即原矩阵的列），用于 H*r^T 的按列累加实现。 */
export function columnsOf(rows: number[], cols: number): number[] {
  const colsOut: number[] = new Array(cols).fill(0);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    for (let j = 0; j < cols; j++) {
      if (bit(row, j) === 1) colsOut[j] |= 1 << i;
    }
  }
  return colsOut;
}

/**
 * GF(2) 高斯-若尔当消元，返回 { rank, pivots, rref }。
 * pivots[j] 记录主元列 j 对应的行号（无主元则不在表中）。
 */
export function gaussJordan(rows: number[], cols: number): {
  rank: number;
  pivots: Map<number, number>;
  rref: number[];
} {
  const a = rows.map((r) => r >>> 0);
  const pivots = new Map<number, number>();
  let r = 0;
  for (let c = 0; c < cols && r < a.length; c++) {
    let sel = -1;
    for (let i = r; i < a.length; i++) {
      if (bit(a[i], c) === 1) {
        sel = i;
        break;
      }
    }
    if (sel === -1) continue;
    [a[r], a[sel]] = [a[sel], a[r]];
    for (let i = 0; i < a.length; i++) {
      if (i !== r && bit(a[i], c) === 1) a[i] = xor(a[i], a[r]);
    }
    pivots.set(c, r);
    r++;
  }
  return { rank: r, pivots, rref: a };
}

/** 矩阵的 GF(2) 秩。 */
export function rankOf(rows: number[], cols: number): number {
  return gaussJordan(rows, cols).rank;
}

/**
 * 解 GF(2) 左乘线性系统 x·A = y（A 为 rows.length×cols，x 长度 = rows.length）。
 * 通过转置增广消元 Aᵀ xᵀ = yᵀ 求解，x 的坐标对应 A 的“原始行”而非消元后的行；
 * 无解返回 null。用于由修正码字 c = mG 反求消息 m（不假设系统位）。
 */
export function solveLeftVector(rows: number[], cols: number, y: number): number | null {
  const rowCount = rows.length;
  // 增广矩阵：cols 行 × (rowCount+1) 列，前 rowCount 列为 Aᵀ，末列为 y。
  const a: number[] = new Array(cols);
  for (let j = 0; j < cols; j++) {
    let line = 0;
    for (let i = 0; i < rowCount; i++) {
      if (bit(rows[i], j) === 1) line |= 1 << i;
    }
    if (bit(y, j) === 1) line |= 1 << rowCount;
    a[j] = line >>> 0;
  }
  const coefMask = (1 << rowCount) - 1;
  let r = 0;
  const pivotVar = new Map<number, number>(); // 主元列(变量号) -> 行号
  for (let c = 0; c < rowCount && r < cols; c++) {
    let sel = -1;
    for (let i = r; i < cols; i++) {
      if (bit(a[i], c) === 1) {
        sel = i;
        break;
      }
    }
    if (sel === -1) continue;
    [a[r], a[sel]] = [a[sel], a[r]];
    for (let i = 0; i < cols; i++) {
      if (i !== r && bit(a[i], c) === 1) a[i] = xor(a[i], a[r]);
    }
    pivotVar.set(c, r);
    r++;
  }
  // 一致性：系数部分全零的行，增广位必须为 0
  for (let i = 0; i < cols; i++) {
    if ((a[i] & coefMask) === 0 && bit(a[i], rowCount) === 1) return null;
  }
  // 自由变量取 0，主元变量从对应 RREF 行的增广位读出
  let x = 0;
  for (const [variable, rowIdx] of pivotVar) {
    if (bit(a[rowIdx], rowCount) === 1) x |= 1 << variable;
  }
  return x >>> 0;
}

/** 枚举重量恰为 w 的所有 n 位掩码，通过回调输出（避免大数组分配）。 */
export function enumerateMasksOfWeight(
  n: number,
  w: number,
  cb: (mask: number) => void
): void {
  if (w < 0 || w > n) return;
  if (w === 0) {
    cb(0);
    return;
  }
  const combo: number[] = new Array(w);
  const rec = (start: number, depth: number): void => {
    if (depth === w) {
      let m = 0;
      for (const p of combo) m |= 1 << p;
      cb(m >>> 0);
      return;
    }
    for (let i = start; i <= n - (w - depth); i++) {
      combo[depth] = i;
      rec(i + 1, depth + 1);
    }
  };
  rec(0, 0);
}

/** C(n, w)。 */
export function binom(n: number, w: number): number {
  if (w < 0 || w > n) return 0;
  let num = 1;
  let den = 1;
  for (let i = 1; i <= w; i++) {
    num *= n - w + i;
    den *= i;
  }
  return num / den;
}

/** 重量不超过 t 的掩码总数。 */
export function maskCountUpTo(n: number, t: number): number {
  let s = 0;
  for (let w = 0; w <= t; w++) s += binom(n, w);
  return s;
}

/** 位向量转二进制字符串（可指定长度，下标 0 在最左）。 */
export function toBits(v: number, len: number): string {
  let s = '';
  for (let j = 0; j < len; j++) s += bit(v, j);
  return s;
}

/** 二进制字符串转位向量（左起第 0 个字符对应下标 0）。 */
export function fromBits(s: string): number {
  let v = 0;
  for (let j = 0; j < s.length; j++) {
    if (s[j] === '1') v |= 1 << j;
  }
  return v >>> 0;
}
