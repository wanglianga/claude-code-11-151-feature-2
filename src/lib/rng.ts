/** 确定性伪随机（mulberry32），保证批量实验可复现，不依赖 Math.random 的不可控性。 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [0, max) 整数。 */
  int(max: number): number {
    return Math.floor(this.next() * max);
  }

  /** 从 0..n-1 中无重复取 w 个位置。 */
  samplePositions(n: number, w: number): number[] {
    const pool = Array.from({ length: n }, (_, i) => i);
    const out: number[] = [];
    for (let i = 0; i < w && pool.length > 0; i++) {
      const idx = this.int(pool.length);
      out.push(pool.splice(idx, 1)[0]);
    }
    return out;
  }

  /** 生成 k 位随机消息。 */
  message(k: number): number {
    let m = 0;
    for (let i = 0; i < k; i++) if (this.next() < 0.5) m |= 1 << i;
    return m >>> 0;
  }

  /** 生成重量恰为 w 的 n 位错误掩码。 */
  errorMask(n: number, w: number): number {
    let mask = 0;
    for (const p of this.samplePositions(n, w)) mask |= 1 << p;
    return mask >>> 0;
  }
}
