import { useEffect, useState } from 'react';
import {
  analyzeBandOnFrame,
  buildPreviewFrame,
  BurstEngine,
  BURST_SCENARIOS,
  configFromScenario,
  getBurstCode,
  REFERENCE_EXPECTED,
  runBurstReference,
  type BurstBandSpec,
  type BurstConfig,
  type BurstReferenceReport,
  type Depth,
  type HandoffKind
} from '../lib/burst';
import { toBits } from '../lib/gf2';
import {
  BurstLineStrip,
  CodeMatrices,
  FrameTable,
  InterleaveGrid,
  RefCheckTable,
  SwitchEventTable,
  WordDecodeTable,
  VERDICT_LABEL
} from '../components/BurstViews';

const BURST_CODE = getBurstCode();
const DEMO_DEF = BURST_SCENARIOS[0];
const DEMO_BAND: BurstBandSpec | null = DEMO_DEF.band ? { ...DEMO_DEF.band } : null;

function makeConfig(
  scenarioId: string,
  handoff: HandoffKind,
  band: BurstBandSpec | null,
  linePaused: boolean
): BurstConfig {
  const def = BURST_SCENARIOS.find((s) => s.id === scenarioId) ?? DEMO_DEF;
  return configFromScenario(def, handoff, {
    band: band ? { ...band } : null,
    linePaused
  });
}

interface SpeedOption {
  label: string;
  ms: number;
  batch: number;
}

const SPEEDS: SpeedOption[] = [
  { label: '慢速（1 tick / 120ms）', ms: 120, batch: 1 },
  { label: '常速（2 tick / 60ms）', ms: 60, batch: 2 },
  { label: '快速（16 tick / 40ms）', ms: 40, batch: 16 },
  { label: '极速（64 tick / 30ms）', ms: 30, batch: 64 }
];

interface PreviewBanner {
  depth: Depth;
  frameNo: number;
  firstCw1Based: number;
  atTick: number;
}

const SLOT_STATUS_LABEL: Record<string, string> = {
  free: '空闲',
  collecting: '收集中（填充）',
  ready: '已收满·待发（下一 tick）',
  sending: '在发',
  sent: '发完·下一 tick 可复用'
};

