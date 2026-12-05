/**
 * 可运行的批量实验入口：n=32, t=3（5489 个掩码）规模基准。
 * 运行：npm run bench
 *
 * 分两阶段复现题目场景：
 *  阶段一：教师改一个校验矩阵位 -> 旧综合表失效 -> 重建后只试一个字；
 *  阶段二：固定码定义，批量译 20000 个字。
 * 三类代价分别列出，不把准备工作摊进载入时间：
 *  - 真实异或：真实数据路径上的 GF(2) 异或次数（编码行异或 + 信道异或 + 修正异或）
 *  - 候选检查：实际执行的综合计算 H·(·)ᵀ 次数
 *  - 索引字节：紧凑序列化口径下综合索引占用的字节
 */
import { bit, maskCountUpTo, weight } from '../src/lib/gf2';
import { encode } from '../src/lib/code';
import { ghOrthogonal, makeCodeFromH, republishWithNewH } from '../src/lib/bench-helpers';
import { decodeByEnumeration, decodeByIndex, SyndromeIndex } from '../src/lib/decode';
import { Rng } from '../src/lib/rng';
import { runBatch } from '../src/lib/batch';
import type { CodeDef } from '../src/lib/types';

const N = 32;
const K = 16;
const T = 3;
const WORDS = 20000;
const SEED = 20261205;

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/** 确定性构造一个满秩 (n-k)×n 校验矩阵 H（循环带一个 1 的对角带）。 */
function buildH(n: number, rows: number): number[][] {
  const h: number[][] = Array.from({ length: rows }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < rows; i++) {
    h[i][i] = 1;
    h[i][(i + 1) % n] = 1;
    h[i][(i + 3) % n] = 1;
  }
  return h;
}

