import { describe, expect, it } from 'vitest';
import { bit, toBits } from '../src/lib/gf2';
import { encode, validateDraft } from '../src/lib/code';
import { decodeByEnumeration } from '../src/lib/decode';
import decodeSource from '../src/lib/decode.ts?raw';
import { extendedHamming84Draft } from '../src/lib/presets';
import {
  analyzeBandOnFrame,
  BURST_N,
  BurstEngine,
  configFromScenario,
  BURST_SCENARIOS,
  bandHitsFrame,
  deterministicMessages,
  firstWordCompleteLinePos,
  getBurstCode,
  lineToRowCol,
  REFERENCE_EXPECTED,
  rowColToQ,
  runBurstReference,
  type BurstConfig,
  type Depth,
  type HandoffKind
} from '../src/lib/burst';

const code = getBurstCode();

function run(config: BurstConfig): BurstEngine {
  return new BurstEngine(config).runToEnd();
}

function scenarioEngine(id: string, handoff: HandoffKind, overrides: Partial<BurstConfig> = {}): BurstEngine {
  const def = BURST_SCENARIOS.find((s) => s.id === id);
  if (!def) throw new Error(`未知场景 ${id}`);
  return run(configFromScenario(def, handoff, overrides));
}

describe('扩展 (8,4) 码：前 7 位汉明 + 末位异或，G/H 实际加入校验', () => {
  it('草稿通过发布检查：G 满秩 4、H 满秩 4、G·Hᵀ=0', () => {
    const draft = extendedHamming84Draft();
    const issues = validateDraft(draft);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(code.n).toBe(8);
    expect(code.k).toBe(4);
    expect(code.gRows).toHaveLength(4);
    expect(code.hRows).toHaveLength(4);
  });

  it('H 的 8 列正是 [9..15, 8]：原 7 列保留 1..7 低位并带整体校验行，第 8 列为整体校验位', () => {
    const cols = Array.from({ length: 8 }, (_, j) => code.hRows.reduce((acc, row, i) => acc | (bit(row, j) << i), 0));
    expect(cols).toEqual([9, 10, 11, 12, 13, 14, 15, 8]);
    // 第 4 校验行（下标 3）8 位全 1
    expect(code.hRows[3]).toBe(0xff);
    // 原 3 行在第 8 列（下标 7）为 0
    for (let i = 0; i < 3; i++) expect(bit(code.hRows[i], 7)).toBe(0);
  });

  it('每个码字末位都等于前 7 位异或（全部 16 条消息）', () => {
    for (let m = 0; m < 16; m++) {
      const c = encode(code, m);
      let parity = 0;
      for (let j = 0; j < 7; j++) parity ^= bit(c, j);
      expect(bit(c, 7)).toBe(parity);
      // 整体校验方程成立
      let all = 0;
      for (let j = 0; j < 8; j++) all ^= bit(c, j);
      expect(all).toBe(0);
    }
  });

  it('半径 1 综合译码对全部 16 消息 × 8 个单翻位唯一定位并还原消息', () => {
    for (let m = 0; m < 16; m++) {
      const c = encode(code, m);
      for (let j = 0; j < 8; j++) {
        const r = (c ^ (1 << j)) >>> 0;
        const dec = decodeByEnumeration(code, r, 1);
        expect(dec.verdict).toBe('unique');
        expect(dec.candidates).toHaveLength(1);
        expect(dec.candidates[0].mask).toBe(1 << j);
        expect(dec.candidates[0].message).toBe(m);
      }
    }
  });

  it('译码器模块不依赖突发信道模块，也读不到真实原字/翻位标签', () => {
    // 模块边界静态检查：译码器源码不得引用突发信道/信道隐藏字段
    expect(decodeSource).not.toContain('burst');
    expect(decodeSource).not.toContain('trueMessage');
    // 行为上：译码入口只接收 code/r/t，逆置换后的单错字照样纠正
    const r = (encode(code, 0b1010) ^ (1 << 5)) >>> 0;
    expect(decodeByEnumeration(code, r, 1).candidates[0].message).toBe(0b1010);
  });
});

