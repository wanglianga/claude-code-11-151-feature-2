/** 共享类型定义。 */

/** 码定义：G 为 k×n，H 为 (n-k)×n，均以行位掩码数组存储。 */
export interface CodeDef {
  id: string;
  name: string;
  n: number;
  k: number;
  /** 生成矩阵的行（每行 n 位掩码）。 */
  gRows: number[];
  /** 校验矩阵的行（每行 n 位掩码）。 */
  hRows: number[];
  createdAt: number;
  /** 发布版本号；矩阵每次重新发布 +1，旧综合索引随之失效。 */
  version: number;
  note?: string;
}

/** 矩阵草稿（尚未发布），用 0/1 二维数组便于编辑器直接操作。 */
export interface MatrixDraft {
  n: number;
  k: number;
  g: number[][];
  h: number[][];
}

export interface PublishIssue {
  level: 'error' | 'warning';
  message: string;
}

/** 信道侧一次实验的完整记录（真实原字与翻位只留在信道侧）。 */
export interface ChannelRecord {
  id: string;
  codeId: string;
  /** 发布版本，解码时核对是否仍与当前码定义一致。 */
  codeVersion: number;
  /** 发送时刻的码定义快照；重新发布后旧记录仍可用该快照独立复现。 */
  snapshot: {
    n: number;
    k: number;
    gRows: number[];
    hRows: number[];
    version: number;
  };
  /** 真实消息 m（仅信道侧可见，译码器拿不到）。 */
  trueMessage: number;
  /** 真实码字 c = mG（仅信道侧）。 */
  trueCodeword: number;
  /** 逐位翻转的位置序列（下标从 0 开始，仅信道侧）。 */
  flips: number[];
  /** 发出的接收字 r = c XOR e（交给译码器的全部输入之一）。 */
  received: number;
  createdAt: number;
  label?: string;
}

/** 译码结果的判别类别。 */
export type DecodeVerdict =
  | 'zero-syndrome' // 综合为零：r 本身即码字
  | 'unique' // 半径内唯一最小重量候选
  | 'ambiguous' // 同层多个候选，歧义
  | 'not-found'; // 半径内未找到

export interface ErrorCandidate {
  /** 错误掩码 e。 */
  mask: number;
  weight: number;
  /** 修正字 c' = r XOR e。 */
  corrected: number;
  /** 由 G 反求出的消息；若反解失败为 null（理论上不会，防御性处理）。 */
  message: number | null;
}

export interface DecodeCounters {
  /** 实际做过的综合计算（H·e^T）次数。 */
  syndromeChecks: number;
  /** 枚举/考察过的掩码数。 */
  masksExamined: number;
}

export interface DecodeResult {
  syndrome: number;
  verdict: DecodeVerdict;
  /** 最小重量层的全部候选（not-found 时为空）。 */
  candidates: ErrorCandidate[];
  /** 搜索到达的重量层。 */
  searchedUpToWeight: number;
  counters: DecodeCounters;
  engine: 'index' | 'enumerate';
  /** 索引引擎命中时，该综合桶内的掩码数（枚举引擎为 undefined）。 */
  bucketSize?: number;
}

/** 批量实验的逐字结果（精简存储）。 */
export interface BatchItemResult {
  index: number;
  verdict: DecodeVerdict;
  trueWeight: number;
  candidateCount: number;
  /** 推荐消息是否恰好等于真实消息（仅信道侧批量分析可见，译码过程本身不使用）。 */
  recommendedEqualsTrue: boolean | null;
  syndromeChecks: number;
  masksExamined: number;
}

export interface BatchRun {
  id: string;
  codeId: string;
  codeVersion: number;
  engine: 'index' | 'enumerate';
  t: number;
  wordCount: number;
  startedAt: number;
  finishedAt: number;
  /** 准备阶段耗时（建索引），毫秒；枚举引擎为 0。 */
  prepareMs: number;
  /** 逐字译码总耗时，毫秒。 */
  decodeMs: number;
  items: BatchItemResult[];
  /** 汇总计数。 */
  summary: {
    unique: number;
    ambiguous: number;
    notFound: number;
    zeroSyndrome: number;
    correctRecommendation: number;
    wrongRecommendation: number;
    totalSyndromeChecks: number;
    totalMasksExamined: number;
    /** 真实数据路径上的 GF(2) 异或总数（编码行异或 + 信道翻转 + 候选修正异或）。 */
    totalTrueXors: number;
  };
}
