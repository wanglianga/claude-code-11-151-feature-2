/**
 * 突发信道台：交织帧协议 + 整数虚拟 tick 调度引擎（与 UI 解耦，可独立测试/跑参考）。
 *
 * 协议要点（与题面参考数值逐条对齐）：
 * - 码为随页提供的扩展 (8,4) 码：前 7 位是基础汉明例，末位是前 7 位异或；
 *   沿用 src/lib/decode.ts 的半径 1 综合译码。
 * - D ∈ {2,4}：D 个 8 位码字按行收齐（行序=码字序，每字 8 位连续），
 *   再按列逐行发出：线位 q（0-based）→ 列 c = floor(q/D)、行 r = q mod D，
 *   即线位 1..8D 上依次是 (c=0,r=0..D-1)、(c=1,r=0..D-1) …。
 *   任意连续 ≤2 个线位翻转落在不同码字（含跨帧边界），故每真实码字至多 1 错，t=1 可恢复。
 * - 帧头（帧号、锁定 D、真实码字数量、全流原消息位数）可靠、不占虚拟 tick、不计翻位。
 * - 末帧不足 D 个真实码字时，以合法零码字（全 0 本身是码字）补齐；填充行不计消息。
 * - tick 语义：命令在 tick 开头处理；每 tick 源最多交 1 个编码位、线端最多发 1 个载荷位，
 *   两阶段可同 tick 并行；刚收满的帧下一 tick 才可发；刚发完的缓冲下一 tick 才可复用；
 *   头与矩阵计算不占时钟。源被背压时未接受位保持待交，源游标不提前走。
 * - 每个新帧在开始收集首位时锁定 D；换 D 命令只影响“尚未开始收集的首个新帧”及其后帧，
 *   已收集/在发帧绝不重排。
 * - 内部交接支持两种整帧缓冲组织（实现可任选其一；UI 默认双缓冲轮换，测试同时核对两组参考）：
 *   single：1 个整帧缓冲，收完发完再复用 → 400 码字 D4 共 6400 tick、容量 32 位；
 *   double：2 个整帧缓冲轮换，发当前帧时收下一帧 → 同场景 3232 tick、容量 64 位。
 *
 * 译码纪律：本文件只把“逆置换后的接收字 r”传给纯函数 decodeByEnumeration(code, r, 1)；
 * 真实码字与翻位标签仅留在信道侧用于映射展示与事后核对，译码器读不到。
 */
import { bit } from './gf2';
import { encode, publishDraft } from './code';
import { decodeByEnumeration } from './decode';
import { extendedHamming84Draft } from './presets';
import type { CodeDef, DecodeResult } from './types';

export const BURST_N = 8;
export const MAX_DEPTH: Depth = 4;
/** 单帧收集容量上限：D 最大 4 × 每字 8 位 = 32 编码位。 */
export const MAX_FRAME_PAYLOAD_BITS = 8 * MAX_DEPTH;

export type Depth = 2 | 4;
export type HandoffKind = 'single' | 'double';
export type FrameStatus = 'collecting' | 'ready' | 'sending' | 'sent';

/** 可靠帧头：字段全部为协议控制信息，不走坏位带。 */
export interface FrameHeader {
  frameNo: number;
  /** 该帧开始收集首位时锁定的交织深度。 */
  depth: Depth;
  /** 本帧真实码字数量（0..depth；末帧可能不足，空消息流帧为 0）。 */
  realCount: number;
  /** 全流原消息总位数 = 消息条数 × k（k=4）。 */
  msgBits: number;
  /** 全流真实码字（原消息）总数。 */
  totalMessages: number;
  /** 协议魔数，仅用于界面展示帧头结构。 */
  magic: number;
}

/** 帧内坏位带（按该帧线位序列的 0-based q 寻址）。 */
export interface BurstBandSpec {
  /** 带所在帧号（0-based）。 */
  frameNo: number;
  /** 普通带：起始线位 q；跨帧带忽略 start 的区间含义，仅用 frameNo 定位边界。 */
  start: number;
  /** 连续翻转线位数（题面保证 ≤2；更大值用于教学对照）。 */
  length: number;
  /** 跨列跨帧两位突发：覆盖 frameNo 末线位与 frameNo+1 首线位（length=2）。 */
  crossFrame?: boolean;
}

export interface BurstConfig {
  /** 码定义；默认使用随页扩展 (8,4) 码。 */
  code?: CodeDef;
  /** 源消息序列（每条为 k 位消息值），按序编码为 8 位码字。 */
  messages: number[];
  initialDepth: Depth;
  handoff: HandoffKind;
  /** 定时命令：在第 atTick 个 tick 开头（tick 从 1 计）切换 D。 */
  depthCommands?: ReadonlyArray<{ atTick: number; depth: Depth }>;
  /** 全局载荷位序号翻转集合（跨所有帧按发送顺序拼接，0-based）。 */
  flips?: ReadonlyArray<number> | ReadonlySet<number>;
  /** 帧内坏位带（引擎运行中可经 setBand 移动，仅影响尚未发送的线位）。 */
  band?: BurstBandSpec | null;
  /** 线端初始是否暂停（UI 可单独停线端观察背压）。 */
  linePaused?: boolean;
  /** 空消息流时是否仍发一个 realCount=0 的全填充帧（默认 true）。 */
  emitEmptyFrame?: boolean;
  /** 译码半径，默认 1。 */
  t?: number;
}

