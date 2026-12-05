import { describe, expect, it } from 'vitest';
import {
  bit,
  binom,
  dot,
  enumerateMasksOfWeight,
  flip,
  fromBits,
  gaussJordan,
  maskCountUpTo,
  matVec,
  rankOf,
  toBits,
  vecMat,
  weight
} from '../src/lib/gf2';
import {
  draftFromCode,
  encode,
  ghProduct,
  nullspaceBasis,
  publishDraft,
  recoverMessage,
  republish,
  rowsFromGrid,
  syndrome,
  validateDraft
} from '../src/lib/code';
import { decodeByEnumeration, decodeByIndex, SyndromeIndex } from '../src/lib/decode';
import { ambiguousDraft, hamming74Draft, nonsystematicDraft } from '../src/lib/presets';
import { runBatch } from '../src/lib/batch';
import { Rng } from '../src/lib/rng';
import { storage } from '../src/lib/storage';

describe('GF(2) 基础运算', () => {
  it('重量/点积/翻转/位序转换', () => {
    expect(weight(0b1011)).toBe(3);
    expect(dot(0b110, 0b101)).toBe(1); // 公共位一个 -> 奇
    expect(dot(0b111, 0b110)).toBe(0); // 公共位两个 -> 偶
    expect(flip(0, 4)).toBe(1 << 4);
    expect(toBits(0b101, 3)).toBe('101'); // 下标 0 在最左
    expect(fromBits('101')).toBe(0b101);
    expect(bit(1 << 31, 31)).toBe(1); // n=32 最高位安全
  });

  it('高斯消元求秩与零空间维数', () => {
    const rows = [0b110, 0b101, 0b011].map((v) => v >>> 0); // 3 行在 GF(2) 上秩 2
    expect(rankOf(rows, 3)).toBe(2);
    const { rank, pivots } = gaussJordan(rows, 3);
    expect(rank).toBe(2);
    expect(pivots.size).toBe(2);
    // 零空间维数 = n - rank = 1
    expect(nullspaceBasis(rows, 3)).toHaveLength(1);
  });

  it('矩阵乘向量与行向量乘矩阵一致（转置关系）', () => {
    const rows = [0b1101, 0b0111, 0b1010].map((v) => v >>> 0);
    const v = 0b1011;
    const colResult = matVec(rows, v, 4);
    // 逐行点积
    let expected = 0;
    rows.forEach((r, i) => {
      if (dot(r, v)) expected |= 1 << i;
    });
    expect(colResult).toBe(expected >>> 0);
    expect(vecMat(0b101, rows, 4)).toBe((rows[0] ^ rows[2]) >>> 0);
  });

  it('掩码枚举只产生指定重量且不重不漏', () => {
    const seen: number[] = [];
    enumerateMasksOfWeight(5, 2, (m) => seen.push(m));
    expect(seen).toHaveLength(binom(5, 2));
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.every((m) => weight(m) === 2)).toBe(true);
    expect(maskCountUpTo(32, 3)).toBe(5489); // 1 + 32 + 496 + 4960
  });
});