function main(): void {
  console.log('=== 二元线性码通信实验台：批量基准 ===');
  console.log(`参数 n=${N}, k=${K}, t=${T}，半径内掩码数理论值 C 累加 = ${fmt(maskCountUpTo(N, T))}`);

  // ---- 阶段 0：发布码定义并建索引（准备工作单独计时）----
  const h0 = buildH(N, N - K);
  let code: CodeDef = makeCodeFromH('bench-(32,16)', h0, N, K);
  console.log(`\n[发布] rank(G)=${K}, rank(H)=${N - K}, G·Hᵀ=0 校验：${ghOrthogonal(code) ? '通过' : '失败'}`);

  const t0 = performance.now();
  const index = new SyndromeIndex(code, T);
  const buildMs = performance.now() - t0;
  console.log('\n--- 预建综合索引（准备阶段，独立计时，不摊入逐字译码）---');
  console.log(`  掩码数            : ${fmt(index.stats.maskCount)}`);
  console.log(`  综合计算次数      : ${fmt(index.stats.syndromeChecks)}`);
  console.log(`  桶数              : ${fmt(index.stats.bucketCount)}`);
  console.log(`  索引字节(紧凑口径): ${fmt(index.stats.serializedBytes)} B`);
  console.log(`  建索引耗时        : ${buildMs.toFixed(2)} ms`);

  // ---- 阶段一：改一个校验式，试一个字 ----
  console.log('\n--- 阶段一：教师修改一个校验矩阵位，只试一个字 ---');
  const rng = new Rng(SEED);
  const m = rng.message(K);
  const c = encode(code, m);
  const flipPos = 4; // 翻第 5 号位（下标 4）
  const r1 = c ^ (1 << flipPos);
  const encodeXor = weight(m) > 0 ? weight(m) - 1 : 0;
  console.log(`  真实消息 m=${m}（译码器不可见），真实码字重量=${weight(c)}，信道翻位=${flipPos + 1} 号位`);
  console.log(`  真实异或：编码行异或 ${encodeXor} 次 + 信道翻转 1 次 = ${encodeXor + 1} 次`);

  // 改 H：翻转第一行的一个非主元 1 位（保持满秩），再由零空间重建 G 后重新发布。
  const hGrid: number[][] = code.hRows.map((row) => {
    const out: number[] = [];
    for (let j = 0; j < N; j++) out.push(bit(row, j));
    return out;
  });
  const candidates: Array<[number, number]> = [
    [0, 1],
    [0, 3],
    [1, 2],
    [2, 4]
  ];
  let editedAt: [number, number] | null = null;
  for (const [i, j] of candidates) {
    const trial = hGrid.map((r) => [...r]);
    trial[i][j] = trial[i][j] === 1 ? 0 : 1;
    try {
      code = republishWithNewH(code, trial);
      editedAt = [i, j];
      break;
    } catch {
      // 降秩/失配则尝试下一个位置
    }
  }
  if (!editedAt) throw new Error('未能找到保持满秩的单比特修改位置');
  console.log(`  修改 H[${editedAt[0] + 1}][${editedAt[1] + 1}] 并重建 G 后重新发布，版本号 -> v${code.version}`);

  // 旧索引必须失效：直接用会抛错，而不是静默查出错误综合
  let staleCaught = false;
  try {
    decodeByIndex(index, code, r1, T);
  } catch (e) {
    staleCaught = true;
    console.log(`  沿用旧综合表被拒绝：${(e as Error).message}`);
  }
  if (!staleCaught) throw new Error('旧索引未按预期失效');

  const t1 = performance.now();
  const rebuilt = new SyndromeIndex(code, T);
  console.log(`  重建索引：${fmt(rebuilt.stats.maskCount)} 掩码 / ${fmt(rebuilt.stats.syndromeChecks)} 综合 / ${fmt(rebuilt.stats.serializedBytes)} B / ${(performance.now() - t1).toFixed(2)} ms`);

  const resIdx = decodeByIndex(rebuilt, code, r1, T);
  const resEnum = decodeByEnumeration(code, r1, T);
  const corrected = resIdx.candidates[0]?.corrected ?? 0;
  console.log(`  单字译码（索引引擎）：综合=${resIdx.syndrome}，判定=${resIdx.verdict}，候选检查=${resIdx.counters.syndromeChecks} 次，桶内掩码=${resIdx.bucketSize}`);
  console.log(`  单字译码（枚举引擎）：判定=${resEnum.verdict}，候选检查=${resEnum.counters.syndromeChecks} 次，考察掩码=${resEnum.counters.masksExamined}`);
  console.log(`  真实异或合计：编码 ${encodeXor} + 信道 1 + 修正 1 = ${encodeXor + 2} 次；修正字与真实码字${corrected === c ? '一致' : '不一致'}`);

  // ---- 阶段二：固定定义，批量 20000 字 ----
  console.log(`\n--- 阶段二：固定码定义 v${code.version}，批量译 ${fmt(WORDS)} 字（错误重量 0..${T + 1} 混合，含超半径）---`);
  for (const engine of ['index', 'enumerate'] as const) {
    const { run, indexStats } = runBatch(code, {
      wordCount: WORDS,
      t: T,
      engine,
      seed: SEED,
      errorWeight: 'mixed',
      index: engine === 'index' ? rebuilt : undefined
    });
    console.log(`\n  [${engine === 'index' ? '预建索引引擎' : '逐字枚举引擎'}]`);
    console.log(`    准备耗时(建索引) : ${run.prepareMs.toFixed(2)} ms${engine === 'index' && indexStats ? `（${fmt(indexStats.maskCount)} 掩码）` : ''}`);
    console.log(`    译码总耗时       : ${run.decodeMs.toFixed(2)} ms（${(run.decodeMs / WORDS).toFixed(4)} ms/字）`);
    console.log(`    候选检查总数     : ${fmt(run.summary.totalSyndromeChecks)}（平均 ${(run.summary.totalSyndromeChecks / WORDS).toFixed(2)} 次/字）`);
    console.log(`    考察掩码总数     : ${fmt(run.summary.totalMasksExamined)}`);
    console.log(`    真实异或总数     : ${fmt(run.summary.totalTrueXors)}（编码行异或 + 信道翻转 + 候选修正，平均 ${(run.summary.totalTrueXors / WORDS).toFixed(2)} 次/字）`);
    console.log(`    索引字节         : ${engine === 'index' && indexStats ? `${fmt(indexStats.serializedBytes)} B` : '0（无索引）'}`);
    console.log(
      `    判定分布         : 零综合 ${run.summary.zeroSyndrome} / 唯一 ${run.summary.unique} / 歧义 ${run.summary.ambiguous} / 未找到 ${run.summary.notFound}`
    );
    console.log(
      `    推荐核对(信道侧) : 正确 ${run.summary.correctRecommendation}，误纠正 ${run.summary.wrongRecommendation}（译码器本身不接触真值，误纠正仅由信道侧事后比对发现）`
    );
  }
  console.log('\n=== 基准结束 ===');
}

main();