export interface WordDecodeView {
  /** 帧内行号 r（= 交织行 = 码字序号）。 */
  row: number;
  isPadding: boolean;
  /** 逆置换后交给译码器的接收字（译码器唯一输入）。 */
  receivedWord: number;
  decode: DecodeResult;
  /** 译码器推荐消息（仅 unique/zero-syndrome 时有）。 */
  recoveredMessage: number | null;
  /** 信道侧事后比对：真实消息值（填充行为 null）。 */
  trueMessage: number | null;
  /** 推荐是否等于真实消息；填充行与无推荐为 null。 */
  correct: boolean | null;
}

export interface FrameState {
  frameNo: number;
  depth: Depth;
  header: FrameHeader;
  /** 本帧载荷在全局线位序列中的起始序号（0-based）。 */
  globalStart: number;
  /** 载荷线位数 = 8×depth。 */
  payloadBits: number;
  /** 按行存放的 8 位码字掩码（长度 depth）；前 realCount 为真实编码，其余为零填充。 */
  codewords: number[];
  /** 每行是否为填充零码字。 */
  padding: boolean[];
  /** 该帧第一个真实码字在源消息序列中的下标（0-based）。 */
  messageStart: number;
  /** 建帧时按源余量估算的真实码字数（锁定 D 后收集目标）。 */
  plannedRealCount: number;
  /** 收集阶段已接受的真实编码位（行序，每码字 8 位连续）。 */
  collectedBits: number[];
  status: FrameStatus;
  /** 开始收集首位的 tick（锁 D 时刻）。 */
  lockTick: number;
  collectCompleteTick: number | null;
  firstLineTick: number | null;
  lastLineTick: number | null;
  /** 已发送线位数 q（0..payloadBits）。 */
  sendPos: number;
  /** 按线序 q 记录的发送位（未翻转）。 */
  sentLineBits: Array<0 | 1>;
  /** 按线序 q 记录的接收位（已过坏位带）。 */
  recvLine: Array<0 | 1 | null>;
  /** 本帧实际被翻转的本地 q。 */
  flippedQ: number[];
  /** 整帧收齐后的逐字译码视图（矩阵计算不占 tick）。 */
  decodeViews: WordDecodeView[] | null;
}

export interface DepthSwitchEvent {
  commandTick: number;
  requestedDepth: Depth;
  /** 命令实际生效的新帧帧号（0-based）。 */
  effectFrameNo: number;
  /** 生效帧开始收集首位的 tick。 */
  effectLockTick: number;
  /** 生效帧第一条真实码字的 1-based 全局码字序号（“从第几条原消息/码字开始”）。 */
  firstCw1Based: number;
  /** 生效帧首载荷位上线的 tick（帧发首线位时刻），未发送时为 null。 */
  firstLineTick: number | null;
}

export interface BufferSlotState {
  id: number;
  capacityBits: number;
  frameNo: number | null;
  status: FrameStatus | 'free';
  depth: Depth | null;
  sendPos: number;
  payloadBits: number;
}

export interface BurstVerification {
  ok: boolean;
  expectedCount: number;
  recoveredCount: number;
  recovered: number[];
  expected: number[];
  mismatches: Array<{ frameNo: number; row: number; expected: number; recovered: number | null }>;
}

export interface TickLine {
  tick: number;
  text: string;
  kind: 'source' | 'line' | 'idle' | 'backpressure' | 'command' | 'done';
}

let codeSingleton: CodeDef | null = null;
/** 随页扩展 (8,4) 码（模块内单例，矩阵经发布检查）。 */
export function getBurstCode(): CodeDef {
  if (!codeSingleton) codeSingleton = publishDraft(extendedHamming84Draft(), '扩展汉明 (8,4) 突发交织码');
  return codeSingleton;
}

/** 确定性消息序列（同参数可复现）：0..15 周期取值，含 m=0 的真实零码字。 */
export function deterministicMessages(n: number): number[] {
  return Array.from({ length: n }, (_, i) => (i * 7 + 3) % 16);
}

/** 线位 q（0-based）→ 交织坐标：列 c（码字内位下标）与行 r（码字序号）。 */
export function lineToRowCol(depth: Depth, q: number): { col: number; row: number } {
  return { col: Math.floor(q / depth), row: q % depth };
}

/** 交织坐标 → 线位 q（发送列序）。 */
export function rowColToQ(depth: Depth, col: number, row: number): number {
  return col * depth + row;
}

/** D 深度下，第 0 个码字（首行）的末位（第 8 列）齐备时的 1-based 线位 = 7D+1（D2→15，D4→29）。 */
export function firstWordCompleteLinePos(depth: Depth): number {
  return 7 * depth + 1;
}

/** 判断某个帧的某个本地线位 q 是否命中坏位带。 */
export function bandHitsFrame(
  band: BurstBandSpec | null | undefined,
  frameNo: number,
  depth: Depth,
  q: number
): boolean {
  if (!band) return false;
  const payload = BURST_N * depth;
  if (band.crossFrame) {
    // 跨边界两位：band.frameNo 的末线位 + band.frameNo+1 的首线位。
    if (band.length >= 2 && frameNo === band.frameNo && q === payload - 1) return true;
    if (band.length >= 2 && frameNo === band.frameNo + 1 && q === 0) return true;
    // 更长的跨带：向边界两侧按长度展开（教学用）。
    if (band.length > 2) {
      const half = Math.floor(band.length / 2);
      if (frameNo === band.frameNo && q >= payload - half) return true;
      if (frameNo === band.frameNo + 1 && q < band.length - half) return true;
    }
    return false;
  }
  if (frameNo !== band.frameNo) return false;
  const start = Math.max(0, Math.min(band.start, payload - 1));
  const end = Math.min(payload, start + Math.max(1, band.length));
  return q >= start && q < end;
}

