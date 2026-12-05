import { useMemo, useState } from 'react';
import { MatrixEditor } from '../components/MatrixEditor';
import { draftFromCode, emptyDraft, publishDraft, republish, uid } from '../lib/code';
import { ambiguousDraft, extendedHamming84Draft, hamming74Draft, nonsystematicDraft } from '../lib/presets';
import { storage } from '../lib/storage';
import type { CodeDef, MatrixDraft, PublishIssue } from '../lib/types';

interface CodePageProps {
  codes: CodeDef[];
  selected: CodeDef | null;
  onSelect: (id: string) => void;
  onChanged: () => Promise<void>;
  goExperiment: () => void;
}

export function CodePage({ codes, selected, onSelect, onChanged, goExperiment }: CodePageProps): JSX.Element {
  const [draft, setDraft] = useState<MatrixDraft>(() => hamming74Draft());
  const [name, setName] = useState('我的码');
  const [issues, setIssues] = useState<PublishIssue[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const hasError = issues.some((i) => i.level === 'error');
  const dimsLabel = useMemo(() => `(${draft.n},${draft.k})`, [draft.n, draft.k]);

  const resize = (n: number, k: number): void => {
    if (n <= 0 || k <= 0 || k >= n || n > 32 || k > 16) return;
    setEditingId(null);
    setDraft(emptyDraft(n, k));
  };

  const startEdit = (code: CodeDef): void => {
    setEditingId(code.id);
    setName(code.name);
    setDraft(draftFromCode(code));
  };

  const doPublish = async (): Promise<void> => {
    try {
      if (editingId) {
        const old = codes.find((c) => c.id === editingId);
        if (!old) return;
        const next = republish(old, draft);
        await storage.putCode(next);
        setMessage(`已重新发布 v${next.version}：旧综合索引即刻失效，之后的新接收字必须按新定义建表。`);
        onSelect(next.id);
      } else {
        const code = publishDraft(draft, name || `码 ${uid()}`);
        await storage.putCode(code);
        setMessage(`已发布新码 ${code.name}（v1），可前往实验台。`);
        setEditingId(code.id);
        onSelect(code.id);
      }
      await onChanged();
    } catch (e) {
      setMessage(`发布被拒绝：${(e as Error).message}`);
    }
  };

  const remove = async (code: CodeDef): Promise<void> => {
    await storage.deleteCode(code.id);
    if (editingId === code.id) {
      setEditingId(null);
      setDraft(hamming74Draft());
    }
    await onChanged();
  };

  return (
    <div className="grid2">
      <div>
        <div className="panel">
          <h2>已发布码定义（IndexedDB）</h2>
          {codes.length === 0 && <p className="muted">暂无。编辑右侧矩阵并发布后保存于此。</p>}
          <div className="scroll">
            {codes.map((c) => (
              <div key={c.id} className={`code-item${selected?.id === c.id ? ' sel' : ''}`}>
                <button className="small" onClick={() => onSelect(c.id)}>
                  选用
                </button>
                <strong>{c.name}</strong>
                <span className="tag info">({c.n},{c.k})</span>
                <span className="tag">v{c.version}</span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {new Date(c.createdAt).toLocaleString()}
                </span>
                <button className="small" onClick={() => startEdit(c)}>
                  编辑
                </button>
                <button className="small danger" onClick={() => remove(c)}>
                  删除
                </button>
              </div>
            ))}
          </div>
          <p className="notice" style={{ marginTop: 10 }}>
            矩阵草稿不合格时，上方已发布实验仍按各自发布版本继续运行；只有正式重新发布后，新接收字才切换到新定义，且不能沿用旧综合表。
          </p>
        </div>

        <div className="panel">
          <h2>内置例程</h2>
          <div className="row">
            <button onClick={() => { setEditingId(null); setDraft(hamming74Draft()); setName('7位汉明例'); }}>
              7 位汉明例（消息在 3/5/6/7 号位）
            </button>
            <button onClick={() => { setEditingId(null); setDraft(ambiguousDraft()); setName('重复列歧义例'); }}>
              重复 H 列歧义例（仍满秩）
            </button>
            <button onClick={() => { setEditingId(null); setDraft(nonsystematicDraft()); setName('非系统G例'); }}>
              非系统 G 例 (6,3)
            </button>
            <button onClick={() => { setEditingId(null); setDraft(extendedHamming84Draft()); setName('扩展汉明 (8,4) 突发码'); }}>
              扩展 (8,4) 突发码（前7汉明+末位异或）
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <h2>
          矩阵草稿 {dimsLabel} {editingId && <span className="tag warn">编辑已发布码（重新发布将版本 +1）</span>}
        </h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <label>
            n <input type="number" min={2} max={32} value={draft.n} onChange={(e) => resize(Number(e.target.value), Math.min(draft.k, Number(e.target.value) - 1))} style={{ width: 64 }} />
          </label>
          <label>
            k <input type="number" min={1} max={16} value={draft.k} onChange={(e) => resize(draft.n, Number(e.target.value))} style={{ width: 64 }} />
          </label>
          <label>
            名称 <input value={name} onChange={(e) => setName(e.target.value)} style={{ width: 140 }} />
          </label>
          <button className="primary" disabled={hasError} onClick={() => void doPublish()}>
            {editingId ? '正式重新发布' : '发布码定义'}
          </button>
          <button onClick={goExperiment} disabled={codes.length === 0}>
            去实验台 →
          </button>
        </div>
        <MatrixEditor draft={draft} onChange={setDraft} onIssues={setIssues} />
        {message && <p className="tag ok" style={{ marginTop: 10 }}>{message}</p>}
      </div>
    </div>
  );
}