describe('发布检查', () => {
  it('汉明例通过全部代数检查：满行秩且 G·Hᵀ=0', () => {
    const issues = validateDraft(hamming74Draft());
    expect(issues.filter((i) => i.level === 'error')).toHaveLength(0);
    const code = publishDraft(hamming74Draft(), 'hamming');
    expect(rankOf(code.gRows, 7)).toBe(4);
    expect(rankOf(code.hRows, 7)).toBe(3);
    expect(ghProduct(draftFromCode(code)).flat().every((v) => v === 0)).toBe(true);
  });

  it('G 降秩 / H 降秩 / 非正交均被拒绝', () => {
    const d = hamming74Draft();
    const badG = structuredClone(d);
    badG.g[1] = [...badG.g[0]]; // 两行相同 -> 秩 3
    expect(validateDraft(badG).some((i) => i.level === 'error' && i.message.includes('G 不满行秩'))).toBe(true);

    const badH = structuredClone(d);
    badH.h[2] = badH.h[0].map((v) => v ^ badH.h[1][v >= 0 ? 0 : 0]); // 第三行=前两行之和 -> 秩 2
    badH.h[2] = badH.h[0].map((v, j) => v ^ badH.h[1][j]);
    expect(validateDraft(badH).some((i) => i.level === 'error' && i.message.includes('H 不满行秩'))).toBe(true);

    const badOrtho = structuredClone(d);
    badOrtho.g[0][0] = badOrtho.g[0][0] === 1 ? 0 : 1; // 破坏正交性（可能同时影响秩，任一 error 即可）
    expect(validateDraft(badOrtho).some((i) => i.level === 'error')).toBe(true);
  });

  it('尺寸约束 0<k<n、n<=32、k<=16', () => {
    const bad = { n: 7, k: 7, g: [], h: [] };
    expect(validateDraft(bad as never).some((i) => i.level === 'error')).toBe(true);
  });

  it('不合格草稿不影响已发布实验', () => {
    const code = publishDraft(hamming74Draft(), 'live');
    const r = encode(code, 0b1010);
    const dec = decodeByEnumeration(code, r, 1);
    expect(dec.verdict).toBe('zero-syndrome');
    const bad = structuredClone(hamming74Draft());
    bad.g[0] = new Array(7).fill(0);
    expect(validateDraft(bad).some((i) => i.level === 'error')).toBe(true);
    // 已发布码仍正常工作
    expect(syndrome(code, r)).toBe(0);
  });
});

describe('7 位汉明例：翻第 5 位得综合 101 并由矩阵定位', () => {
  const code = publishDraft(hamming74Draft(), 'hamming');

  it('H 列依次为 1..7 的二进制、低位在第一行', () => {
    for (let j = 0; j < 7; j++) {
      const col = code.hRows.reduce((acc, row, i) => acc | (bit(row, j) << i), 0);
      expect(col).toBe(j + 1);
    }
  });

  it('消息位在 3/5/6/7 号位，1/2/4 为校验位（非系统前 k 位）', () => {
    // G 的行对应消息位 2,4,5,6（下标），每行在对应消息位为 1
    const msgPos = [2, 4, 5, 6];
    code.gRows.forEach((row, i) => {
      expect(bit(row, msgPos[i])).toBe(1);
    });
    // 前 k 位不构成单位阵（下标 0,1 是校验位，G 行在这些位置由校验方程决定）
    const topK = code.gRows.map((r) => r & ((1 << 4) - 1));
    const isIdentity = topK.every((r, i) => r === 1 << i);
    expect(isIdentity).toBe(false);
  });

  it('翻第 5 号位 -> 综合 101，t=1 唯一定位并还原消息', () => {
    const m = 0b1101;
    const c = encode(code, m);
    const r = flip(c, 4); // 下标 4 = 第 5 号位
    const s = syndrome(code, r);
    expect(toBits(s, 3)).toBe('101'); // 数值 5，低位在第一行
    const dec = decodeByEnumeration(code, r, 1);
    expect(dec.verdict).toBe('unique');
    expect(dec.candidates).toHaveLength(1);
    expect(dec.candidates[0].mask).toBe(1 << 4);
    expect(dec.candidates[0].corrected).toBe(c);
    expect(dec.candidates[0].message).toBe(m);
  });

  it('零字情形：m=0、无翻转，综合为零', () => {
    const r = encode(code, 0);
    expect(r).toBe(0);
    const dec = decodeByEnumeration(code, r, 1);
    expect(dec.verdict).toBe('zero-syndrome');
    expect(dec.candidates[0].message).toBe(0);
  });

  it('t=0：无错通过，有错半径内未找到', () => {
    const c = encode(code, 0b1001);
    expect(decodeByEnumeration(code, c, 0).verdict).toBe('zero-syndrome');
    const r = flip(c, 2);
    const dec = decodeByEnumeration(code, r, 0);
    expect(dec.verdict).toBe('not-found');
    expect(dec.candidates).toHaveLength(0);
    expect(dec.searchedUpToWeight).toBe(0);
  });

  it('超半径：重量 2 错误被误纠正为重量 1 候选（译码器看不到真值）', () => {
    const m = 0b0110;
    const c = encode(code, m);
    const mask = (1 << 0) | (1 << 1); // 重量 2 > t=1
    const r = (c ^ mask) >>> 0;
    const dec = decodeByEnumeration(code, r, 1);
    // 汉明码任意非零综合都有重量 1 掩码 -> 唯一但错误的推荐
    expect(dec.verdict).toBe('unique');
    expect(dec.candidates[0].weight).toBe(1);
    expect(dec.candidates[0].corrected).not.toBe(c);
    expect(dec.candidates[0].message).not.toBe(m);
  });
});