interface InternalCommand {
  atTick: number | null; // null = UI 运行中排队，下一 tick 开头处理
  depth: Depth;
  done: boolean;
  fireTick: number | null;
}

interface Slot {
  id: number;
  capacityBits: number;
  frame: FrameState | null;
}

/**
 * 突发信道 tick 引擎。可变状态机：UI 用定时器驱动 step()，测试用 runToEnd()。
 * 所有时序结论都由这里的整数 tick 推进产生，不依赖真实时间。
 */
export class BurstEngine {
  readonly config: BurstConfig;
  readonly code: CodeDef;
  readonly t: number;
  readonly handoff: HandoffKind;
  readonly slotCount: number;
  readonly bufferCapacityBits: number;

  tick = 0;
  frames: FrameState[] = [];
  slots: Slot[];
  /** 源已交付编码位总数（= 源游标；只有被缓冲接受才前进）。 */
  srcBitPos = 0;
  readonly sourceCodewords: number[];
  readonly sourceBitsTotal: number;

  requestedDepth: Depth;
  linePaused: boolean;
  band: BurstBandSpec | null;
  flipGlobal: Set<number>;

  emptyLineTicks = 0;
  lineActiveTicks = 0;
  linePausedTicks = 0;
  backpressureTicks = 0;
  firstBackpressureTick: number | null = null;
  peakResidentBits = 0;
  finished = false;

  switchEvents: DepthSwitchEvent[] = [];
  log: TickLine[] = [];

  private commands: InternalCommand[];
  private lastLockedDepth: Depth | null = null;
  private lastCommand: { tick: number; depth: Depth } | null = null;
  private globalPayloadCursor = 0;
  private logCap = 120;

  constructor(config: BurstConfig) {
    this.config = config;
    this.code = config.code ?? getBurstCode();
    this.t = config.t ?? 1;
    this.handoff = config.handoff;
    this.slotCount = config.handoff === 'single' ? 1 : 2;
    // 每个整帧缓冲按最大 D=4 的 32 载荷位配置；D=2 帧实际占 16。
    this.bufferCapacityBits = this.slotCount * MAX_FRAME_PAYLOAD_BITS;
    this.slots = Array.from({ length: this.slotCount }, (_, i) => ({
      id: i,
      capacityBits: MAX_FRAME_PAYLOAD_BITS,
      frame: null
    }));
    this.requestedDepth = config.initialDepth;
    this.linePaused = config.linePaused ?? false;
    this.band = config.band ? { ...config.band } : null;
    this.flipGlobal = new Set<number>(
      config.flips instanceof Set ? [...config.flips] : config.flips ?? []
    );
    this.sourceCodewords = config.messages.map((m) => {
      const masked = m & ((1 << this.code.k) - 1);
      return encode(this.code, masked);
    });
    this.sourceBitsTotal = this.sourceCodewords.length * BURST_N;
    this.commands = (config.depthCommands ?? []).map((c) => ({
      atTick: c.atTick,
      depth: c.depth,
      done: false,
      fireTick: null
    }));
    this.pushLog(0, `引擎就绪：${config.messages.length} 条消息 / ${this.sourceBitsTotal} 编码位，` +
      `初始 D=${config.initialDepth}，${this.handoff === 'single' ? '单整帧缓冲(32位)' : '双整帧缓冲轮换(64位)'}`, 'command');
  }

  /** UI 运行中移动坏位带（只影响之后发送的线位；已发送历史保持记录）。 */
  setBand(band: BurstBandSpec | null): void {
    this.band = band ? { ...band } : null;
  }

  /** UI 单独停/开线端；源收集阶段不受影响，可观察背压。 */
  setLinePaused(paused: boolean): void {
    this.linePaused = paused;
  }

  /** 排队一次换 D：在下一个 step 的 tick 开头处理。 */
  requestDepth(depth: Depth): void {
    this.commands.push({ atTick: null, depth, done: false, fireTick: null });
    this.pushLog(this.tick, `收到换 D 请求 D=${depth}：将在下一 tick 开头处理，只影响尚未开始收集的新帧`, 'command');
  }

  /**
   * 预览若此刻下达 targetDepth，将从哪个帧号、第几条码字生效（UI 立即标明用）。
   * 已创建（含收集中/在发）帧全部计入已承诺码字，不重排。
   */
  previewSwitch(targetDepth: Depth): { frameNo: number; firstCw1Based: number; messageIndex0: number; targetDepth: Depth } {
    const frameNo = this.frames.length;
    const committed = this.frames.reduce((acc, f) => acc + f.plannedRealCount, 0);
    return { frameNo, firstCw1Based: committed + 1, messageIndex0: committed, targetDepth };
  }

