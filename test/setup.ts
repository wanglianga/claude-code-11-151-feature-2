import 'fake-indexeddb/auto';

// React 18 act() 环境标记（vitest jsdom 下需要显式声明）
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