describe('交织几何：按列逐行发出与逆置换', () => {
  it('线位 q → (列 c, 行 r) 与题给锚点一致', () => {
    // D=2：1-based 线位 15（q=14）= 第 0 码字第 8 位（c=7,r=0）
    expect(lineToRowCol(2, 14)).toEqual({ col: 7, row: 0 });
    expect(lineToRowCol(2, 15)).toEqual({ col: 7, row: 1 });
    // D=4：线位 29（q=28）= 第 0 码字末位
    expect(lineToRowCol(4, 28)).toEqual({ col: 7, row: 0 });
    expect(lineToRowCol(4, 29)).toEqual({ col: 7, row: 1 });
    expect(firstWordCompleteLinePos(2)).toBe(15);
    expect(firstWordCompleteLinePos(4)).toBe(29);
    // 逆置换往返
    for (const d of [2, 4] as Depth[]) {
      for (let q = 0; q < 8 * d; q++) {
        const { col, row } = lineToRowCol(d, q);
        expect(rowColToQ(d, col, row)).toBe(q);
      }
    }
  });

  it('帧首三个载荷位对照：D2 第一字两错、D4 前三字各一错', () => {
    const messages = [0b1010, 0b0101, 0b1100, 0b0011, 0b1111, 0b0000];
    // D=2：帧 0 装前 2 条；长度 3 带打 q=0,1,2
    const e2 = run({ messages: messages.slice(0, 2), initialDepth: 2, handoff: 'single', band: { frameNo: 0, start: 0, length: 3 } });
    const f2 = e2.frames[0];
    expect(f2.flippedQ.sort((a, b) => a - b)).toEqual([0, 1, 2]);
    const w2 = f2.decodeViews!;
    // q0→(c0,r0)、q2→(c1,r0)：第 0 字两个错；q1→(c0,r1)：第 1 字一个错
    expect(w2[0].decode.counters).toBeDefined();
    expect(w2[0].decode.verdict).toBe('not-found'); // 重量 2 错误超出 t=1，译码器不偷看真值
    expect(w2[1].correct).toBe(true);
    const analysis2 = analyzeBandOnFrame(code, f2, { frameNo: 0, start: 0, length: 3 }, messages);
    expect(analysis2.words[0].errorLineQs).toEqual([0, 2]);
    expect(analysis2.words[1].errorLineQs).toEqual([1]);

    // D=4：帧 0 装前 4 条；同样打 q=0,1,2 → 前三字各在 c0 一位错
    const e4 = run({ messages: messages.slice(0, 4), initialDepth: 4, handoff: 'single', band: { frameNo: 0, start: 0, length: 3 } });
    const w4 = e4.frames[0].decodeViews!;
    expect(w4.slice(0, 3).every((w) => w.correct === true)).toBe(true);
    expect(w4[0].decode.candidates[0].mask).toBe(1 << 0);
    expect(w4[1].decode.candidates[0].mask).toBe(1 << 0);
    expect(w4[2].decode.candidates[0].mask).toBe(1 << 0);
  });

  it('坏位带命中规则：普通带帧内区间与跨帧边界带', () => {
    expect(bandHitsFrame({ frameNo: 0, start: 3, length: 2 }, 0, 4, 3)).toBe(true);
    expect(bandHitsFrame({ frameNo: 0, start: 3, length: 2 }, 0, 4, 4)).toBe(true);
    expect(bandHitsFrame({ frameNo: 0, start: 3, length: 2 }, 0, 4, 5)).toBe(false);
    expect(bandHitsFrame({ frameNo: 0, start: 3, length: 2 }, 1, 4, 3)).toBe(false);
    const cross = { frameNo: 0, start: 31, length: 2, crossFrame: true };
    expect(bandHitsFrame(cross, 0, 4, 31)).toBe(true); // 帧0末线位
    expect(bandHitsFrame(cross, 1, 4, 0)).toBe(true); // 帧1首线位
    expect(bandHitsFrame(cross, 0, 4, 30)).toBe(false);
    expect(bandHitsFrame(cross, 1, 4, 1)).toBe(false);
  });
});