  /** 推进一个整数 tick。 */
  step(): void {
    if (this.finished) return;
    this.tick += 1;
    const t = this.tick;

    // —— 阶段 0：命令在 tick 开头处理 ——
    this.processCommands(t);

    // —— 阶段 1：源收集（每 tick 至多交 1 编码位；与线端阶段可同 tick） ——
    this.sourcePhase(t);

    // —— 阶段 2：线端发送（每 tick 至多发 1 载荷位） ——
    this.linePhase(t);

    // 缓冲驻留峰值（按槽中帧的实际载荷容量计；发完待复用的帧仍占槽到下一 tick 初）
    const resident = this.slots.reduce((acc, s) => acc + (s.frame ? s.frame.payloadBits : 0), 0);
    if (resident > this.peakResidentBits) this.peakResidentBits = resident;

    if (this.sourceBitsTotal === 0) {
      // 空消息流：唯一的 realCount=0 帧发完即结束
      if (this.frames.length === 1 && this.frames[0].status === 'sent') this.finished = true;
    } else if (this.srcBitPos >= this.sourceBitsTotal && this.frames.every((f) => f.status === 'sent')) {
      this.finished = true;
    }
  }

  /** 同步跑到结束（测试/参考核对用），带步数保护。 */
  runToEnd(maxTicks = 200_000): this {
    let guard = 0;
    while (!this.finished && guard < maxTicks) {
      this.step();
      guard += 1;
    }
    if (!this.finished) throw new Error(`BurstEngine 超过 ${maxTicks} tick 未结束（状态异常）`);
    return this;
  }

  get currentTick(): number {
    return this.tick;
  }

  /** 命令处理记录（测试/UI 调试用）：atTick=null 表示运行中排队、在下一 tick 开头处理。 */
  get commandRecords(): ReadonlyArray<{ atTick: number | null; depth: Depth; done: boolean; fireTick: number | null }> {
    return this.commands;
  }

  get slotStates(): BufferSlotState[] {
    return this.slots.map((s) => ({
      id: s.id,
      capacityBits: s.capacityBits,
      frameNo: s.frame ? s.frame.frameNo : null,
      status: s.frame ? s.frame.status : 'free',
      depth: s.frame ? s.frame.depth : null,
      sendPos: s.frame ? s.frame.sendPos : 0,
      payloadBits: s.frame ? s.frame.payloadBits : 0
    }));
  }

  /**
   * 首字等待：首帧第 0 个码字（行 0）的末位（第 8 列）上线的 tick。
   * 该位在线位序列中的 q = rowColToQ(D, 7, 0) = 7D（1-based 线位 7D+1：D2→15、D4→29），
   * 上线 tick = 首帧首线位 tick + q（帧发送窗内每 tick 一位、无插入等待）。
   */
  get firstWordCompleteTick(): number | null {
    const f = this.frames[0];
    if (!f || f.firstLineTick === null) return null;
    return f.firstLineTick + 7 * f.depth;
  }

  /** 首条真实消息可被接收侧恢复的 tick（首帧整帧发完、逆置换译码在同一时刻完成，计算不占时钟）。 */
  get firstMessageRecoveredTick(): number | null {
    return this.frames[0]?.lastLineTick ?? null;
  }

  /** 信道侧事后核对：按帧号/行序拼回全部真实消息，与源序列逐位比较（查丢重）。 */
  verify(): BurstVerification {
    const recovered: number[] = [];
    const mismatches: BurstVerification['mismatches'] = [];
    for (const f of this.frames) {
      const views = f.decodeViews ?? [];
      for (const v of views) {
        if (v.isPadding) continue;
        recovered.push(v.recoveredMessage ?? -1);
        const expected = this.config.messages[f.messageStart + v.row] ?? null;
        if (v.recoveredMessage !== expected) {
          mismatches.push({ frameNo: f.frameNo, row: v.row, expected: expected ?? -1, recovered: v.recoveredMessage });
        }
      }
    }
    const expected = [...this.config.messages];
    const ok =
      mismatches.length === 0 &&
      recovered.length === expected.length &&
      recovered.every((m, i) => m === expected[i]);
    return { ok, expectedCount: expected.length, recoveredCount: recovered.length, recovered, expected, mismatches };
  }

  // ================= 内部阶段 =================

  private processCommands(t: number): void {
    for (const cmd of this.commands) {
      if (cmd.done) continue;
      if (cmd.atTick === t || cmd.atTick === null) {
        cmd.done = true;
        cmd.fireTick = t;
        this.requestedDepth = cmd.depth;
        this.lastCommand = { tick: t, depth: cmd.depth };
        this.pushLog(t, `tick 开头处理换 D 命令 → D=${cmd.depth}（已收集/在发帧保持原 D，新帧从首位锁定）`, 'command');
      }
    }
  }