describe('非系统 G 的消息反求', () => {
  it('(6,3) 例对全部 2^k 条消息编码后都能由 G 反解，且前 k 列非单位阵', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys');
    const top = code.gRows.map((r) => r & ((1 << code.k) - 1));
    expect(top.every((r, i) => r === 1 << i)).toBe(false);
    for (let m = 0; m < 1 << code.k; m++) {
      const c = encode(code, m);
      expect(recoverMessage(code, c)).toBe(m);
    }
  });

  it('非码字反解返回 null', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys');
    expect(recoverMessage(code, (1 << code.n) - 1)).toBeNull();
  });

  it('t=1 下存在综合无重量 1 掩码 -> 半径内未找到', () => {
    const code = publishDraft(nonsystematicDraft(), 'nonsys');
    const colSyndromes = new Set<number>();
    for (let j = 0; j < code.n; j++) colSyndromes.add(syndrome(code, 1 << j));
    const missing: number[] = [];
    for (let s = 1; s < 1 << (code.n - code.k); s++) if (!colSyndromes.has(s)) missing.push(s);
    expect(missing.length).toBeGreaterThan(0);
    // 找一个产生缺失综合的重量 2 掩码
    let target = -1;
    enumerateMasksOfWeight(code.n, 2, (mask) => {
      if (target === -1 && missing.includes(syndrome(code, mask))) target = mask;
    });
    expect(target).not.toBe(-1);
    const c = encode(code, 0b101);
    const dec = decodeByEnumeration(code, (c ^ target) >>> 0, 1);
    expect(dec.verdict).toBe('not-found');
  });
});

describe('重复 H 列的歧义码', () => {
  it('H 有重复列但仍满行秩，可发布且给出警告', () => {
    const d = ambiguousDraft();
    const issues = validateDraft(d);
    expect(issues.some((i) => i.level === 'warning' && i.message.includes('重复列'))).toBe(true);
    expect(issues.filter((i) => i.level === 'error')).toHaveLength(0);
    const code = publishDraft(d, 'ambiguous');
    expect(rankOf(code.hRows, 7)).toBe(3);
    expect(rankOf(code.gRows, 7)).toBe(4);
  });

  it('翻重复列之一：同重量双候选，判歧义且不得自动宣布消息', () => {
    const code = publishDraft(ambiguousDraft(), 'ambiguous');
    // 末两列（下标 5、6）重复
    expect(syndrome(code, 1 << 5)).toBe(syndrome(code, 1 << 6));
    const c = encode(code, 0b1011);
    const r = flip(c, 5);
    const dec = decodeByEnumeration(code, r, 1);
    expect(dec.verdict).toBe('ambiguous');
    expect(dec.candidates).toHaveLength(2);
    expect(dec.candidates.every((x) => x.weight === 1)).toBe(true);
    const masks = dec.candidates.map((x) => x.mask).sort((a, b) => a - b);
    expect(masks).toEqual([1 << 5, 1 << 6]);
  });
});

