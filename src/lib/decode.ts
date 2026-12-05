import { enumerateMasksOfWeight, matVec, weight, xor } from './gf2';
import { recoverMessage, syndrome } from './code';
import type { CodeDef, DecodeResult, ErrorCandidate } from './types';

export interface IndexStats {
  /** 参与建索引的掩码总数。 */
  maskCount: number;
  /** 建索引时实际做过的综合计算次数。 */
  syndromeChecks: number;
  buildMs: number;
  /** 不同综合值（桶）的数量。 */
  bucketCount: number;
  /**
   * 紧凑序列化口径的索引字节：
   * 每桶 4B 综合值 + 4B 桶长 + 4B×掩码数；另有 8B 头（n、t）。
   */
  serializedBytes: number;
}

/**
 * 预建错误综合索引：把重量 0..t 的全部掩码 e 的综合 H·eᵀ 预先算好分桶。
 * 组合工作发生在码发布时；同一码表接收成千上万字时直接按综合查表。
 * 码重新发布（version 变化）后必须重建，不能沿用旧表。
 */
export class SyndromeIndex {
  readonly codeId: string;
  readonly codeVersion: number;
  readonly t: number;
  readonly buckets = new Map<number, number[]>();
  readonly stats: IndexStats;

  constructor(code: CodeDef, t: number) {
    this.codeId = code.id;
    this.codeVersion = code.version;
    this.t = t;
    const start = performance.now();
    let syndromeChecks = 0;
    let maskCount = 0;
    for (let w = 0; w <= t; w++) {
      enumerateMasksOfWeight(code.n, w, (mask) => {
        const s = matVec(code.hRows, mask, code.n);
        syndromeChecks++;
        maskCount++;
        const bucket = this.buckets.get(s);
        if (bucket) bucket.push(mask);
        else this.buckets.set(s, [mask]);
      });
    }
    let serializedBytes = 8;
    for (const [, bucket] of this.buckets) {
      serializedBytes += 4 + 4 + bucket.length * 4;
    }
    this.stats = {
      maskCount,
      syndromeChecks,
      buildMs: performance.now() - start,
      bucketCount: this.buckets.size,
      serializedBytes
    };
  }

  /** 索引是否仍匹配给定码定义（重新发布后失效）。 */
  matches(code: CodeDef): boolean {
    return this.codeId === code.id && this.codeVersion === code.version;
  }
}

function toCandidate(code: CodeDef, r: number, mask: number): ErrorCandidate {
  const corrected = xor(r, mask);
  return {
    mask,
    weight: weight(mask),
    corrected,
    message: recoverMessage(code, corrected)
  };
}

/**
 * 逐字按重量枚举引擎：立即开始试字，不做任何预建。
 * 从重量 0 起逐层枚举 C(n,w) 个掩码，逐个计算 H·eᵀ 与接收字综合比较；
 * 第一个出现命中的重量层枚举完整后即停止，只保留该最小重量层的候选。
 */
export function decodeByEnumeration(code: CodeDef, r: number, t: number): DecodeResult {
  const s = syndrome(code, r);
  let syndromeChecks = 1; // 接收字本身的综合
  let masksExamined = 0;
  let hits: number[] = [];
  let reached = 0;

  for (let w = 0; w <= t; w++) {
    reached = w;
    const layerHits: number[] = [];
    enumerateMasksOfWeight(code.n, w, (mask) => {
      masksExamined++;
      const es = matVec(code.hRows, mask, code.n);
      syndromeChecks++;
      if (es === s) layerHits.push(mask);
    });
    if (layerHits.length > 0) {
      hits = layerHits;
      break;
    }
  }

  const candidates = hits.map((m) => toCandidate(code, r, m));
  return {
    syndrome: s,
    verdict: verdictOf(s, candidates),
    candidates,
    searchedUpToWeight: reached,
    counters: { syndromeChecks, masksExamined },
    engine: 'enumerate'
  };
}

/**
 * 预建索引引擎：接收字只算一次综合，直接查同综合桶，
 * 在桶内按重量取最小层（索引天然覆盖 0..t，桶中可能含多个重量层）。
 */
export function decodeByIndex(index: SyndromeIndex, code: CodeDef, r: number, t: number): DecodeResult {
  if (!index.matches(code)) {
    throw new Error('综合索引属于已失效的旧发布版本，请用当前码定义重建索引');
  }
  if (t > index.t) {
    throw new Error(`索引只建到半径 ${index.t}，无法支持 t=${t}`);
  }
  const s = syndrome(code, r);
  const bucket = index.buckets.get(s) ?? [];
  const inRadius = bucket.filter((m) => weight(m) <= t);
  let minWeight = Infinity;
  for (const m of inRadius) minWeight = Math.min(minWeight, weight(m));
  const hits = inRadius.filter((m) => weight(m) === minWeight);
  const candidates = hits.map((m) => toCandidate(code, r, m));
  return {
    syndrome: s,
    verdict: verdictOf(s, candidates),
    candidates,
    searchedUpToWeight: Number.isFinite(minWeight) ? minWeight : t,
    counters: { syndromeChecks: 1, masksExamined: inRadius.length },
    engine: 'index',
    bucketSize: bucket.length
  };
}

function verdictOf(s: number, candidates: ErrorCandidate[]): DecodeResult['verdict'] {
  if (candidates.length === 0) return 'not-found';
  if (s === 0) return 'zero-syndrome';
  if (candidates.length === 1) return 'unique';
  return 'ambiguous';
}

/** 统一入口。 */
export function decode(
  code: CodeDef,
  r: number,
  t: number,
  engine: 'index' | 'enumerate',
  index?: SyndromeIndex
): DecodeResult {
  if (engine === 'index') {
    if (!index) throw new Error('索引引擎需要 SyndromeIndex');
    return decodeByIndex(index, code, r, t);
  }
  return decodeByEnumeration(code, r, t);
}