export function BurstPage({ goCodePage }: { goCodePage?: () => void }): JSX.Element {
  const [scenarioId, setScenarioId] = useState<string>(DEMO_DEF.id);
  const [handoff, setHandoff] = useState<HandoffKind>('double');
  const [band, setBand] = useState<BurstBandSpec | null>(DEMO_BAND);
  const [bandLength, setBandLength] = useState<number>(DEMO_BAND?.length ?? 2);
  const [lineStopped, setLineStopped] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<SpeedOption>(SPEEDS[1]);
  const [selectedNo, setSelectedNo] = useState(0);
  const [, setVersion] = useState(0);
  const [preview, setPreview] = useState<PreviewBanner | null>(null);
  const [refReport, setRefReport] = useState<BurstReferenceReport | null>(null);
  const [engine, setEngine] = useState<BurstEngine>(
    () => new BurstEngine(makeConfig(DEMO_DEF.id, 'double', DEMO_BAND, false))
  );

  useEffect(() => {
    setRefReport(runBurstReference());
  }, []);

  // 自动推进定时器：命令在每个 step 的 tick 开头处理，源/线阶段在 step 内并行
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      let n = 0;
      while (n < speed.batch && !engine.finished) {
        engine.step();
        n += 1;
      }
      setVersion((v) => v + 1);
      if (engine.finished) setPlaying(false);
    }, speed.ms);
    return () => window.clearInterval(id);
  }, [playing, engine, speed.ms, speed.batch]);

  const bump = (): void => setVersion((v) => v + 1);

  const def = BURST_SCENARIOS.find((s) => s.id === scenarioId) ?? DEMO_DEF;
  const verification = engine.verify();

  const applyScenario = (id: string): void => {
    const nextDef = BURST_SCENARIOS.find((s) => s.id === id) ?? DEMO_DEF;
    const nextBand = nextDef.band ? { ...nextDef.band } : null;
    setScenarioId(id);
    setBand(nextBand);
    setBandLength(nextBand?.length ?? 2);
    setLineStopped(false);
    setPlaying(false);
    setSelectedNo(0);
    setPreview(null);
    setEngine(new BurstEngine(makeConfig(id, handoff, nextBand, false)));
  };

  const changeHandoff = (h: HandoffKind): void => {
    setHandoff(h);
    setPlaying(false);
    setSelectedNo(0);
    setPreview(null);
    setEngine(new BurstEngine(makeConfig(scenarioId, h, band, lineStopped)));
  };

  const resetRun = (): void => {
    setPlaying(false);
    setSelectedNo(0);
    setPreview(null);
    setEngine(new BurstEngine(makeConfig(scenarioId, handoff, band, lineStopped)));
  };

  const stepOnce = (): void => {
    engine.step();
    bump();
  };

  const runAll = (): void => {
    setPlaying(false);
    engine.runToEnd();
    bump();
  };

  const togglePlay = (): void => {
    if (engine.finished) return;
    setPlaying((p) => !p);
  };

  const toggleLineStop = (): void => {
    const next = !lineStopped;
    setLineStopped(next);
    engine.setLinePaused(next);
    bump();
  };

  const requestDepth = (d: Depth): void => {
    engine.requestDepth(d);
    const p = engine.previewSwitch(d);
    setPreview({ depth: d, frameNo: p.frameNo, firstCw1Based: p.firstCw1Based, atTick: engine.tick });
    bump();
  };

  const changeBand = (b: BurstBandSpec): void => {
    setBand(b);
    setBandLength(b.length);
    engine.setBand(b);
    bump();
  };

  const changeBandLength = (n: number): void => {
    setBandLength(n);
    if (band && !band.crossFrame) {
      changeBand({ ...band, length: n });
    }
  };

  const placeCrossBand = (): void => {
    const frame = displayFrame;
    if (!frame) return;
    changeBand({ frameNo: frame.frameNo, start: frame.payloadBits - 1, length: 2, crossFrame: true });
  };

  const clearBand = (): void => {
    setBand(null);
    engine.setBand(null);
    bump();
  };

  // 当前检视帧：优先引擎已创建的真实帧；tick0 或选到未创建帧时给规划预览
  const liveFrame = engine.frames.find((f) => f.frameNo === selectedNo) ?? null;
  const displayFrame =
    liveFrame ?? buildPreviewFrame(BURST_CODE, engine.config.messages, selectedNo, engine.requestedDepth);
  const bandTouchesFrame =
    band !== null &&
    (band.frameNo === displayFrame.frameNo ||
      (band.crossFrame === true && band.frameNo + 1 === displayFrame.frameNo));
  const bandAnalysis = bandTouchesFrame && band
    ? analyzeBandOnFrame(BURST_CODE, displayFrame, band, engine.config.messages)
    : null;

  const expectedSwitch = scenarioId === 'switch64' ? REFERENCE_EXPECTED.switch64[handoff] : null;

  return (
    <div>
      {/* ===== 标题与协议说明 ===== */}
      <div className="panel">
        <h2 style={{ margin: 0 }}>④ 突发信道台：交织抗连续位翻转 + 发送中切换深度</h2>
        <p className="muted" style={{ margin: '8px 0 0' }}>
          扩展 (8,4) 码：前 7 位是基础汉明例，末位为前 7 位异或（整体偶校验），G/H 已实际加入校验，沿用半径 1 综合译码。
          D 个 8 位码字按行收齐、再按列逐行发出：连续 ≤2 个线位翻转被分散到不同码字，每字至多 1 错即可全部恢复。
          所有时序都是<strong>整数虚拟 tick</strong>：命令在 tick 开头处理；源每 tick 最多交 1 编码位、线端每 tick 最多发 1 载荷位，两阶段可同 tick 并行；
          满帧下一 tick 才发、空缓冲下一 tick 才复用；帧头与矩阵计算不占时钟。
        </p>
      </div>

      {/* ===== 配置与运行控制 ===== */}
      <div className="panel">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="bh-field">
            场景
            <select
              aria-label="选择场景"
              value={scenarioId}
              onChange={(e) => applyScenario(e.target.value)}
            >
              {BURST_SCENARIOS.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
          <label className="bh-field">
            内部交接组织（实现取舍，两种都满足全部协议）
            <select
              aria-label="选择缓冲交接组织"
              value={handoff}
              onChange={(e) => changeHandoff(e.target.value as HandoffKind)}
            >
              <option value="double">双整帧缓冲轮换（发当前帧时收下一帧；400字 D4 = 3232 tick / 容量64位）</option>
              <option value="single">单整帧缓冲（收完发完再复用；400字 D4 = 6400 tick / 容量32位）</option>
            </select>
          </label>
          <label className="bh-field">
            播放速度
            <select value={speed.label} onChange={(e) => setSpeed(SPEEDS.find((s) => s.label === e.target.value) ?? SPEEDS[1])}>
              {SPEEDS.map((s) => <option key={s.label} value={s.label}>{s.label}</option>)}
            </select>
          </label>
        </div>
        <p className="notice" style={{ marginTop: 8 }}>{def.description}</p>

        <div className="row" style={{ marginTop: 10 }}>
          <button className="primary" onClick={togglePlay} disabled={engine.finished}>
            {playing ? '⏸ 暂停整个实验（保留全部状态）' : '▶ 运行'}
          </button>
          <button onClick={stepOnce}>单步一 tick</button>
          <button onClick={runAll}>跑到结束</button>
          <button className="danger" onClick={resetRun}>重置实验</button>
          <button className={lineStopped ? 'primary' : ''} onClick={toggleLineStop}>
            {lineStopped ? '恢复线端发送' : '单独停线端（观察源背压）'}
          </button>
          <span className="pill" style={{ fontSize: 14, padding: '4px 12px' }}>
            tick <strong>{engine.tick}</strong>
            {engine.finished && <span className="tag ok" style={{ marginLeft: 8 }}>已完成</span>}
            {!engine.finished && playing && <span className="tag info" style={{ marginLeft: 8 }}>自动推进中</span>}
            {!engine.finished && !playing && engine.tick > 0 && <span className="tag warn" style={{ marginLeft: 8 }}>已暂停</span>}
          </span>
        </div>

        <div className="row" style={{ marginTop: 10 }}>
          <span className="muted">发送中换深度（命令在下一 tick 开头处理，只作用于尚未开始收集的新帧）：</span>
          <button onClick={() => requestDepth(2)} disabled={engine.finished}>切换到 D=2</button>
          <button onClick={() => requestDepth(4)} disabled={engine.finished}>切换到 D=4</button>
          <span className="tag">当前锁定请求 D={engine.requestedDepth}</span>
          {def.commands.length > 0 && (
            <span className="tag info">
              脚本命令：{def.commands.map((c) => `tick${c.atTick} 开头 → D${c.depth}`).join('；')}
            </span>
          )}
        </div>

        {preview && (
          <div className="bh-banner">
            📌 换 D → D{preview.depth} 命令已在 tick {preview.atTick} 之后排队：
            将从 <strong>帧号 #{preview.frameNo}</strong>（第 {preview.frameNo + 1} 帧）、
            <strong>第 {preview.firstCw1Based} 条原消息（码字）</strong>开始收集首位时锁定新深度；
            已收集或正在发送的帧保持原 D、不重排。
            {expectedSwitch && scenarioId === 'switch64' && (
              <span className="muted">
                本组织（{handoff}）题给参考：生效帧 #{expectedSwitch.effectFrameNo}、第 {expectedSwitch.firstCw1Based} 码字、首线位 tick {expectedSwitch.firstLineTick}。
              </span>
            )}
          </div>
        )}
        {scenarioId === 'switch64' && !preview && expectedSwitch && (
          <div className="bh-banner bh-banner-ref">
            🧪 参考脚本将在 <strong>tick {REFERENCE_EXPECTED.switch64.commandTick} 开头</strong>下达 D2。
            按当前「{handoff === 'double' ? '双缓冲' : '单缓冲'}」组织协议实跑的预期锚点：
            首个 D2 帧号 <strong>#{expectedSwitch.effectFrameNo}</strong>，从<strong>第 {expectedSwitch.firstCw1Based} 条码字</strong>起，
            该帧首载荷线位在 <strong>tick {expectedSwitch.firstLineTick}</strong>。点「运行」或「跑到结束」后，下方生效事件表给出实际落账。
          </div>
        )}
      </div>

      {/* ===== 消息核对总览 ===== */}
      <div className="panel">
        <h2>消息无丢重核对（信道侧事后比对；译码器只收逆置换后的接收字）</h2>
        <div className="row">
          {verification.ok ? (
            <span className="verdict unique">
              ✓ 消息核对通过：{verification.expectedCount} 条真实消息全部按序恢复，无丢失、无重复
            </span>
          ) : (
            <span className="verdict not-found">
              ✗ 消息核对未通过：期望 {verification.expectedCount} 条，收回 {verification.recoveredCount} 条，失配 {verification.mismatches.length} 处
            </span>
          )}
          <span className="kv-inline">
            源消息 {verification.expectedCount} 条 · 已收回 {verification.recoveredCount} 条 ·
            引擎帧 {engine.frames.length} · 源游标 {engine.srcBitPos}/{engine.sourceBitsTotal} 编码位
          </span>
        </div>
        {verification.mismatches.length > 0 && (
          <div className="steps" style={{ marginTop: 8 }}>
            {verification.mismatches.slice(0, 20).map((m, i) => (
              <div key={i}>帧 #{m.frameNo} 码字行 {m.row + 1}：期望 m={m.expected}，译码 m′={m.recovered}</div>
            ))}
          </div>
        )}
      </div>

      {/* ===== 坏位带 + 线位/行列/综合/恢复检视 ===== */}
      <div className="panel zone-channel">
        <div className="zone-title">
          🎚 突发坏位带与线位检视 <span className="tag warn">拖动下方线位条移动坏位带；琥珀框=当前带，红底=实际已翻位</span>
        </div>

        <div className="row" style={{ marginBottom: 10 }}>
          <label className="bh-field">
            检视帧
            <select aria-label="选择检视帧" value={selectedNo} onChange={(e) => setSelectedNo(Number(e.target.value))}>
              {engine.frames.map((f) => (
                <option key={f.frameNo} value={f.frameNo}>
                  帧 #{f.frameNo}（D{f.depth}，{f.header.realCount} 真/{f.depth - f.header.realCount} 填，{f.status}）
                </option>
              ))}
              {!engine.frames.some((f) => f.frameNo === selectedNo) && (
                <option value={selectedNo}>帧 #{selectedNo}（规划预览，尚未开始收集）</option>
              )}
            </select>
          </label>
          <button className="small" onClick={() => setSelectedNo((n) => Math.max(0, n - 1))}>← 上一帧</button>
          <button className="small" onClick={() => setSelectedNo((n) => n + 1)}>下一帧 →</button>
          <label className="bh-field">
            带长（连续线位）
            <select aria-label="坏位带长度" value={bandLength} onChange={(e) => changeBandLength(Number(e.target.value))}>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{n} 位{ n === 2 ? '（题面保证 ≤2）' : ''}</option>)}
            </select>
          </label>
          <button className="small" onClick={placeCrossBand}>跨列跨帧两位突发</button>
          <button className="small danger" onClick={clearBand}>清除坏位带</button>
        </div>

        <h3>线位序列（按发送列序：q = 列×D + 行；数字为 1 起始线位，角标 r 为码字行）</h3>
        <div className="bh-strip-scroll">
          <BurstLineStrip frame={displayFrame} band={band} bandLength={bandLength} onBandChange={changeBand} />
        </div>

        <h3>交织行列图（D 行码字 × 8 个码位；格内左上为线位号）</h3>
        <InterleaveGrid frame={displayFrame} band={band} />

        {bandAnalysis && bandAnalysis.hits.length > 0 && (
          <>
            <h3>坏位带映射：线位 → 列 / 行 / 码字 / 码位（信道侧推演，译码器只拿到逆置换后的字）</h3>
            <table className="data">
              <thead>
                <tr><th>线位</th><th>列(码位)</th><th>行(码字)</th><th>真实/填充</th><th>发送位</th><th>翻转后接收位</th></tr>
              </thead>
              <tbody>
                {bandAnalysis.hits.map((h) => (
                  <tr key={h.q} className={h.isPadding ? 'bh-pad-row' : ''}>
                    <td className="mono">{h.linePos}（q={h.q}）</td>
                    <td>第 {h.col + 1} 位</td>
                    <td>码字 #{h.row + 1}</td>
                    <td>{h.isPadding ? '填充零字' : '真实码字'}</td>
                    <td className="mono">{h.sentBit}</td>
                    <td className="mono" style={{ color: 'var(--danger)', fontWeight: 700 }}>{h.recvBit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>该带逐字半径 1 综合译码（即时推演）</h3>
            <table className="data">
              <thead>
                <tr><th>码字行</th><th>落到的线位</th><th>接收字 r</th><th>综合 s(4位)</th><th>判定</th><th>恢复 m′</th><th>信道侧核对</th></tr>
              </thead>
              <tbody>
                {bandAnalysis.words.map((w) => (
                  <tr key={w.row} className={w.isPadding ? 'bh-pad-row' : ''}>
                    <td>#{w.row + 1}{w.isPadding ? '（填充）' : ''}</td>
                    <td className="mono">{w.errorLineQs.length ? w.errorLineQs.map((q) => q + 1).join(',') : '无翻位'}</td>
                    <td className="mono">{toBits(w.receivedWord, 8)}</td>
                    <td className="mono">{toBits(w.decode.syndrome, 4)}</td>
                    <td style={{ fontSize: 12 }}>{VERDICT_LABEL[w.decode.verdict]}</td>
                    <td className="mono">{w.recoveredMessage === null ? '—' : toBits(w.recoveredMessage, 4)}</td>
                    <td>{w.correct === null ? <span className="muted">填充/未比对</span> : w.correct ? <span className="tag ok">恢复正确</span> : <span className="tag err">未能恢复（超保护）</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        <h3>接收侧按帧头逆置换后的实际译码结果（引擎运行到该帧发完后产生）</h3>
        <WordDecodeTable views={liveFrame?.decodeViews ?? null} />
        {!liveFrame && <p className="muted" style={{ fontSize: 12 }}>当前是 tick 0 规划预览；点「运行/单步」后，引擎真实帧的逐字综合与恢复会出现在这里。</p>}
      </div>

      {/* ===== 流水线状态与指标 ===== */}
      <div className="grid2">
        <div className="panel">
          <h2>流水线状态与计时指标</h2>
          <dl className="kv">
            <dt>当前虚拟 tick</dt><dd>{engine.tick}</dd>
            <dt>实验状态</dt><dd>{engine.finished ? '已完成' : playing ? '自动运行中' : engine.tick > 0 ? '已暂停（状态保留）' : '空缓冲起步'}</dd>
            <dt>首码字齐备 tick</dt><dd>{engine.firstWordCompleteTick ?? '—'}（首帧第 {7 * (engine.frames[0]?.depth ?? 4) + 1} 线位，D={engine.frames[0]?.depth ?? engine.requestedDepth}）</dd>
            <dt>首条消息恢复 tick</dt><dd>{engine.firstMessageRecoveredTick ?? '—'}（首帧整帧收齐并完成半径1译码）</dd>
            <dt>源游标</dt><dd>{engine.srcBitPos} / {engine.sourceBitsTotal} 编码位（{Math.floor(engine.srcBitPos / 8)} / {engine.sourceCodewords.length} 码字）</dd>
            <dt>线端活跃 tick</dt><dd>{engine.lineActiveTicks}（= 已发载荷位）</dd>
            <dt>空线 tick（流水线等待）</dt><dd>{engine.emptyLineTicks}</dd>
            <dt>线端暂停 tick</dt><dd>{engine.linePausedTicks}</dd>
            <dt>背压 tick</dt><dd>{engine.backpressureTicks}{engine.firstBackpressureTick !== null ? `（首次 tick ${engine.firstBackpressureTick}）` : ''}</dd>
            <dt>缓冲配置容量</dt><dd>{engine.bufferCapacityBits} 位（{engine.slotCount} 个整帧槽 × 32 位上限）</dd>
            <dt>峰值驻留载荷</dt><dd>{engine.peakResidentBits} 位</dd>
            <dt>线端开关</dt><dd>{lineStopped ? '已单独停线' : '正常发送'}</dd>
          </dl>
          <h3>各缓冲槽（填充 / 待发 / 在发驻留）</h3>
          <table className="data">
            <thead><tr><th>槽</th><th>容量</th><th>帧</th><th>D</th><th>状态</th><th>发送进度</th></tr></thead>
            <tbody>
              {engine.slotStates.map((s) => (
                <tr key={s.id}>
                  <td>槽{s.id + 1}</td>
                  <td className="mono">{s.capacityBits} 位</td>
                  <td className="mono">{s.frameNo === null ? '空' : `#${s.frameNo}`}</td>
                  <td>{s.depth === null ? '—' : `D${s.depth}`}</td>
                  <td>{SLOT_STATUS_LABEL[s.status] ?? s.status}</td>
                  <td className="mono">{s.sendPos}/{s.payloadBits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel">
          <h2>换 D 生效落账与 tick 轨迹</h2>
          <SwitchEventTable events={engine.switchEvents} />
          <h3>最近 tick 日志（头/矩阵计算不占时钟）</h3>
          <div className="steps" style={{ maxHeight: 300 }}>
            {engine.log.slice(-40).map((l, i) => (
              <div key={`${l.tick}-${i}`} className={`bh-log bh-log-${l.kind}`}>
                <span className="mono bh-log-t">t{l.tick}</span> {l.text}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ===== 帧列表（点尾帧区分填充） ===== */}
      <div className="panel">
        <h2>帧列表（点击行/检视按钮切换线位视图；尾帧的零码字填充有专门标记，不计消息长度）</h2>
        {engine.frames.length === 0
          ? <p className="muted">尚未产生帧。点「运行」或「单步一 tick」：第 1 个 tick 源开始收集帧 #0 的首位并锁定 D。</p>
          : <FrameTable frames={engine.frames} selectedNo={selectedNo} onSelect={setSelectedNo} />}
      </div>

      {/* ===== 扩展码 G/H ===== */}
      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>随页扩展 8 位码的真实 G / H（新增第 8 列与第 4 校验行高亮）</h2>
          {goCodePage && <button className="small" onClick={goCodePage}>到 ① 码定义页编辑/发布此码 →</button>}
        </div>
        <p className="muted" style={{ fontSize: 12 }}>
          H 的 8 列依次为 [9,10,11,12,13,14,15,8]：前 7 列保留基础汉明例的 1..7 三位二进制并带整体校验行（高位为 1），
          第 8 列是整体偶校验列。码的最小距离为 4，可半径 1 纠错、检出 2 错；交织把 ≤2 连续线位翻转拆开后，每个真实码字至多 1 错。
        </p>
        <CodeMatrices code={BURST_CODE} />
      </div>

      {/* ===== 参考实跑核对 ===== */}
      <div className="panel">
        <h2>协议参考实跑核对（单/双缓冲两组组织，本页加载即真实执行）</h2>
        <RefCheckTable report={refReport} />
      </div>
    </div>
  );
}
