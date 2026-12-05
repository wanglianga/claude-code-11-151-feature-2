import { weight, xor } from './gf2';
import { encode } from './code';
import { decode, SyndromeIndex } from './decode';
import { Rng } from './rng';
import type { BatchItemResult, BatchRun, CodeDef } from './types';

export interface BatchOptions {
  wordCount: number;
  t: number;
  engine: 'index' | 'enumerate';
  seed: number;
  /** 每个字的注入错误重量；'mixed' 表示在 0..t+1 间均匀取值（含超半径情形）。 */
  errorWeight: number | 'mixed';
  /** 索引引擎可传入已建索引（UI 复用发布期索引）；不传则在准备阶段自建。 */
  index?: SyndromeIndex;
  onProgress?: (done: number, total: number) => void;
}

export interface BatchOutcome {
  run: BatchRun;
  indexStats?: SyndromeIndex['stats'];
}

/**
 * 批量译码实验。
 * 真实消息与错误掩码只在本函数（信道侧）内生成并用于事后核对，
 * 译码器 decode() 的输入只有码定义、接收字 r、半径 t（与索引）。
 */
export function runBatch(code: CodeDef, opts: BatchOptions): BatchOutcome {
  const { wordCount, t, engine, seed } = opts;
  const startedAt = Date.now();
  const rng = new Rng(seed);

  let index: SyndromeIndex | undefined = opts.index;
  let prepareMs = 0;
  if (engine === 'index') {
    if (!index || !index.matches(code) || index.t < t) {
      const buildStart = performance.now();
      index = new SyndromeIndex(code, t);
      prepareMs = performance.now() - buildStart;
    } else {
      prepareMs = 0; // 复用发布期已完成的准备工作
    }
  }

  const items: BatchItemResult[] = [];
  const summary = {
    unique: 0,
    ambiguous: 0,
    notFound: 0,
    zeroSyndrome: 0,
    correctRecommendation: 0,
    wrongRecommendation: 0,
    totalSyndromeChecks: 0,
    totalMasksExamined: 0,
    totalTrueXors: 0
  };

  const decodeStart = performance.now();
  for (let i = 0; i < wordCount; i++) {
    const trueMessage = rng.message(code.k);
    const trueCodeword = encode(code, trueMessage);
    const w = opts.errorWeight === 'mixed' ? rng.int(t + 2) : opts.errorWeight;
    const mask = rng.errorMask(code.n, Math.min(w, code.n));
    const r = xor(trueCodeword, mask);

    const result = decode(code, r, t, engine, index);
    const trueWeight = weight(mask);
    // 真实异或：编码（消息重量-1 次行异或）+ 信道逐位翻转（每翻位 1 次）+ 每个候选的修正异或 r⊕e
    const encodeXors = Math.max(0, weight(trueMessage) - 1);
    summary.totalTrueXors += encodeXors + trueWeight + result.candidates.length;

    let recommendedEqualsTrue: boolean | null = null;
    if (result.verdict === 'unique' || result.verdict === 'zero-syndrome') {
      // 唯一候选才形成推荐；歧义/未找到不自动宣布消息
      const rec = result.candidates[0]?.message ?? null;
      recommendedEqualsTrue = rec === trueMessage;
      if (recommendedEqualsTrue) summary.correctRecommendation++;
      else summary.wrongRecommendation++;
    }

    switch (result.verdict) {
      case 'unique':
        summary.unique++;
        break;
      case 'ambiguous':
        summary.ambiguous++;
        break;
      case 'not-found':
        summary.notFound++;
        break;
      case 'zero-syndrome':
        summary.zeroSyndrome++;
        break;
    }
    summary.totalSyndromeChecks += result.counters.syndromeChecks;
    summary.totalMasksExamined += result.counters.masksExamined;

    items.push({
      index: i,
      verdict: result.verdict,
      trueWeight,
      candidateCount: result.candidates.length,
      recommendedEqualsTrue,
      syndromeChecks: result.counters.syndromeChecks,
      masksExamined: result.counters.masksExamined
    });
    if (opts.onProgress && (i + 1) % 500 === 0) opts.onProgress(i + 1, wordCount);
  }
  const decodeMs = performance.now() - decodeStart;

  const run: BatchRun = {
    id: `batch-${startedAt.toString(36)}-${wordCount}`,
    codeId: code.id,
    codeVersion: code.version,
    engine,
    t,
    wordCount,
    startedAt,
    finishedAt: Date.now(),
    prepareMs,
    decodeMs,
    items,
    summary
  };
  return { run, indexStats: index?.stats };
}
