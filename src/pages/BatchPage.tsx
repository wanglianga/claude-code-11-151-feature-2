import { useEffect, useState } from 'react';
import { maskCountUpTo } from '../lib/gf2';
import { runBatch } from '../lib/batch';
import { storage } from '../lib/storage';
import type { BatchRun, CodeDef } from '../lib/types';

interface BatchPageProps {
  codes: CodeDef[];
  selected: CodeDef | null;
  onSelect: (id: string) => void;
}

const WORD_OPTIONS = [1000, 5000, 20000];

export function BatchPage({ codes, selected, onSelect }: BatchPageProps): JSX.Element {
  const [t, setT] = useState(1);
  const [wordCount, setWordCount] = useState(20000);
  const [engine, setEngine] = useState<'index' | 'enumerate'>('index');
  const [mode, setMode] = useState<'mixed' | 'fixed'>('mixed');
  const [fixedWeight, setFixedWeight] = useState(1);
  const [seed, setSeed] = useState(20261205);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [run, setRun] = useState<BatchRun | null>(null);
  const [indexBytes, setIndexBytes] = useState<number | null>(null);
  const [indexMasks, setIndexMasks] = useState<number | null>(null);
  const [history, setHistory] = useState<BatchRun[]>([]);

  useEffect(() => {
    void storage.listBatches(selected?.id).then(setHistory);
  }, [selected]);

  if (!selected) {
    return (
      <div className="panel">
        <h2>批量实验</h2>
        <p className="muted">请先在“① 码定义与发布”发布一个码定义。</p>
      </div>
    );
  }

  const start = (): void => {
    setRunning(true);
    setProgress(0);
    setRun(null);
    // 单独的宏任务：让“运行中”状态先上屏，准备与译码耗时不藏进载入
    setTimeout(() => {
      const out = runBatch(selected, {
        wordCount,
        t,
        engine,
        seed,
        errorWeight: mode === 'mixed' ? 'mixed' : fixedWeight,
        onProgress: (done) => setProgress(done)
      });
      setRun(out.run);
      setIndexBytes(out.indexStats?.serializedBytes ?? null);
      setIndexMasks(out.indexStats?.maskCount ?? null);
      void storage.putBatch(out.run).then(async () => {
        setHistory(await storage.listBatches(selected.id));
      });
      setRunning(false);
    }, 30);
  };

  return (
    <div>
      <div className="panel">
        <h2>
          批量实验：{selected.name} ({selected.n},{selected.k}) v{selected.version}
        </h2>
        <div className="row">
          <label>
            码
            <select value={selected.id} onChange={(e) => onSelect(e.target.value)} style={{ marginLeft: 6 }}>
              {codes.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.n},{c.k}) v{c.version}</option>
              ))}
            </select>
          </label>
          <label>
            半径 t
            <select value={t} onChange={(e) => setT(Number(e.target.value))} style={{ marginLeft: 6 }}>
              {[0, 1, 2, 3].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label>
            字数
            <select value={wordCount} onChange={(e) => setWordCount(Number(e.target.value))} style={{ marginLeft: 6 }}>
              {WORD_OPTIONS.map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
          </label>
          <label>
            引擎
            <select value={engine} onChange={(e) => setEngine(e.target.value as 'index' | 'enumerate')} style={{ marginLeft: 6 }}>
              <option value="index">预建综合索引</option>
              <option value="enumerate">逐字枚举</option>
            </select>
          </label>
          <label>
            注入错误
            <select value={mode} onChange={(e) => setMode(e.target.value as 'mixed' | 'fixed')} style={{ marginLeft: 6 }}>
              <option value="mixed">混合重量 0..{t + 1}（含超半径）</option>
              <option value="fixed">固定重量</option>
            </select>
          </label>
          {mode === 'fixed' && (
            <label>
              w
              <input type="number" min={0} max={selected.n} value={fixedWeight} onChange={(e) => setFixedWeight(Number(e.target.value))} style={{ width: 60, marginLeft: 6 }} />
            </label>
          )}
          <label>
            随机种子
            <input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value))} style={{ width: 110, marginLeft: 6 }} />
          </label>
          <button className="primary" onClick={start} disabled={running}>
            {running ? `运行中 ${progress}/${wordCount}…` : `开始批量译码（${wordCount} 字）`}
          </button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          理论掩码规模：n={selected.n}, t={t} 时重量不超过 t 的掩码共 {maskCountUpTo(selected.n, t)} 个
          （n=32,t=3 时为 5489）。准备工作（建索引）单独计时，不摊入逐字译码。
        </p>
      </div>

      {run && (
        <div className="panel">
          <h2>本次结果（{run.engine === 'index' ? '预建索引引擎' : '逐字枚举引擎'}）</h2>
          <table className="data">
            <tbody>
              <tr><td className="left">准备阶段（建索引）耗时</td><td>{run.prepareMs.toFixed(2)} ms</td><td className="left">索引掩码数</td><td>{indexMasks ?? '—'}</td></tr>
              <tr><td className="left">逐字译码总耗时</td><td>{run.decodeMs.toFixed(2)} ms</td><td className="left">每字平均</td><td>{(run.decodeMs / run.wordCount).toFixed(4)} ms</td></tr>
              <tr><td className="left">候选检查（综合计算）总数</td><td>{run.summary.totalSyndromeChecks.toLocaleString()}</td><td className="left">每字平均</td><td>{(run.summary.totalSyndromeChecks / run.wordCount).toFixed(2)}</td></tr>
              <tr><td className="left">考察掩码总数</td><td>{run.summary.totalMasksExamined.toLocaleString()}</td><td className="left">索引字节（紧凑口径）</td><td>{indexBytes === null ? '0（无索引）' : `${indexBytes.toLocaleString()} B`}</td></tr>
              <tr><td className="left">真实异或总数（编码+信道+修正）</td><td>{run.summary.totalTrueXors.toLocaleString()}</td><td className="left">每字平均</td><td>{(run.summary.totalTrueXors / run.wordCount).toFixed(2)}</td></tr>
            </tbody>
          </table>
          <h3>判定分布</h3>
          <div className="row">
            <span className="tag ok">综合为零 {run.summary.zeroSyndrome}</span>
            <span className="tag ok">唯一候选 {run.summary.unique}</span>
            <span className="tag warn">歧义 {run.summary.ambiguous}</span>
            <span className="tag err">半径内未找到 {run.summary.notFound}</span>
          </div>
          <h3>信道侧事后核对（译码器不接触真值）</h3>
          <div className="row">
            <span className="tag ok">推荐正确 {run.summary.correctRecommendation}</span>
            <span className="tag err">超半径误纠正 {run.summary.wrongRecommendation}</span>
            <span className="tag">歧义/未找到不产生推荐 {run.summary.ambiguous + run.summary.notFound}</span>
          </div>
          <h3>按真实错误重量分层</h3>
          <WeightBreakdown run={run} />
        </div>
      )}

      <div className="panel">
        <h2>历史批量运行（IndexedDB）</h2>
        {history.length === 0 ? (
          <p className="muted">暂无。</p>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th className="left">时间</th>
                <th>版本</th>
                <th>引擎</th>
                <th>t</th>
                <th>字数</th>
                <th>准备ms</th>
                <th>译码ms</th>
                <th>综合检查</th>
                <th>唯一</th>
                <th>歧义</th>
                <th>未找到</th>
                <th>误纠正</th>
              </tr>
            </thead>
            <tbody>
              {history.slice().reverse().map((r) => (
                <tr key={r.id}>
                  <td className="left">{new Date(r.startedAt).toLocaleString()}</td>
                  <td>v{r.codeVersion}</td>
                  <td>{r.engine}</td>
                  <td>{r.t}</td>
                  <td>{r.wordCount}</td>
                  <td>{r.prepareMs.toFixed(1)}</td>
                  <td>{r.decodeMs.toFixed(1)}</td>
                  <td>{r.summary.totalSyndromeChecks.toLocaleString()}</td>
                  <td>{r.summary.unique}</td>
                  <td>{r.summary.ambiguous}</td>
                  <td>{r.summary.notFound}</td>
                  <td>{r.summary.wrongRecommendation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function WeightBreakdown({ run }: { run: BatchRun }): JSX.Element {
  const map = new Map<number, { total: number; unique: number; ambiguous: number; notFound: number; zero: number; correct: number; wrong: number }>();
  for (const it of run.items) {
    const slot = map.get(it.trueWeight) ?? { total: 0, unique: 0, ambiguous: 0, notFound: 0, zero: 0, correct: 0, wrong: 0 };
    slot.total++;
    if (it.verdict === 'unique') slot.unique++;
    if (it.verdict === 'ambiguous') slot.ambiguous++;
    if (it.verdict === 'not-found') slot.notFound++;
    if (it.verdict === 'zero-syndrome') slot.zero++;
    if (it.recommendedEqualsTrue === true) slot.correct++;
    if (it.recommendedEqualsTrue === false) slot.wrong++;
    map.set(it.trueWeight, slot);
  }
  return (
    <table className="data">
      <thead>
        <tr>
          <th>真实重量</th><th>字数</th><th>综合为零</th><th>唯一</th><th>歧义</th><th>未找到</th><th>推荐正确</th><th>误纠正</th>
        </tr>
      </thead>
      <tbody>
        {[...map.entries()].sort((a, b) => a[0] - b[0]).map(([w, s]) => (
          <tr key={w} className={w > run.t ? 'danger' : ''}>
            <td>{w}{w > run.t ? '（超半径）' : ''}</td>
            <td>{s.total}</td>
            <td>{s.zero}</td>
            <td>{s.unique}</td>
            <td>{s.ambiguous}</td>
            <td>{s.notFound}</td>
            <td>{s.correct}</td>
            <td>{s.wrong}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