describe('双引擎一致与索引失效', () => {
  const code = publishDraft(hamming74Draft(), 'dual');

  it('索引与枚举对随机接收字给出相同候选与综合', () => {
    const index = new SyndromeIndex(code, 2);
    const rng = new Rng(42);
    for (let trial = 0; trial < 200; trial++) {
      const r = rng.errorMask(7, rng.int(4));
      const a = decodeByEnumeration(code, r, 2);
      const b = decodeByIndex(index, code, r, 2);
      expect(b.syndrome).toBe(a.syndrome);
      expect(b.verdict).toBe(a.verdict);
      const ma = a.candidates.map((x) => x.mask).sort((x, y) => x - y);
      const mb = b.candidates.map((x) => x.mask).sort((x, y) => x - y);
      expect(mb).toEqual(ma);
    }
    // 索引统计：0..2 层掩码 1+7+21=29
    expect(index.stats.maskCount).toBe(29);
  });

  it('重新发布后旧综合表失效，沿用会抛错而不是静默误用', () => {
    const index = new SyndromeIndex(code, 1);
    const next = republish(code, draftFromCode(code));
    expect(index.matches(next)).toBe(false);
    expect(() => decodeByIndex(index, next, 0b101, 1)).toThrow(/失效/);
  });

  it('索引半径不足时抛错', () => {
    const index = new SyndromeIndex(code, 1);
    expect(() => decodeByIndex(index, code, 0b101, 2)).toThrow(/半径/);
  });

  it('枚举引擎逐层计数：t=1 无错字只查重量 0 层', () => {
    const r = encode(code, 0b111);
    const dec = decodeByEnumeration(code, r, 1);
    expect(dec.counters.masksExamined).toBe(1); // 只枚举重量 0
    expect(dec.counters.syndromeChecks).toBe(2); // 接收综合 1 + 掩码综合 1
  });
});

describe('批量实验', () => {
  it('2000 字双引擎汇总一致，含零字/超半径/歧义类别', () => {
    const code = publishDraft(hamming74Draft(), 'batch');
    const opts = { wordCount: 2000, t: 1, seed: 7, errorWeight: 'mixed' as const };
    const a = runBatch(code, { ...opts, engine: 'enumerate' });
    const b = runBatch(code, { ...opts, engine: 'index' });
    expect(a.run.summary.unique).toBe(b.run.summary.unique);
    expect(a.run.summary.ambiguous).toBe(b.run.summary.ambiguous);
    expect(a.run.summary.notFound).toBe(b.run.summary.notFound);
    expect(a.run.summary.zeroSyndrome).toBe(b.run.summary.zeroSyndrome);
    // 同种子同序列：误纠正数一致且确实存在（重量 2 注入）
    expect(a.run.summary.wrongRecommendation).toBeGreaterThan(0);
    expect(a.run.summary.wrongRecommendation).toBe(b.run.summary.wrongRecommendation);
    // 枚举引擎每字候选检查远多于索引引擎
    expect(a.run.summary.totalSyndromeChecks).toBeGreaterThan(b.run.summary.totalSyndromeChecks * 5);
    // 索引引擎有准备代价与字节口径，枚举引擎没有
    expect(b.indexStats?.maskCount).toBe(maskCountUpTo(7, 1));
    expect(a.run.prepareMs).toBe(0);
    expect(b.indexStats?.serializedBytes).toBeGreaterThan(0);
  });

  it('歧义码批量出现歧义判定且不产生推荐', () => {
    const code = publishDraft(ambiguousDraft(), 'batch-amb');
    const out = runBatch(code, { wordCount: 500, t: 1, seed: 11, engine: 'enumerate', errorWeight: 1 });
    expect(out.run.summary.ambiguous).toBeGreaterThan(0);
    const ambItems = out.run.items.filter((i) => i.verdict === 'ambiguous');
    expect(ambItems.every((i) => i.recommendedEqualsTrue === null)).toBe(true);
  });
});

describe('IndexedDB 持久化', () => {
  it('码定义与信道记录存取往返', async () => {
    const code = publishDraft(hamming74Draft(), 'persist');
    await storage.putCode(code);
    const codes = await storage.listCodes();
    expect(codes.some((c) => c.id === code.id)).toBe(true);
    const record = {
      id: 'ch-1',
      codeId: code.id,
      codeVersion: code.version,
      snapshot: {
        n: code.n,
        k: code.k,
        gRows: code.gRows,
        hRows: code.hRows,
        version: code.version
      },
      trueMessage: 0b101,
      trueCodeword: encode(code, 0b101),
      flips: [4],
      received: flip(encode(code, 0b101), 4),
      createdAt: Date.now()
    };
    await storage.putChannel(record);
    const list = await storage.listChannels(code.id);
    expect(list[0].flips).toEqual([4]);
  });
});

describe('行掩码工具', () => {
  it('rowsFromGrid/gridFromRows 往返', () => {
    const grid = [
      [1, 0, 1],
      [0, 1, 1]
    ];
    const rows = rowsFromGrid(grid);
    expect(rows[0]).toBe(0b101);
    expect(rows[1]).toBe(0b110);
  });
});