  private sourcePhase(t: number): void {
    // 刚发完的缓冲下一 tick 才可复用：发完发生在过去 tick，且当前 t >= lastLineTick+1。
    for (const slot of this.slots) {
      const f = slot.frame;
      if (f && f.status === 'sent' && f.lastLineTick !== null && t >= f.lastLineTick + 1) {
        slot.frame = null;
      }
    }

    const hasSource = this.srcBitPos < this.sourceBitsTotal;
    const collecting = this.frames.find((f) => f.status === 'collecting') ?? null;

    if (collecting) {
      // 续收当前帧：每 tick 最多接受 1 位。
      this.acceptSourceBit(collecting, t);
      return;
    }

    const freeSlot = this.slots.find((s) => s.frame === null) ?? null;
    const canStartEmptyFrame =
      this.frames.length === 0 && this.config.emitEmptyFrame !== false && this.sourceBitsTotal === 0;

    if (freeSlot && (hasSource || canStartEmptyFrame)) {
      const depth = this.requestedDepth; // 新帧在开始收集首位时锁定 D
      const messageStart = Math.floor(this.srcBitPos / BURST_N);
      const remainingCw = this.sourceCodewords.length - messageStart;
      const plannedReal = hasSource ? Math.min(depth, Math.max(0, remainingCw)) : 0;
      const frame = this.createFrame(this.frames.length, depth, messageStart, plannedReal, t);
      this.frames.push(frame);
      freeSlot.frame = frame;
      if (plannedReal > 0) {
        this.acceptSourceBit(frame, t); // 同一 tick 交出首位并锁定
      } else {
        this.finalizeFrame(frame, t); // 空消息流帧：0 个真实位，当场补齐
      }
      this.recordSwitchIfNeeded(frame, t);
      return;
    }

    // 有源位待交但没有可收集的帧/缓冲 → 背压：位保持待交，游标不动。
    if (hasSource) {
      this.backpressureTicks += 1;
      if (this.firstBackpressureTick === null) this.firstBackpressureTick = t;
      this.pushLog(t, `源有编码位待交但无空闲收集缓冲 → 背压（累计 ${this.backpressureTicks} tick），源游标停在第 ${this.srcBitPos + 1} 位`, 'backpressure');
    }
  }

  private acceptSourceBit(f: FrameState, t: number): void {
    if (this.srcBitPos >= this.sourceBitsTotal) return;
    const cwIndex = Math.floor(this.srcBitPos / BURST_N);
    const bitIndex = this.srcBitPos % BURST_N;
    const v = bit(this.sourceCodewords[cwIndex], bitIndex);
    f.collectedBits.push(v);
    this.srcBitPos += 1; // 仅在被缓冲接受后前进
    if (f.collectedBits.length >= f.plannedRealCount * BURST_N) {
      this.finalizeFrame(f, t);
      this.pushLog(t, `帧 #${f.frameNo}（D=${f.depth}）收齐 ${f.plannedRealCount} 个真实码字 / ${f.payloadBits} 线位容量，下一 tick 起可发`, 'source');
    }
  }

  private createFrame(
    frameNo: number,
    depth: Depth,
    messageStart: number,
    plannedRealCount: number,
    lockTick: number
  ): FrameState {
    const payloadBits = BURST_N * depth;
    const globalStart = this.globalPayloadCursor;
    this.globalPayloadCursor += payloadBits;
    const header: FrameHeader = {
      frameNo,
      depth,
      realCount: plannedRealCount, // 定稿时若源耗尽也等于 planned（建帧时已按余量截断）
      msgBits: this.config.messages.length * this.code.k,
      totalMessages: this.config.messages.length,
      magic: 0xb07c
    };
    return {
      frameNo,
      depth,
      header,
      globalStart,
      payloadBits,
      codewords: new Array(depth).fill(0),
      padding: Array.from({ length: depth }, (_, r) => r >= plannedRealCount),
      messageStart,
      plannedRealCount,
      collectedBits: [],
      status: 'collecting',
      lockTick,
      collectCompleteTick: null,
      firstLineTick: null,
      lastLineTick: null,
      sendPos: 0,
      sentLineBits: new Array(payloadBits).fill(0),
      recvLine: new Array(payloadBits).fill(null),
      flippedQ: [],
      decodeViews: null
    };
  }

  /** 收集定稿：把行序收集位装配成 D 个码字掩码，不足行保留合法零码字填充。 */
  private finalizeFrame(f: FrameState, t: number): void {
    const real = f.plannedRealCount;
    f.header.realCount = real;
    f.codewords = new Array(f.depth).fill(0);
    f.padding = Array.from({ length: f.depth }, (_, r) => r >= real);
    for (let r = 0; r < real; r++) {
      let w = 0;
      for (let c = 0; c < BURST_N; c++) {
        const v = f.collectedBits[r * BURST_N + c] ?? 0;
        if (v) w |= 1 << c; // 位下标 c 即码字内号位 c+1
      }
      f.codewords[r] = w >>> 0;
    }
    f.status = 'ready';
    f.collectCompleteTick = t;
  }

  private recordSwitchIfNeeded(f: FrameState, t: number): void {
    if (this.lastCommand && f.depth === this.lastCommand.depth && f.depth !== this.lastLockedDepth) {
      this.switchEvents.push({
        commandTick: this.lastCommand.tick,
        requestedDepth: this.lastCommand.depth,
        effectFrameNo: f.frameNo,
        effectLockTick: t,
        firstCw1Based: Math.floor(this.srcBitPos / BURST_N) + 1,
        firstLineTick: null
      });
    }
    this.lastLockedDepth = f.depth;
  }

