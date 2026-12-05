import { useRef } from 'react';
import { bit, toBits } from '../lib/gf2';
import {
  bandHitsFrame,
  lineToRowCol,
  REFERENCE_EXPECTED,
  rowColToQ,
  type BurstBandSpec,
  type BurstReferenceReport,
  type Depth,
  type FrameState,
  type DepthSwitchEvent
} from '../lib/burst';
import type { CodeDef, DecodeResult } from '../lib/types';

const ROW_HUES = ['#5b9dff', '#7ee0c3', '#f0b35e', '#c792ea'];

export const VERDICT_LABEL: Record<DecodeResult['verdict'], string> = {
  'zero-syndrome': '综合为零（零错/零字）',
  unique: '半径 1 唯一纠正',
  ambiguous: '同层多候选（歧义）',
  'not-found': '半径 1 内未找到（超出交织保护）'
};

/** 取某线位单元当前应显示的位与来源（接收位优先，其次定稿码字，再次收集位）。 */
export function frameCellBit(frame: FrameState, q: number): { value: 0 | 1 | null; source: 'recv' | 'codeword' | 'collected' | 'none' } {
  const { col, row } = lineToRowCol(frame.depth, q);
  const recv = frame.recvLine[q];
  if (recv !== null && recv !== undefined) return { value: recv, source: 'recv' };
  if (frame.collectCompleteTick !== null) return { value: bit(frame.codewords[row] ?? 0, col) as 0 | 1, source: 'codeword' };
  const collected = frame.collectedBits[row * 8 + col];
  if (collected === 0 || collected === 1) return { value: collected as 0 | 1, source: 'collected' };
  return { value: null, source: 'none' };
}

/* ================= G / H 矩阵（实际加入扩展校验） ================= */