describe('题给协议参考：两组内部组织实跑数字', () => {
  const report = runBurstReference();

  it('400 码字固定 D4：单帧 6400 tick/容量32；双帧 3232 tick/容量64，且消息全恢复', () => {
    const s = report.perf400.single;
    const d = report.perf400.double;
    expect(s.ticks).toBe(REFERENCE_EXPECTED.perf400.single.ticks);
    expect(s.capacityBits).toBe(REFERENCE_EXPECTED.perf400.single.capacityBits);
    expect(s.frames).toBe(100);
    expect(s.recoveredAll).toBe(true);
    expect(d.ticks).toBe(REFERENCE_EXPECTED.perf400.double.ticks);
    expect(d.capacityBits).toBe(REFERENCE_EXPECTED.perf400.double.capacityBits);
    expect(d.frames).toBe(100);
    expect(d.peakResidentBits).toBe(64);
    expect(s.peakResidentBits).toBe(32);
    expect(d.recoveredAll).toBe(true);
    // 并行组织起始填充 32 空线后连续发线；单缓冲收集窗造成整段空线
    expect(d.emptyLineTicks).toBe(32);
    expect(s.emptyLineTicks).toBe(3200);
    expect(d.backpressureTicks).toBe(0);
  });

  it('64 码字 tick40 切 D2：单缓冲帧#1/第5码字/tick81；双缓冲帧#2/第9码字/tick97', () => {
    const s = report.switch64.single;
    const d = report.switch64.double;
    expect(s.effectFrameNo).toBe(REFERENCE_EXPECTED.switch64.single.effectFrameNo);
    expect(s.firstCw1Based).toBe(REFERENCE_EXPECTED.switch64.single.firstCw1Based);
    expect(s.firstLineTick).toBe(REFERENCE_EXPECTED.switch64.single.firstLineTick);
    expect(s.totalTicks).toBe(1024);
    expect(d.effectFrameNo).toBe(REFERENCE_EXPECTED.switch64.double.effectFrameNo);
    expect(d.firstCw1Based).toBe(REFERENCE_EXPECTED.switch64.double.firstCw1Based);
    expect(d.firstLineTick).toBe(REFERENCE_EXPECTED.switch64.double.firstLineTick);
    expect(d.totalTicks).toBe(544);
    expect(s.recoveredAll && d.recoveredAll).toBe(true);
  });

  it('换 D 不重排已收集/在发帧：tick40 时双缓冲帧1已锁 D4，单缓冲帧0仍 D4', () => {
    for (const handoff of ['single', 'double'] as HandoffKind[]) {
      const e = run({
        messages: deterministicMessages(64),
        initialDepth: 4,
        handoff,
        depthCommands: [{ atTick: 40, depth: 2 }]
      });
      if (handoff === 'single') {
        expect(e.frames[0].depth).toBe(4);
        expect(e.frames[1].depth).toBe(2);
        expect(e.frames[0].firstLineTick).toBe(33);
        expect(e.frames[1].lockTick).toBe(65);
      } else {
        expect(e.frames[0].depth).toBe(4);
        expect(e.frames[1].depth).toBe(4); // tick33 已开始收集，tick40 命令来不及改它
        expect(e.frames[2].depth).toBe(2);
        expect(e.frames[1].lockTick).toBe(33);
        expect(e.frames[2].lockTick).toBe(65);
      }
      // 帧头字段完整且与帧状态一致
      for (const f of e.frames) {
        expect(f.header.frameNo).toBe(f.frameNo);
        expect(f.header.depth).toBe(f.depth);
        expect(f.header.realCount).toBeGreaterThan(0);
        expect(f.header.msgBits).toBe(64 * code.k);
        expect(f.header.totalMessages).toBe(64);
      }
    }
  });
});