  private linePhase(t: number): void {
    if (this.linePaused) {
      this.linePausedTicks += 1;
      return;
    }
    // 按帧号顺序发送：两帧方案也不让短帧/后帧抢先。
    const candidate = this.frames
      .filter((f) => f.status === 'ready' || f.status === 'sending')
      .sort((a, b) => a.frameNo - b.frameNo)[0];

    if (!candidate) {
      this.emptyLineTicks += 1;
      return;
    }
    // 刚收满的帧下一 tick 才可发（收满当 tick 的线阶段不发它）。
    if (candidate.sendPos === 0 && candidate.collectCompleteTick !== null && t < candidate.collectCompleteTick + 1) {
      this.emptyLineTicks += 1;
      return;
    }

    const f = candidate;
    const q = f.sendPos;
    const { col, row } = lineToRowCol(f.depth, q);
    const sentBit = bit(f.codewords[row], col) as 0 | 1;
    const globalPos = f.globalStart + q;
    const flipped = this.flipGlobal.has(globalPos) || bandHitsFrame(this.band, f.frameNo, f.depth, q);
    const recvBit = (flipped ? sentBit ^ 1 : sentBit) as 0 | 1;

    f.sentLineBits[q] = sentBit;
    f.recvLine[q] = recvBit;
    if (flipped) f.flippedQ.push(q);
    f.sendPos += 1;
    if (f.firstLineTick === null) {
      f.firstLineTick = t;
      f.status = 'sending';
      const ev = this.switchEvents.find((e) => e.effectFrameNo === f.frameNo && e.firstLineTick === null);
      if (ev) ev.firstLineTick = t;
      this.pushLog(t, `帧 #${f.frameNo} 首载荷位上线：线位 q=${q + 1}（列${col + 1}/行${row + 1}/码字#${row + 1} 位${col + 1}），tick ${t}`, 'line');
    }
    this.lineActiveTicks += 1;

    if (f.sendPos >= f.payloadBits) {
      f.status = 'sent';
      f.lastLineTick = t;
      this.decodeFrame(f); // 矩阵计算不占虚拟时钟
      const flipNote = f.flippedQ.length > 0 ? `，本帧翻位线位 [${f.flippedQ.map((q) => q + 1).join(',')}]` : '';
      const allOk = (f.decodeViews ?? []).filter((v) => !v.isPadding).every((v) => v.correct === true);
      this.pushLog(
        t,
        `帧 #${f.frameNo} 发完（末线位 tick ${t}）：真实 ${f.header.realCount}/${f.depth} 字${flipNote}；` +
          `半径1译码 ${allOk ? '全部真实码字恢复' : '存在未恢复字（超出交织保护）'}`,
        'line'
      );
    }
  }

  /** 接收侧：按帧头 D 逆置换把线位拼回 D 个 8 位字，再逐字半径 1 综合译码。 */
  private decodeFrame(f: FrameState): void {
    const views: WordDecodeView[] = [];
    for (let r = 0; r < f.depth; r++) {
      let receivedWord = 0;
      for (let c = 0; c < BURST_N; c++) {
        const q = rowColToQ(f.depth, c, r); // 逆置换：线序 q = c*D+r
        const b = f.recvLine[q] ?? 0;
        if (b) receivedWord |= 1 << c;
      }
      receivedWord >>>= 0;
      const dec = decodeByEnumeration(this.code, receivedWord, this.t);
      const hasRecommendation = dec.verdict === 'unique' || dec.verdict === 'zero-syndrome';
      const recoveredMessage = hasRecommendation ? dec.candidates[0]?.message ?? null : null;
      const isPadding = r >= f.header.realCount;
      const trueMessage = isPadding ? null : this.config.messages[f.messageStart + r] ?? null;
      let correct: boolean | null = null;
      if (!isPadding && recoveredMessage !== null && trueMessage !== null) {
        correct = recoveredMessage === (trueMessage & ((1 << this.code.k) - 1));
      }
      views.push({ row: r, isPadding, receivedWord, decode: dec, recoveredMessage, trueMessage, correct });
    }
    f.decodeViews = views;
  }

  private pushLog(t: number, text: string, kind: TickLine['kind']): void {
    this.log.push({ tick: t, text, kind });
    if (this.log.length > this.logCap) this.log.splice(0, this.log.length - this.logCap);
  }
}

/** 用配置创建引擎的便捷工厂。 */
export function createBurstEngine(config: BurstConfig): BurstEngine {
  return new BurstEngine(config);
}

/**
 * 构造一个尚未进入 tick 调度的“规划预览帧”（tick=0 或选中未创建帧时供坏位带编辑/检视）。
 * 按无中途换 D 的静态分组：帧 frameNo 装消息 [frameNo*depth, …)，不足补零。
 * 真实运行中的帧以 BurstEngine.frames 为准（换 D 后帧号/分组可能不同）。
 */
export function buildPreviewFrame(
  code: CodeDef,
  messages: number[],
  frameNo: number,
  depth: Depth
): FrameState {
  const messageStart = frameNo * depth;
  const plannedRealCount = Math.min(depth, Math.max(0, messages.length - messageStart));
  const payloadBits = BURST_N * depth;
  const codewords = Array.from({ length: depth }, (_, r) =>
    r < plannedRealCount ? encode(code, messages[messageStart + r] ?? 0) : 0
  );
  return {
    frameNo,
    depth,
    header: {
      frameNo,
      depth,
      realCount: plannedRealCount,
      msgBits: messages.length * code.k,
      totalMessages: messages.length,
      magic: 0xb07c
    },
    globalStart: frameNo * payloadBits,
    payloadBits,
    codewords,
    padding: Array.from({ length: depth }, (_, r) => r >= plannedRealCount),
    messageStart,
    plannedRealCount,
    collectedBits: [],
    status: 'ready',
    lockTick: 0,
    collectCompleteTick: 0,
    firstLineTick: null,
    lastLineTick: null,
    sendPos: 0,
    sentLineBits: new Array(payloadBits).fill(0),
    recvLine: new Array(payloadBits).fill(null),
    flippedQ: [],
    decodeViews: null
  };
}

// ================= 场景与协议参考核对 =================

export interface BurstScenarioDef {
  id: string;
  name: string;
  description: string;
  messageCount: number;
  /** 显式消息序列（优先于 messageCount 生成）。 */
  messages?: number[];
  initialDepth: Depth;
  commands: Array<{ atTick: number; depth: Depth }>;
  band: BurstBandSpec | null;
  emitEmptyFrame?: boolean;
}

