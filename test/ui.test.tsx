import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';

const roots: Root[] = [];

function click(el: HTMLElement, text: string): HTMLElement {
  const btn = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!btn) throw new Error(`找不到按钮：${text}`);
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return btn;
}

async function renderApp(): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push(root);
  await act(async () => {
    root.render(<App />);
  });
  // 等待 IndexedDB 异步载入完成（载入提示消失）
  for (let i = 0; i < 20 && el.textContent?.includes('正在从 IndexedDB 载入'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  return el;
}

describe('App 端到端冒烟', () => {
  afterEach(() => {
    while (roots.length) {
      const r = roots.pop();
      if (r) act(() => r.unmount());
    }
    document.body.innerHTML = '';
  });

  it('发布汉明例 → 实验台翻第 5 位 → 看到综合 101 与唯一定位', async () => {
    const el = await renderApp();
    expect(el.textContent).toContain('二元线性码通信实验台');
    expect(el.textContent).toContain('生成矩阵 G');

    // 发布默认汉明草稿
    await act(async () => {
      click(el, '发布码定义');
    });
    expect(el.textContent).toContain('已发布新码');

    // 进入实验台
    await act(async () => {
      click(el, '② 通信实验台');
    });
    expect(el.textContent).toContain('信道侧');
    expect(el.textContent).toContain('译码器侧');

    // 点击接收字行的第 5 个号位（下标 4）；前 k 个可点击单元属于消息行
    const flipCells = el.querySelectorAll('g.bit-cell.flip');
    expect(flipCells.length).toBeGreaterThanOrEqual(11); // k + n
    await act(async () => {
      flipCells[4 + 4].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(el.textContent).toContain('真实重量 = 1');

    // 默认枚举引擎、t=1，开始译码
    await act(async () => {
      click(el, '开始译码');
    });
    expect(el.textContent).toContain('101');
    expect(el.textContent).toContain('唯一最小重量候选');

    // Tanner 图：点综合位 s1，应高亮并给出校验式方程
    const syndNodes = el.querySelectorAll('g.synd-node');
    expect(syndNodes.length).toBe(3);
    await act(async () => {
      syndNodes[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(el.textContent).toContain('校验式 s1');

    // 候选面板默认展示反求过程
    expect(el.textContent).toContain('由 G 反求消息');
    expect(el.textContent).toContain('回代验证');

    // 保存信道记录（等待 IndexedDB 写入与列表刷新）
    await act(async () => {
      click(el, '保存本次信道操作到 IndexedDB');
    });
    for (let i = 0; i < 20 && !el.textContent?.includes('载入（含码定义快照）'); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    }
    expect(el.textContent).toContain('载入（含码定义快照）');
  });

  it('批量页可跑 1000 字并给出三类代价', async () => {
    const el = await renderApp();
    await act(async () => {
      click(el, '发布码定义');
    });
    await act(async () => {
      click(el, '③ 批量实验');
    });
    // 默认 20000 字、索引引擎；直接运行（jsdom 下仍可在时限内完成）
    await act(async () => {
      click(el, '开始批量译码');
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(el.textContent).toContain('候选检查（综合计算）总数');
    expect(el.textContent).toContain('索引字节');
    expect(el.textContent).toContain('判定分布');
  });
});
