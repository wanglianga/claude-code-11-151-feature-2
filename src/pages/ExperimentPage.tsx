import { useEffect, useMemo, useRef, useState } from 'react';
import { BitRow } from '../components/BitRow';
import { TannerGraph } from '../components/TannerGraph';
import { CandidatePanel } from '../components/CandidatePanel';
import { encode, uid } from '../lib/code';
import { flip, toBits, weight } from '../lib/gf2';
import { decode, SyndromeIndex } from '../lib/decode';
import { Rng } from '../lib/rng';
import { storage } from '../lib/storage';
import type { ChannelRecord, CodeDef, DecodeResult } from '../lib/types';

interface ExperimentPageProps {
  codes: CodeDef[];
  selected: CodeDef | null;
  onSelect: (id: string) => void;
}

const VERDICT_TEXT: Record<DecodeResult['verdict'], string> = {
  'zero-syndrome': '综合为零：接收字本身即码字（零掩码候选）',
  unique: '唯一最小重量候选：在该模型下给出推荐（不是“真相保证”）',
  ambiguous: '歧义：最小重量层存在多个候选，不得自动宣布原消息',
  'not-found': '半径内未找到：没有综合匹配的错误掩码'
};

export function ExperimentPage({ codes, selected, onSelect }: ExperimentPageProps): JSX.Element {
  const [message, setMessage] = useState(0b1011);
  const [flips, setFlips] = useState<number[]>([]);
  const [t, setT] = useState(1);
  const [engine, setEngine] = useState<'index' | 'enumerate'>('enumerate');
  const [index, setIndex] = useState<SyndromeIndex | null>(null);
  const [building, setBuilding] = useState(false);
  const [result, setResult] = useState<DecodeResult | null>(null);
  const [records, setRecords] = useState<ChannelRecord[]>([]);
  const [activeCode, setActiveCode] = useState<CodeDef | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);
  const rngRef = useRef(new Rng((Date.now() >>> 0) || 1));

  // 切换/发布变化时重置译码侧索引与结果
  useEffect(() => {
    setIndex(null);
    setResult(null);
    setActiveCode(selected);
    setSnapshotNotice(null);
  }, [selected]);

  useEffect(() => {
    if (selected) void storage.listChannels(selected.id).then(setRecords);
  }, [selected]);

  const code = activeCode ?? selected;

  const channel = useMemo(() => {
    if (!code) return null;
    const m = message & ((1 << code.k) - 1);
    const c = encode(code, m);
    let e = 0;
    for (const p of flips) e |= 1 << p;
    const r = (c ^ e) >>> 0;
    return { m, c, e, r };
  }, [code, message, flips]);

  if (!code || !channel) {
    return (
      <div className="panel">
        <h2>通信实验台</h2>
        <p className="muted">还没有已发布码定义。请先到“① 码定义与发布”发布一个码。</p>
        {codes.length > 0 && (
          <select onChange={(e) => onSelect(e.target.value)}>
            <option value="">选择码…</option>
            {codes.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.n},{c.k})</option>
            ))}
          </select>
        )}
      </div>
    );
  }

  const indexStale = index !== null && !index.matches(code);
  const flipSet = new Set(flips);

  const toggleFlip = (j: number): void => {
    setFlips((prev) => (prev.includes(j) ? prev.filter((p) => p !== j) : [...prev, j]));
    setResult(null);
  };

  const randomMessage = (): void => {
    setMessage(rngRef.current.message(code.k));
    setResult(null);
  };

  const resetChannel = (): void => {
    setFlips([]);
    setResult(null);
  };

  const buildIndex = (): void => {
    setBuilding(true);
    // 让按钮状态先渲染，再执行可能较久的构建（n=32,t=3 约数毫秒）
    setTimeout(() => {
      setIndex(new SyndromeIndex(code, t));
      setBuilding(false);
      setResult(null);
    }, 10);
  };

  const runDecode = (): void => {
    if (engine === 'index') {
      if (!index || indexStale || index.t < t) {
        setResult(null);
        return;
      }
      setResult(decode(code, channel.r, t, 'index', index));
    } else {
      setResult(decode(code, channel.r, t, 'enumerate'));
    }
  };

  const saveRecord = async (): Promise<void> => {
    const rec: ChannelRecord = {
      id: uid('ch'),
      codeId: code.id,
      codeVersion: code.version,
      snapshot: {
        n: code.n,
        k: code.k,
        gRows: code.gRows,
        hRows: code.hRows,
        version: code.version
      },
      trueMessage: channel.m,
      trueCodeword: channel.c,
      flips: [...flips],
      received: channel.r,
      createdAt: Date.now(),
      label: `m=${toBits(channel.m, code.k)}`
    };
    await storage.putChannel(rec);
    setRecords(await storage.listChannels(code.id));
  };

  const loadRecord = (rec: ChannelRecord): void => {
    const snapCode: CodeDef = {
      id: rec.codeId,
      name: `${selected?.name ?? '码'}@v${rec.codeVersion} 快照`,
      n: rec.snapshot.n,
      k: rec.snapshot.k,
      gRows: rec.snapshot.gRows,
      hRows: rec.snapshot.hRows,
      createdAt: selected?.createdAt ?? 0,
      version: rec.snapshot.version
    };
    setActiveCode(snapCode);
    setMessage(rec.trueMessage);
    setFlips([...rec.flips]);
    setResult(null);
    setIndex(null);
    setSnapshotNotice(
      rec.codeVersion === selected?.version
        ? null
        : `该记录基于 v${rec.codeVersion}，当前已发布 v${selected?.version}：译码使用记录内保存的码定义快照，不与新版本混用。`
    );
  };

  const backToLive = (): void => {
    setActiveCode(selected);
    setSnapshotNotice(null);
    setIndex(null);
    setResult(null);
  };

  const recommendation =
    result && (result.verdict === 'unique' || result.verdict === 'zero-syndrome')
      ? result.candidates[0]?.message ?? null
      : null;

  return (
    <div>
      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>
            通信实验台：{code.name} ({code.n},{code.k}) <span className="tag">v{code.version}</span>
          </h2>
          <select value={selected?.id ?? code.id} onChange={(e) => onSelect(e.target.value)}>
            {codes.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.n},{c.k}) v{c.version}</option>
            ))}
          </select>
        </div>
        {snapshotNotice && (
          <p className="tag warn" style={{ marginTop: 8 }}>
            {snapshotNotice}
            <button className="small" style={{ marginLeft: 10 }} onClick={backToLive}>
              回到当前发布版
            </button>
          </p>
        )}
      </div>

      {/* ===== 信道侧（含真实原字与翻位） ===== */}
      <div className="panel zone-channel">
        <div className="zone-title">
          📡 信道侧 <span className="tag warn">真实消息与翻位仅在此处可见，译码器收不到</span>
        </div>
        <h3>1. 选择真实消息 m（点击位翻转，长度 k={code.k}）</h3>
        <BitRow value={channel.m} n={code.k} label="m" onFlip={(j) => { setMessage(flip(message, j)); setResult(null); }} />
        <div style={{ margin: '8px 0' }}>
          <button className="small" onClick={randomMessage}>随机消息</button>
        </div>
        <h3>2. 编码 c = m·G（不假定前 k 位是消息）</h3>
        <BitRow value={channel.c} n={code.n} label="c=mG" />
        <h3>3. 逐位信道翻转（点击 c 的位添加/撤销翻转，红框为已翻位）</h3>
        <BitRow value={channel.r} n={code.n} label="r=c⊕e" onFlip={toggleFlip} flipMarkers={flipSet} />
        <div className="row" style={{ marginTop: 8 }}>
          <button className="small" onClick={resetChannel}>清除全部翻转</button>
          <button className="small" onClick={saveRecord}>保存本次信道操作到 IndexedDB</button>
          <span className="muted">
            当前错误掩码 e = <span className="mono">{toBits(channel.e, code.n)}</span>，真实重量 = {weight(channel.e)}
          </span>
        </div>
      </div>

      {/* ===== 译码器侧 ===== */}
      <div className="panel zone-decoder">
        <div className="zone-title">
          🧮 译码器侧 <span className="tag info">输入只有接收字 r 与码定义 G、H</span>
        </div>
        <div className="row">
          <label>
            译码半径 t
            <select value={t} onChange={(e) => { setT(Number(e.target.value)); setResult(null); }} style={{ marginLeft: 6 }}>
              {[0, 1, 2, 3].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label>
            引擎
            <select value={engine} onChange={(e) => { setEngine(e.target.value as 'index' | 'enumerate'); setResult(null); }} style={{ marginLeft: 6 }}>
              <option value="enumerate">逐字按重量枚举（立即试字，重复算综合）</option>
              <option value="index">预建错误综合索引（发布期组合，逐字查表）</option>
            </select>
          </label>
          {engine === 'index' && (
            <>
              <button className="small primary" onClick={buildIndex} disabled={building || (!indexStale && index !== null && index.t >= t)}>
                {building ? '构建中…' : indexStale ? '旧表已失效，重建索引' : index && index.t >= t ? '索引已建好' : `建 t=${t} 综合索引`}
              </button>
              {index && !indexStale && index.t >= t && (
                <span className="muted mono" style={{ fontSize: 12 }}>
                  {index.stats.maskCount} 掩码 · {index.stats.syndromeChecks} 次综合 · {index.stats.serializedBytes} B · {index.stats.buildMs.toFixed(2)} ms
                </span>
              )}
              {indexStale && <span className="tag err">当前索引属于旧发布版本，必须重建</span>}
            </>
          )}
          <button
            className="primary"
            onClick={runDecode}
            disabled={engine === 'index' && (!index || indexStale || index.t < t)}
          >
            开始译码
          </button>
        </div>

        <h3>接收字 r（译码器看到的全部“信号”）</h3>
        <BitRow value={channel.r} n={code.n} label="r" />

        {result && (
          <>
            <div style={{ margin: '12px 0' }}>
              <span className={`verdict ${result.verdict}`}>{VERDICT_TEXT[result.verdict]}</span>
            </div>
            <h3>
              综合 s = H·rᵀ = <span className="mono">{toBits(result.syndrome, code.n - code.k)}</span>
              （数值 {result.syndrome}）
            </h3>
            <TannerGraph code={code} received={channel.r} syndromeValue={result.syndrome} />
            <dl className="kv" style={{ marginTop: 12 }}>
              <dt>引擎</dt>
              <dd>{result.engine === 'index' ? `预建索引（该综合桶 ${result.bucketSize ?? 0} 个掩码）` : '逐字枚举'}</dd>
              <dt>候选检查（综合计算次数）</dt>
              <dd>{result.counters.syndromeChecks}</dd>
              <dt>考察掩码数</dt>
              <dd>{result.counters.masksExamined}</dd>
              <dt>搜索到达重量层</dt>
              <dd>{result.searchedUpToWeight}</dd>
              <dt>最小重量层候选数</dt>
              <dd>{result.candidates.length}</dd>
            </dl>
            <CandidatePanel code={code} received={channel.r} result={result} />

            {/* 信道侧事后核对，明确标注不属于译码器信息 */}
            <div className="panel zone-channel" style={{ marginTop: 14 }}>
              <div className="zone-title">🔍 信道侧事后核对（译码过程不使用这些信息）</div>
              {recommendation === null ? (
                <p className="muted">
                  判定为{result.verdict === 'ambiguous' ? '歧义' : '半径内未找到'}，译码器没有宣布任何消息——
                  {result.verdict === 'ambiguous' ? '请在候选列表人工辨析。' : '可增大半径或报告失败。'}
                </p>
              ) : (
                <p>
                  译码器推荐 m′ = <span className="mono">{toBits(recommendation, code.k)}</span>；
                  真实 m = <span className="mono">{toBits(channel.m, code.k)}</span>。
                  {recommendation === channel.m ? (
                    <span className="tag ok" style={{ marginLeft: 8 }}>本次一致（仅代表该半径模型下的结果）</span>
                  ) : (
                    <span className="tag err" style={{ marginLeft: 8 }}>超半径误纠正：推荐与真值不符，且译码器无法自行察觉</span>
                  )}
                </p>
              )}
            </div>
          </>
        )}
      </div>

      <div className="panel">
        <h2>已保存的逐位信道操作（IndexedDB）</h2>
        {records.length === 0 ? (
          <p className="muted">暂无记录。</p>
        ) : (
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  <th className="left">时间</th>
                  <th>版本</th>
                  <th className="left">消息</th>
                  <th className="left">翻位(号位)</th>
                  <th className="left">接收字 r</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {records.map((rec) => (
                  <tr key={rec.id}>
                    <td className="left">{new Date(rec.createdAt).toLocaleTimeString()}</td>
                    <td>v{rec.codeVersion}</td>
                    <td className="left mono">{toBits(rec.trueMessage, rec.snapshot.k)}</td>
                    <td className="left mono">{rec.flips.map((p) => p + 1).join('、') || '—'}</td>
                    <td className="left mono">{toBits(rec.received, rec.snapshot.n)}</td>
                    <td>
                      <button className="small" onClick={() => loadRecord(rec)}>载入（含码定义快照）</button>
                      <button
                        className="small danger"
                        style={{ marginLeft: 6 }}
                        onClick={async () => {
                          await storage.deleteChannel(rec.id);
                          setRecords(await storage.listChannels(code.id));
                        }}
                      >
                        删除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