export const BURST_SCENARIOS: BurstScenarioDef[] = [
  {
    id: 'demo',
    name: '课堂演示：8 码字 D2 + 帧首两位突发',
    description: 'D=2 时帧首三个载荷位中前两位分别落在第 0、1 码字各 1 错，半径 1 全部恢复。',
    messageCount: 8,
    initialDepth: 2,
    commands: [],
    band: { frameNo: 0, start: 0, length: 2 }
  },
  {
    id: 'ref400',
    name: '参考基准：400 码字 · 固定 D4 · 不停线',
    description: '题给吞吐参考：单缓冲 6400 tick/容量32；双缓冲 3232 tick/容量64。无翻位。',
    messageCount: 400,
    initialDepth: 4,
    commands: [],
    band: null
  },
  {
    id: 'switch64',
    name: '参考脚本：64 码字 · D4 在 tick40 开头切 D2',
    description: '题给换 D 参考：单缓冲生效帧 #1 从第5码字起、首线位 tick81；双缓冲帧1已收集，生效帧 #2 从第9码字起、首线位 tick97。',
    messageCount: 64,
    initialDepth: 4,
    commands: [{ atTick: 40, depth: 2 }],
    band: null
  },
  {
    id: 'roundtrip',
    name: '双向换 D：48 码字 D2→D4→D2',
    description: '发送中两次换深度，验证命令只影响未开始收集的新帧，且消息无丢重。',
    messageCount: 48,
    initialDepth: 2,
    commands: [
      { atTick: 24, depth: 4 },
      { atTick: 170, depth: 2 }
    ],
    band: { frameNo: 0, start: 0, length: 2 }
  },
  {
    id: 'one',
    name: '尾帧只余 1 条真实码字（D4 补齐 3 零字）',
    description: '唯一真实码字在第 0 行，其余 3 行为合法零码字填充；填充不计消息长度。',
    messageCount: 1,
    initialDepth: 4,
    commands: [],
    band: { frameNo: 0, start: 0, length: 2 }
  },
  {
    id: 'zeromsg',
    name: '真实空消息值 m=0（零码字≠填充）',
    description: '唯一消息就是 0，编码为零码字；帧内另有 1 个填充零字，帧头 realCount=1 区分二者，接收只应得到 1 条消息。',
    messageCount: 1,
    messages: [0],
    initialDepth: 2,
    commands: [],
    band: { frameNo: 0, start: 0, length: 2 }
  },
  {
    id: 'empty',
    name: '空消息流（0 条真实码字）',
    description: '源没有任何消息，仍发一个 realCount=0、msgBits=0 的全零填充帧，接收消息序列为空且核对通过。',
    messageCount: 0,
    initialDepth: 4,
    commands: [],
    band: null,
    emitEmptyFrame: true
  },
  {
    id: 'cross',
    name: '跨列跨帧两位突发（6 码字 D4）',
    description: '坏位带跨帧 #0 末线位（帧尾第4码字末位）与帧 #1 首线位（第5码字首位），两字各 1 错，全部恢复。',
    messageCount: 6,
    initialDepth: 4,
    commands: [],
    band: { frameNo: 0, start: 31, length: 2, crossFrame: true }
  }
];

/** 由场景定义构造引擎配置（handoff 由 UI/测试选择；坏位带可被页面当前编辑覆盖）。 */
export function configFromScenario(
  def: BurstScenarioDef,
  handoff: HandoffKind,
  overrides: Partial<BurstConfig> = {}
): BurstConfig {
  return {
    messages: def.messages ? [...def.messages] : deterministicMessages(def.messageCount),
    initialDepth: def.initialDepth,
    handoff,
    depthCommands: def.commands.map((c) => ({ ...c })),
    band: def.band ? { ...def.band } : null,
    emitEmptyFrame: def.emitEmptyFrame ?? true,
    ...overrides
  };
}

/** 题面给出的协议实跑参考常量（用于测试与页面自检表）。 */
export const REFERENCE_EXPECTED = {
  perf400: {
    single: { ticks: 6400, capacityBits: 32 },
    double: { ticks: 3232, capacityBits: 64 }
  },
  switch64: {
    commandTick: 40,
    single: { effectFrameNo: 1, firstCw1Based: 5, firstLineTick: 81, totalTicks: 1024 },
    double: { effectFrameNo: 2, firstCw1Based: 9, firstLineTick: 97, totalTicks: 544 }
  },
  geometry: { d2FirstWordCompletePos: 15, d4FirstWordCompletePos: 29 }
} as const;

export interface PerfReferenceRow {
  handoff: HandoffKind;
  ticks: number;
  frames: number;
  capacityBits: number;
  peakResidentBits: number;
  emptyLineTicks: number;
  backpressureTicks: number;
  recoveredAll: boolean;
}

export interface SwitchReferenceRow {
  handoff: HandoffKind;
  totalTicks: number;
  commandTick: number;
  effectFrameNo: number;
  firstCw1Based: number;
  firstLineTick: number;
  frames: number;
  emptyLineTicks: number;
  backpressureTicks: number;
  recoveredAll: boolean;
}

export interface BurstReferenceReport {
  perf400: Record<HandoffKind, PerfReferenceRow>;
  switch64: Record<HandoffKind, SwitchReferenceRow>;
  geometry: { d2FirstWordCompletePos: number; d4FirstWordCompletePos: number };
  code: { n: number; k: number; hCols: number[] };
}