describe('任意连续 ≤2 线位翻转的纠错保证（穷举位置）', () => {
  const messages = deterministicMessages(9);

  it('全局拼接线位上每一对相邻翻位（含跨帧边界）在两种组织下都恢复全部消息', () => {
    for (const depth of [2, 4] as Depth[]) {
      for (const handoff of ['single', 'double'] as HandoffKind[]) {
        const clean = run({ messages, initialDepth: depth, handoff });
        const totalPayload = clean.frames.reduce((acc, f) => Math.max(acc, f.globalStart + f.payloadBits), 0);
        // 单翻位
        for (let g = 0; g < totalPayload; g++) {
          const e = run({ messages, initialDepth: depth, handoff, flips: [g] });
          expect(e.verify().ok, `D${depth} ${handoff} 单翻位 g=${g}`).toBe(true);
        }
        // 相邻两位（g, g+1），自然覆盖帧间边界
        for (let g = 0; g < totalPayload - 1; g++) {
          const e = run({ messages, initialDepth: depth, handoff, flips: [g, g + 1] });
          const v = e.verify();
          expect(v.ok, `D${depth} ${handoff} 相邻双翻 g=${g} 失配=${JSON.stringify(v.mismatches)}`).toBe(true);
        }
      }
    }
  });

  it('帧内坏位带（UI 拖动路径）每个起点的两位带都恢复', () => {
    for (const depth of [2, 4] as Depth[]) {
      const e0 = run({ messages, initialDepth: depth, handoff: 'double' });
      for (const f of e0.frames) {
        for (let start = 0; start < f.payloadBits - 1; start++) {
          const e = run({
            messages,
            initialDepth: depth,
            handoff: 'double',
            band: { frameNo: f.frameNo, start, length: 2 }
          });
          expect(e.verify().ok, `band 帧#${f.frameNo} start=${start} D${depth}`).toBe(true);
        }
        // 跨帧边界带
        if (f.frameNo < e0.frames.length - 1) {
          const e = run({
            messages,
            initialDepth: depth,
            handoff: 'double',
            band: { frameNo: f.frameNo, start: f.payloadBits - 1, length: 2, crossFrame: true }
          });
          expect(e.verify().ok, `cross-frame 帧#${f.frameNo} D${depth}`).toBe(true);
        }
      }
    }
  });

  it('换 D 混合调度下的跨列跨帧两位突发仍全部恢复（roundtrip 场景）', () => {
    const e = scenarioEngine('roundtrip', 'double');
    expect(e.verify().ok).toBe(true);
    // 显式在 D2→D4 切换后的帧边界再放跨帧两位
    const sw = e.switchEvents;
    expect(sw.length).toBeGreaterThanOrEqual(2);
    const cross = scenarioEngine('cross', 'single');
    expect(cross.verify().ok).toBe(true);
    const cross2 = scenarioEngine('cross', 'double');
    expect(cross2.verify().ok).toBe(true);
  });
});

describe('边界场景：单真实码字、真实零消息、空消息流', () => {
  it('只余一条真实码字：尾帧其余为合法零填充，消息不增不长', () => {
    for (const handoff of ['single', 'double'] as HandoffKind[]) {
      const e = scenarioEngine('one', handoff);
      const v = e.verify();
      expect(v.ok).toBe(true);
      expect(v.recovered).toEqual([3]); // messageCount=1 → deterministicMessages(1) = [(0*7+3)%16] = 3
      const f = e.frames[e.frames.length - 1];
      expect(f.header.realCount).toBe(1);
      expect(f.decodeViews!.filter((w) => !w.isPadding)).toHaveLength(1);
      expect(f.decodeViews!.filter((w) => w.isPadding)).toHaveLength(3);
      // 填充字译码结果也是零码字
      expect(f.decodeViews!.filter((w) => w.isPadding).every((w) => w.recoveredMessage === 0)).toBe(true);
    }
  });

  it('m=0 真实零码字与填充零字靠帧头区分：只收回 1 条消息', () => {
    const e = scenarioEngine('zeromsg', 'single');
    const v = e.verify();
    expect(v.ok).toBe(true);
    expect(v.expected).toEqual([0]);
    expect(v.recoveredCount).toBe(1);
    expect(v.recovered).toEqual([0]);
    const f = e.frames[0];
    expect(f.header.realCount).toBe(1);
    expect(f.header.msgBits).toBe(code.k);
    expect(f.decodeViews![0].trueMessage).toBe(0);
    expect(f.decodeViews![1].isPadding).toBe(true);
  });

  it('空消息流：发一个 realCount=0/msgBits=0 全零帧，核对为空且通过', () => {
    for (const handoff of ['single', 'double'] as HandoffKind[]) {
      const e = scenarioEngine('empty', handoff);
      expect(e.frames).toHaveLength(1);
      expect(e.frames[0].header.realCount).toBe(0);
      expect(e.frames[0].header.msgBits).toBe(0);
      expect(e.verify().ok).toBe(true);
      expect(e.verify().recoveredCount).toBe(0);
      expect(e.frames[0].decodeViews!.every((w) => w.recoveredMessage === 0)).toBe(true);
    }
  });
});