export function CodeMatrices({ code }: { code: CodeDef }): JSX.Element {
  return (
    <div className="bh-matrices">
      <div>
        <h3>生成矩阵 G（{code.k}×{code.n}，末列 = 前 7 位异或）</h3>
        <table className="bh-matrix">
          <thead>
            <tr>
              <th></th>
              {Array.from({ length: code.n }, (_, j) => (
                <th key={j} className={j === 7 ? 'bh-new-col-head' : ''}>{j + 1}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {code.gRows.map((row, i) => (
              <tr key={i}>
                <th className="bh-row-head">g{i + 1}</th>
                {Array.from({ length: code.n }, (_, j) => {
                  const v = bit(row, j);
                  return (
                    <td key={j} className={`${v === 1 ? 'bh-v1' : 'bh-v0'}${j === 7 ? ' bh-new-col' : ''}`}>
                      {v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <h3>校验矩阵 H（{code.n - code.k}×{code.n}，末行为整体偶校验）</h3>
        <table className="bh-matrix">
          <thead>
            <tr>
              <th></th>
              {Array.from({ length: code.n }, (_, j) => (
                <th key={j} className={j === 7 ? 'bh-new-col-head' : ''}>{j + 1}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {code.hRows.map((row, i) => (
              <tr key={i} className={i === code.hRows.length - 1 ? 'bh-new-row' : ''}>
                <th className="bh-row-head">s{i + 1}</th>
                {Array.from({ length: code.n }, (_, j) => {
                  const v = bit(row, j);
                  return (
                    <td key={j} className={`${v === 1 ? 'bh-v1' : 'bh-v0'}${j === 7 ? ' bh-new-col' : ''}`}>
                      {v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ================= 可拖动坏位带：线位序列条 ================= */

interface StripProps {
  frame: FrameState;
  band: BurstBandSpec | null;
  bandLength: number;
  onBandChange: (b: BurstBandSpec) => void;
}

export function BurstLineStrip({ frame, band, bandLength, onBandChange }: StripProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef(false);
  const payload = frame.payloadBits;
  const flippedSet = new Set(frame.flippedQ);
  const bandTouches =
    band !== null &&
    (band.frameNo === frame.frameNo || (band.crossFrame === true && band.frameNo + 1 === frame.frameNo));

  const moveToQ = (q: number): void => {
    onBandChange({ frameNo: frame.frameNo, start: q, length: bandLength, crossFrame: false });
  };

  const qFromPointer = (clientX: number, clientY: number): number | null => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const cell = el?.closest?.('[data-q]') as HTMLElement | null;
    if (!cell || !containerRef.current?.contains(cell)) return null;
    const q = Number(cell.dataset.q);
    return Number.isInteger(q) ? q : null;
  };

  return (
    <div
      ref={containerRef}
      className="bls-strip"
      role="slider"
      aria-label={`帧 #${frame.frameNo} 的线位坏位带，可拖动`}
      onPointerDown={(e) => {
        const q = qFromPointer(e.clientX, e.clientY);
        if (q === null) return;
        dragRef.current = true;
        containerRef.current?.setPointerCapture?.(e.pointerId);
        moveToQ(q);
      }}
      onPointerMove={(e) => {
        if (!dragRef.current) return;
        const q = qFromPointer(e.clientX, e.clientY);
        if (q !== null) moveToQ(q);
      }}
      onPointerUp={() => { dragRef.current = false; }}
      onPointerCancel={() => { dragRef.current = false; }}
    >
      {Array.from({ length: payload }, (_, q) => {
        const { row } = lineToRowCol(frame.depth, q);
        const cell = frameCellBit(frame, q);
        const isFlipped = flippedSet.has(q);
        const inBand = bandTouches && bandHitsFrame(band, frame.frameNo, frame.depth, q);
        const isPadRow = row >= frame.header.realCount;
        const classes = [
          'bls-cell',
          cell.source === 'recv' ? 'bls-recv' : cell.source === 'none' ? 'bls-pending' : 'bls-planned',
          isFlipped ? 'bls-flip' : '',
          inBand ? 'bls-band' : '',
          isPadRow ? 'bls-padrow' : ''
        ].join(' ');
        return (
          <div
            key={q}
            data-q={q}
            className={classes}
            style={{ borderTopColor: ROW_HUES[row % ROW_HUES.length] }}
            title={`线位 ${q + 1} → 列 ${lineToRowCol(frame.depth, q).col + 1} / 码字行 ${row + 1}${isPadRow ? '（填充）' : ''}`}
          >
            <span className="bls-pos">{q + 1}</span>
            <span className="bls-val">{cell.value === null ? '·' : cell.value}</span>
            <span className="bls-row" style={{ color: ROW_HUES[row % ROW_HUES.length] }}>r{row + 1}</span>
          </div>
        );
      })}
    </div>
  );
}

/* ================= D 行 × 8 列交织网格（行列对照） ================= */

interface GridProps {
  frame: FrameState;
  band: BurstBandSpec | null;
}

export function InterleaveGrid({ frame, band }: GridProps): JSX.Element {
  const flippedSet = new Set(frame.flippedQ);
  const bandTouches =
    band !== null &&
    (band.frameNo === frame.frameNo || (band.crossFrame === true && band.frameNo + 1 === frame.frameNo));
  return (
    <div className="big-grid-wrap">
      <div
        className="big-grid"
        style={{ gridTemplateColumns: `92px repeat(8, minmax(0, 1fr))` }}
      >
        <div className="bg-corner">行＼列</div>
        {Array.from({ length: 8 }, (_, c) => (
          <div key={`h${c}`} className="bg-colhead">位{c + 1}</div>
        ))}
        {Array.from({ length: frame.depth }, (_, r) => {
          const isPad = r >= frame.header.realCount;
          return (
            <GridRow key={r} r={r} frame={frame} band={band} bandTouches={bandTouches} flippedSet={flippedSet} isPad={isPad} />
          );
        })}
      </div>
    </div>
  );
}

function GridRow({
  r, frame, band, bandTouches, flippedSet, isPad
}: {
  r: number;
  frame: FrameState;
  band: BurstBandSpec | null;
  bandTouches: boolean;
  flippedSet: Set<number>;
  isPad: boolean;
}): JSX.Element {
  return (
    <>
      <div className={`bg-rowhead${isPad ? ' bg-pad' : ''}`}>
        码字 #{r + 1}
        <div className="bg-rowsub">{isPad ? '零填充' : `真实 m${r + 1}`}</div>
      </div>
      {Array.from({ length: 8 }, (_, c) => {
        const q = rowColToQ(frame.depth as Depth, c, r);
        const cell = frameCellBit(frame, q);
        const isFlipped = flippedSet.has(q);
        const inBand = bandTouches && band !== null && bandHitsFrame(band, frame.frameNo, frame.depth, q);
        return (
          <div
            key={c}
            className={`bg-cell${isFlipped ? ' bg-flip' : ''}${inBand ? ' bg-band' : ''}${cell.source === 'none' ? ' bg-none' : ''}`}
            title={`线位 ${q + 1}：第 ${r + 1} 码字第 ${c + 1} 位`}
          >
            <span className="bg-q">线{q + 1}</span>
            <span className="bg-bit">{cell.value === null ? '·' : cell.value}</span>
          </div>
        );
      })}
    </>
  );
}

/* ================= 协议参考实跑核对表 ================= */

function PassTag({ ok }: { ok: boolean }): JSX.Element {
  return <span className={`tag ${ok ? 'ok' : 'err'}`}>{ok ? '一致 ✓' : '不一致 ✗'}</span>;
}

export function RefCheckTable({ report }: { report: BurstReferenceReport | null }): JSX.Element {
  if (!report) return <p className="muted">正在按协议实跑两组内部组织的参考场景…</p>;
  const rows: Array<{ label: string; actual: number; expected: number; unit: string }> = [
    { label: '400 码字 D4 · 单缓冲总 tick', actual: report.perf400.single.ticks, expected: REFERENCE_EXPECTED.perf400.single.ticks, unit: 'tick' },
    { label: '400 码字 D4 · 单缓冲载荷容量', actual: report.perf400.single.capacityBits, expected: REFERENCE_EXPECTED.perf400.single.capacityBits, unit: '位' },
    { label: '400 码字 D4 · 双缓冲总 tick', actual: report.perf400.double.ticks, expected: REFERENCE_EXPECTED.perf400.double.ticks, unit: 'tick' },
    { label: '400 码字 D4 · 双缓冲载荷容量', actual: report.perf400.double.capacityBits, expected: REFERENCE_EXPECTED.perf400.double.capacityBits, unit: '位' },
    { label: 'tick40 切 D2 · 单缓冲生效帧号', actual: report.switch64.single.effectFrameNo, expected: REFERENCE_EXPECTED.switch64.single.effectFrameNo, unit: '帧(0基)' },
    { label: 'tick40 切 D2 · 单缓冲起始码字', actual: report.switch64.single.firstCw1Based, expected: REFERENCE_EXPECTED.switch64.single.firstCw1Based, unit: '条(1基)' },
    { label: 'tick40 切 D2 · 单缓冲首线位 tick', actual: report.switch64.single.firstLineTick, expected: REFERENCE_EXPECTED.switch64.single.firstLineTick, unit: 'tick' },
    { label: 'tick40 切 D2 · 双缓冲生效帧号', actual: report.switch64.double.effectFrameNo, expected: REFERENCE_EXPECTED.switch64.double.effectFrameNo, unit: '帧(0基)' },
    { label: 'tick40 切 D2 · 双缓冲起始码字', actual: report.switch64.double.firstCw1Based, expected: REFERENCE_EXPECTED.switch64.double.firstCw1Based, unit: '条(1基)' },
    { label: 'tick40 切 D2 · 双缓冲首线位 tick', actual: report.switch64.double.firstLineTick, expected: REFERENCE_EXPECTED.switch64.double.firstLineTick, unit: 'tick' },
    { label: 'D2 首码字末位齐备线位', actual: report.geometry.d2FirstWordCompletePos, expected: REFERENCE_EXPECTED.geometry.d2FirstWordCompletePos, unit: '线位' },
    { label: 'D4 首码字末位齐备线位', actual: report.geometry.d4FirstWordCompletePos, expected: REFERENCE_EXPECTED.geometry.d4FirstWordCompletePos, unit: '线位' }
  ];
  const allPass = rows.every((r) => r.actual === r.expected);
  return (
    <div>
      <p className="row" style={{ gap: 8 }}>
        <strong>实跑核对：</strong>
        <PassTag ok={allPass} />
        <span className="muted" style={{ fontSize: 12 }}>
          两组组织均在本页加载时由 <span className="mono">BurstEngine</span> 完整推进；单/双缓冲是两种内部交接实现，本页只用所选组织跑实验，参考表同时核对两者。
        </span>
      </p>
      <div className="scroll" style={{ maxHeight: 260 }}>
        <table className="data">
          <thead>
            <tr><th className="left">参考锚点</th><th>实跑</th><th>题给</th><th>单位</th><th>结果</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="left">{r.label}</td>
                <td className="mono">{r.actual}</td>
                <td className="mono muted">{r.expected}</td>
                <td>{r.unit}</td>
                <td><PassTag ok={r.actual === r.expected} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ================= 帧列表 ================= */

interface FrameTableProps {
  frames: FrameState[];
  selectedNo: number;
  onSelect: (no: number) => void;
}

const STATUS_LABEL: Record<FrameState['status'], string> = {
  collecting: '收集中',
  ready: '待发（下一tick）',
  sending: '发送中',
  sent: '已发完/已译码'
};

export function FrameTable({ frames, selectedNo, onSelect }: FrameTableProps): JSX.Element {
  return (
    <div className="scroll" style={{ maxHeight: 300 }}>
      <table className="data">
        <thead>
          <tr>
            <th>帧号</th><th>D</th><th>真实/填充</th><th>锁D tick</th><th>收满 tick</th>
            <th>首线位</th><th>发完 tick</th><th className="left">译码</th><th></th>
          </tr>
        </thead>
        <tbody>
          {frames.map((f) => {
            const realViews = f.decodeViews?.filter((v) => !v.isPadding) ?? [];
            const allOk = realViews.length > 0 && realViews.every((v) => v.correct === true);
            const hasFail = realViews.some((v) => v.correct === false);
            return (
              <tr
                key={f.frameNo}
                className={f.frameNo === selectedNo ? 'bh-row-sel' : ''}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelect(f.frameNo)}
              >
                <td className="mono">#{f.frameNo}</td>
                <td>D{f.depth}</td>
                <td>{f.header.realCount} 真 / {f.depth - f.header.realCount} 填</td>
                <td className="mono">{f.lockTick}</td>
                <td className="mono">{f.collectCompleteTick ?? '—'}</td>
                <td className="mono">{f.firstLineTick ?? '—'}</td>
                <td className="mono">{f.lastLineTick ?? '—'}</td>
                <td className="left">
                  {!f.decodeViews ? <span className="muted">{STATUS_LABEL[f.status]}</span>
                    : allOk ? <span className="tag ok">{realViews.length} 字全恢复</span>
                    : hasFail ? <span className="tag err">有未恢复字</span>
                    : <span className="tag warn">空帧/无推荐</span>}
                  {f.header.realCount < f.depth && <span className="tag info" style={{ marginLeft: 6 }}>尾帧含填充，点我区分</span>}
                </td>
                <td><button className="small" onClick={(e) => { e.stopPropagation(); onSelect(f.frameNo); }}>检视</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ================= 换 D 生效事件表 ================= */

export function SwitchEventTable({ events }: { events: DepthSwitchEvent[] }): JSX.Element {
  if (events.length === 0) return <p className="muted" style={{ fontSize: 12 }}>暂无换 D 生效事件（脚本命令或运行中点击 D2/D4 后，新帧开始收集首位时在此落账）。</p>;
  return (
    <table className="data">
      <thead>
        <tr><th>命令 tick</th><th>目标 D</th><th>生效帧号</th><th>锁D tick</th><th>起始码字</th><th>首线位 tick</th></tr>
      </thead>
      <tbody>
        {events.map((ev, i) => (
          <tr key={i}>
            <td className="mono">{ev.commandTick}</td>
            <td>D{ev.requestedDepth}</td>
            <td className="mono">#{ev.effectFrameNo}</td>
            <td className="mono">{ev.effectLockTick}</td>
            <td className="mono">第 {ev.firstCw1Based} 条</td>
            <td className="mono">{ev.firstLineTick ?? '待发'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 译码视图小表（综合/判定/恢复消息）。 */
export function WordDecodeTable({
  views,
  showTrue = true
}: {
  views: FrameState['decodeViews'];
  showTrue?: boolean;
}): JSX.Element {
  if (!views) return <p className="muted" style={{ fontSize: 12 }}>该帧尚未整帧发完，译码在收齐逆置换后的 8 位字后进行（矩阵计算不占 tick）。</p>;
  return (
    <table className="data">
      <thead>
        <tr>
          <th>码字行</th><th>接收字 r(8位)</th><th>综合 s</th><th>判定</th><th>纠正掩码</th><th>译码消息 m′</th>
          {showTrue && <th>真实 m</th>}<th>核对</th>
        </tr>
      </thead>
      <tbody>
        {views.map((v) => (
          <tr key={v.row} className={v.isPadding ? 'bh-pad-row' : ''}>
            <td>#{v.row + 1}{v.isPadding ? '（填充）' : ''}</td>
            <td className="mono">{toBits(v.receivedWord, 8)}</td>
            <td className="mono">{toBits(v.decode.syndrome, 4)}（{v.decode.syndrome}）</td>
            <td style={{ fontSize: 12 }}>{VERDICT_LABEL[v.decode.verdict]}</td>
            <td className="mono">{v.decode.candidates[0] ? toBits(v.decode.candidates[0].mask, 8) : '—'}</td>
            <td className="mono">{v.recoveredMessage === null ? '—' : toBits(v.recoveredMessage, 4)}</td>
            {showTrue && <td className="mono">{v.trueMessage === null ? '填充零字' : toBits(v.trueMessage, 4)}</td>}
            <td>
              {v.correct === null ? <span className="muted">—</span>
                : v.correct ? <span className="tag ok">一致</span>
                : <span className="tag err">不符</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
