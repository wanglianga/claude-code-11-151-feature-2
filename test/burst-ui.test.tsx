import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';

const roots: Root[] = [];

function clickButton(el: HTMLElement, text: string): HTMLElement {
  const btn = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!btn) throw new Error(`找不到按钮：${text}；现有按钮：${[...el.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`);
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
  for (let i = 0; i < 20 && el.textContent?.includes('正在从 IndexedDB 载入'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  return el;
}

function setSelectByAria(el: HTMLElement, ariaLabel: string, value: string): void {
  const select = el.querySelector(`select[aria-label="${ariaLabel}"]`) as HTMLSelectElement | null;
  if (!select) throw new Error(`找不到 select：${ariaLabel}`);
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
  if (!setter) throw new Error('无法设置 select 值');
  setter.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('突发信道台 React 端到端', () => {
  afterEach(() => {
    while (roots.length) {
      const r = roots.pop();
      if (r) act(() => r.unmount());
    }
    document.body.innerHTML = '';
  });

  it('进入④页：扩展码 G/H、坏位带、参考核对表渲染，参考数字实跑一致', async () => {
    const el = await renderApp();
    await act(async () => {
      clickButton(el, '④ 突发信道台');
    });
    expect(el.textContent).toContain('突发信道台');
    expect(el.textContent).toContain('扩展 (8,4)');
    expect(el.textContent).toContain('突发坏位带与线位检视');
    expect(el.textContent).toContain('协议参考实跑核对');

    // 等参考核对 effect 跑完（runBurstReference 同步推进两组组织，结果表出现 6400）
    for (let i = 0; i < 50 && !el.textContent?.includes('6400'); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }
    const text = el.textContent ?? '';
    expect(text).toContain('6400');
    expect(text).toContain('3232');
    expect(text).toContain('容量');
    expect(text).toContain('97'); // 双缓冲 tick40 切 D2 首线位参考
    expect(text).toContain('15'); // D2 首字齐备线位
  });

  it('单步推进 tick、运行中换 D 立即预告生效帧，跑到结束消息无丢重', async () => {
    const el = await renderApp();
    await act(async () => {
      clickButton(el, '④ 突发信道台');
    });
    // 初始默认场景：8 码字 D2 + 帧首两位带（双缓冲）
    const pill = (): string => [...el.querySelectorAll('.pill')].map((p) => p.textContent ?? '').find((t) => t.includes('tick')) ?? '';
    expect(pill()).toContain('tick 0');

    await act(async () => { clickButton(el, '单步一 tick'); });
    await act(async () => { clickButton(el, '单步一 tick'); });
    await act(async () => { clickButton(el, '单步一 tick'); });
    expect(pill()).toContain('tick 3');

    // tick3 时请求 D4：立即预告下一帧 #1、从第 3 条原消息起（帧0 已承诺 2 条 D2）
    await act(async () => { clickButton(el, '切换到 D=4'); });
    expect(el.textContent).toContain('换 D → D4');
    expect(el.textContent).toContain('帧号 #1');
    expect(el.textContent).toContain('第 3 条原消息');

    // 线端单独停止开关可切换
    await act(async () => { clickButton(el, '单独停线端'); });
    expect(el.textContent).toContain('恢复线端发送');
    expect(el.textContent).toContain('已单独停线');
    await act(async () => { clickButton(el, '恢复线端发送'); });

    // 跑到结束：排队的 D4 命令在第 4 tick 开头处理；默认两位带被交织拆开，8 条消息全恢复
    await act(async () => { clickButton(el, '跑到结束'); });
    expect(el.textContent).toContain('消息核对通过');
    expect(el.textContent).toContain('8 条真实消息全部按序恢复');
    // 换 D 事件表落账
    expect(el.textContent).toContain('D4');
  });

  it('切换到 tick40 切 D2 参考脚本并跑完：双缓冲生效帧 #2、第 9 码字、核对通过', async () => {
    const el = await renderApp();
    await act(async () => {
      clickButton(el, '④ 突发信道台');
    });
    await act(async () => {
      setSelectByAria(el, '选择场景', 'switch64');
    });
    // 切场景后页面应立即给出本组织（默认双缓冲）的协议预期
    expect(el.textContent).toContain('首线位');
    expect(el.textContent).toContain('tick 97');

    await act(async () => { clickButton(el, '跑到结束'); });
    const text = el.textContent ?? '';
    expect(text).toContain('消息核对通过');
    expect(text).toContain('64 条真实消息全部按序恢复');
    // 生效事件表：帧 #2、第 9 条、首线位 tick 97
    expect(text).toContain('#2');
    expect(text).toContain('第 9 条');
  });

  it('空消息流场景跑完：核对为空且通过，帧头 realCount=0 可见', async () => {
    const el = await renderApp();
    await act(async () => {
      clickButton(el, '④ 突发信道台');
    });
    await act(async () => {
      setSelectByAria(el, '选择场景', 'empty');
    });
    await act(async () => { clickButton(el, '跑到结束'); });
    expect(el.textContent).toContain('消息核对通过');
    expect(el.textContent).toContain('0 条真实消息全部按序恢复');
    expect(el.textContent).toContain('0 真 / 4 填');
  });
});