/** 实际按协议跑两组组织的全部参考数字（测试、脚本与页面自检共用）。 */
export function runBurstReference(): BurstReferenceReport {
  const code = getBurstCode();
  const hCols = Array.from({ length: code.n }, (_, j) =>
    code.hRows.reduce((acc, row, i) => acc | (bit(row, j) << i), 0)
  );
  const perf = {} as Record<HandoffKind, PerfReferenceRow>;
  for (const handoff of ['single', 'double'] as HandoffKind[]) {
    const engine = new BurstEngine({
      code,
      messages: deterministicMessages(400),
      initialDepth: 4,
      handoff
    });
    engine.runToEnd();
    perf[handoff] = {
      handoff,
      ticks: engine.tick,
      frames: engine.frames.length,
      capacityBits: engine.bufferCapacityBits,
      peakResidentBits: engine.peakResidentBits,
      emptyLineTicks: engine.emptyLineTicks,
      backpressureTicks: engine.backpressureTicks,
      recoveredAll: engine.verify().ok
    };
  }
  const sw = {} as Record<HandoffKind, SwitchReferenceRow>;
  for (const handoff of ['single', 'double'] as HandoffKind[]) {
    const engine = new BurstEngine({
      code,
      messages: deterministicMessages(64),
      initialDepth: 4,
      handoff,
      depthCommands: [{ atTick: REFERENCE_EXPECTED.switch64.commandTick, depth: 2 }]
    });
    engine.runToEnd();
    const ev = engine.switchEvents[0];
    if (!ev || ev.firstLineTick === null) throw new Error('换 D 参考场景未产生生效事件');
    sw[handoff] = {
      handoff,
      totalTicks: engine.tick,
      commandTick: REFERENCE_EXPECTED.switch64.commandTick,
      effectFrameNo: ev.effectFrameNo,
      firstCw1Based: ev.firstCw1Based,
      firstLineTick: ev.firstLineTick,
      frames: engine.frames.length,
      emptyLineTicks: engine.emptyLineTicks,
      backpressureTicks: engine.backpressureTicks,
      recoveredAll: engine.verify().ok
    };
  }
  return {
    perf400: perf,
    switch64: sw,
    geometry: {
      d2FirstWordCompletePos: firstWordCompleteLinePos(2),
      d4FirstWordCompletePos: firstWordCompleteLinePos(4)
    },
    code: { n: code.n, k: code.k, hCols }
  };
}

/**
 * 纯信道侧推演：对一个已构造帧的真实码字施加指定坏位带，
 * 返回线位映射与逐字译码结果（供 UI 拖动坏位带时即时查看；不触碰引擎运行态）。
 * 传入 sourceMessages 时可额外给出信道侧对错比对（译码过程本身不使用它）。
 */
export function analyzeBandOnFrame(
  code: CodeDef,
  frame: Pick<FrameState, 'frameNo' | 'depth' | 'codewords' | 'header' | 'messageStart'>,
  band: BurstBandSpec,
  sourceMessages?: number[]
): {
  hits: Array<{ q: number; linePos: number; col: number; row: number; bitInWord: number; isPadding: boolean; sentBit: 0 | 1; recvBit: 0 | 1 }>;
  words: Array<{ row: number; isPadding: boolean; errorLineQs: number[]; receivedWord: number; decode: DecodeResult; recoveredMessage: number | null; correct: boolean | null }>;
} {
  const depth = frame.depth;
  const hits: Array<{ q: number; linePos: number; col: number; row: number; bitInWord: number; isPadding: boolean; sentBit: 0 | 1; recvBit: 0 | 1 }> = [];
  const wordErrors: number[][] = Array.from({ length: depth }, () => []);
  for (let q = 0; q < BURST_N * depth; q++) {
    if (!bandHitsFrame(band, frame.frameNo, depth, q)) continue;
    const { col, row } = lineToRowCol(depth, q);
    const sentBit = bit(frame.codewords[row] ?? 0, col) as 0 | 1;
    const recvBit = (sentBit ^ 1) as 0 | 1;
    hits.push({ q, linePos: q + 1, col, row, bitInWord: col + 1, isPadding: row >= frame.header.realCount, sentBit, recvBit });
    wordErrors[row].push(q);
  }
  const words = [];
  for (let r = 0; r < depth; r++) {
    let receivedWord = frame.codewords[r] ?? 0;
    for (const q of wordErrors[r]) {
      const { col } = lineToRowCol(depth, q);
      receivedWord ^= 1 << col;
    }
    receivedWord >>>= 0;
    const dec = decodeByEnumeration(code, receivedWord, 1);
    const hasRec = dec.verdict === 'unique' || dec.verdict === 'zero-syndrome';
    const recoveredMessage = hasRec ? dec.candidates[0]?.message ?? null : null;
    const isPadding = r >= frame.header.realCount;
    let correct: boolean | null = null;
    if (!isPadding && sourceMessages) {
      const expected = sourceMessages[frame.messageStart + r] ?? null;
      if (expected !== null && recoveredMessage !== null) {
        correct = recoveredMessage === (expected & ((1 << code.k) - 1));
      }
    }
    words.push({
      row: r,
      isPadding,
      errorLineQs: wordErrors[r],
      receivedWord,
      decode: dec,
      recoveredMessage,
      correct
    });
  }
  return { hits, words };
}