describe('tick 调度与背压', () => {
  it('首字等待：D4 首码字第29线位在 tick61 齐备、首条消息 tick64 恢复；D2 对应 tick31/32', () => {
    const e4 = run({ messages: deterministicMessages(400), initialDepth: 4, handoff: 'double' });
    expect(e4.frames[0].firstLineTick).toBe(33);
    expect(e4.firstWordCompleteTick).toBe(61); // 首线位 tick33 + q=28（第29线位）
    expect(e4.firstMessageRecoveredTick).toBe(64); // 首帧 32 载荷位发完
    const e2 = run({ messages: deterministicMessages(8), initialDepth: 2, handoff: 'single' });
    expect(e2.frames[0].firstLineTick).toBe(17); // D2 收集 16 tick 后下一 tick 发
    expect(e2.firstWordCompleteTick).toBe(31); // 17 + q=14（第15线位）
    expect(e2.firstMessageRecoveredTick).toBe(32);
  });

  it('空缓冲起步、单步驱动与 runToEnd 得到同一参考总 tick（可暂停再继续）', () => {
    const e = new BurstEngine({ messages: deterministicMessages(400), initialDepth: 4, handoff: 'double' });
    for (let i = 0; i < 100; i++) e.step();
    expect(e.tick).toBe(100);
    // tick100：帧0 已发完（33..64）、帧1 已发完（65..96），帧2 正在发（97..128）
    expect(e.frames[0].status).toBe('sent');
    expect(e.frames[1].status).toBe('sent');
    expect(e.frames[2].status).toBe('sending');
    e.runToEnd();
    expect(e.tick).toBe(REFERENCE_EXPECTED.perf400.double.ticks);
    expect(e.verify().ok).toBe(true);
  });

  it('双缓冲停线端：源收满两帧后在 tick65 起受背压，游标停在 64 位；恢复后无丢重', () => {
    const e = new BurstEngine({ messages: deterministicMessages(12), initialDepth: 4, handoff: 'double', linePaused: true });
    for (let i = 0; i < 70; i++) e.step();
    expect(e.tick).toBe(70);
    expect(e.srcBitPos).toBe(64); // 两帧 × 32 位已收，第三帧无空闲缓冲无法开始
    expect(e.firstBackpressureTick).toBe(65);
    expect(e.backpressureTicks).toBe(6); // tick65..70
    expect(e.linePausedTicks).toBe(70);
    e.setLinePaused(false);
    e.runToEnd();
    expect(e.verify().ok).toBe(true);
    expect(e.backpressureTicks).toBeGreaterThanOrEqual(6);
  });

  it('单缓冲停线端：帧0收满后 tick33 起源即背压', () => {
    const e = new BurstEngine({ messages: deterministicMessages(8), initialDepth: 4, handoff: 'single', linePaused: true });
    for (let i = 0; i < 40; i++) e.step();
    expect(e.srcBitPos).toBe(32);
    expect(e.firstBackpressureTick).toBe(33);
    expect(e.backpressureTicks).toBe(8); // tick33..40
  });

  it('运行中 requestDepth 在下一 tick 开头处理，previewSwitch 立即给出帧号与码字起点', () => {
    const e = new BurstEngine({ messages: deterministicMessages(32), initialDepth: 4, handoff: 'double' });
    for (let i = 0; i < 10; i++) e.step(); // tick10：帧0收集中
    const preview = e.previewSwitch(2);
    expect(preview.frameNo).toBe(1); // 帧0已创建，下一个新帧是 #1（但它要等帧0发完/缓冲轮换后才开始收集）
    expect(preview.firstCw1Based).toBe(5); // 帧0承诺 4 条
    e.requestDepth(2);
    e.step(); // tick11：命令在开头处理
    expect(e.tick).toBe(11);
    expect(e.commandRecords[0]?.fireTick).toBe(11);
    e.runToEnd();
    expect(e.verify().ok).toBe(true);
    // 至少产生一次 D4→D2 生效事件，且生效帧锁定 D2
    const ev = e.switchEvents[0];
    expect(ev?.requestedDepth).toBe(2);
    expect(e.frames[ev!.effectFrameNo].depth).toBe(2);
  });

  it('D2→D4 反向切换同样只作用于新帧，消息核对通过', () => {
    for (const handoff of ['single', 'double'] as HandoffKind[]) {
      const e = run({
        messages: deterministicMessages(24),
        initialDepth: 2,
        handoff,
        depthCommands: [{ atTick: 20, depth: 4 }]
      });
      const ev = e.switchEvents[0];
      expect(ev?.requestedDepth).toBe(4);
      expect(e.frames[ev!.effectFrameNo].depth).toBe(4);
      expect(e.frames.slice(0, ev.effectFrameNo).every((f) => f.depth === 2)).toBe(true);
      expect(e.verify().ok).toBe(true);
    }
  });

  it('setBand 移动后只影响未发送线位，已发送帧保留历史翻转记录且仍可恢复', () => {
    const e = new BurstEngine({ messages: deterministicMessages(4), initialDepth: 2, handoff: 'single', band: { frameNo: 0, start: 0, length: 1 } });
    // 跑到帧0首线位发出（D2 收集 16 tick，首线位 tick17，q=0 被旧带翻转）
    let guard = 0;
    while ((!e.frames[0] || e.frames[0].firstLineTick === null) && guard < 100) {
      e.step();
      guard += 1;
    }
    expect(e.frames[0].firstLineTick).toBe(17);
    e.step(); // tick18 发送 q=1（旧带只打 q0，不翻）
    // 把带移到尚未发送的 q=5（D2 下 q5→第1码字 c2），与已发的 q0（第0码字 c0）错开码字
    e.setBand({ frameNo: 0, start: 5, length: 1 });
    e.runToEnd();
    const f = e.frames[0];
    expect(f.flippedQ).toContain(0); // 旧带造成的历史翻转保留
    expect(f.flippedQ).toContain(5); // 新带在发送时生效
    expect(f.flippedQ).not.toContain(10);
    expect(e.verify().ok).toBe(true); // 两个翻位分属不同码字，各 1 错
  });
});

describe('场景预设与参考报告完整性', () => {
  it('全部预设场景在两种组织下都能跑完且消息无丢重', () => {
    for (const def of BURST_SCENARIOS) {
      for (const handoff of ['single', 'double'] as HandoffKind[]) {
        const e = scenarioEngine(def.id, handoff);
        const v = e.verify();
        expect(v.ok, `场景 ${def.id}/${handoff}: ${JSON.stringify(v.mismatches)}`).toBe(true);
        expect(e.finished).toBe(true);
      }
    }
  });

  it('参考报告代码矩阵与几何字段可用', () => {
    const r = runBurstReference();
    expect(r.geometry).toEqual({ d2FirstWordCompletePos: 15, d4FirstWordCompletePos: 29 });
    expect(r.code.n).toBe(8);
    expect(toBits(0b101, 3)).toBe('101');
  });

  it('引擎输出的位串口径与 gf2 一致（接收字可展示为 8 位）', () => {
    const e = scenarioEngine('demo', 'single');
    const w = e.frames[0].decodeViews![0].receivedWord;
    expect(toBits(w, BURST_N)).toHaveLength(8);
  });
});
