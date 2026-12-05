/**
 * 突发信道台协议参考实跑入口：复现题面给出的全部整数 tick / 容量 / 换 D 锚点。
 * 运行：npm run burst:ref
 *
 * 这些数字不是估算，而是 BurstEngine 按“命令 tick 开头处理、满帧下一 tick 发、
 * 发完缓冲下一 tick 复用、源/线每 tick 各至多一位、两阶段可并行”逐条推进的实跑结果。
 */
import { runBurstReference, REFERENCE_EXPECTED } from '../src/lib/burst';

function check(name: string, actual: number, expected: number): boolean {
  const ok = actual === expected;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: 实跑=${actual} 题给参考=${expected}`);
  return ok;
}

function main(): void {
  const r = runBurstReference();
  console.log('=== 突发信道台：协议参考实跑 ===');
  console.log(`扩展 (8,4) 码 H 的 8 列（4 位数值，低位在第一行）: [${r.code.hCols.join(', ')}]`);
  console.log(`几何锚点：D=2 首码字末位在第 ${r.geometry.d2FirstWordCompletePos} 线位（参考 ${REFERENCE_EXPECTED.geometry.d2FirstWordCompletePos}）；` +
    `D=4 在第 ${r.geometry.d4FirstWordCompletePos} 线位（参考 ${REFERENCE_EXPECTED.geometry.d4FirstWordCompletePos}）`);

  let allOk = true;
  console.log('\n--- 基准 A：空缓冲起步、400 条完整码字、固定 D4、不停线 ---');
  for (const h of ['single', 'double'] as const) {
    const row = r.perf400[h];
    const exp = REFERENCE_EXPECTED.perf400[h];
    console.log(`[${h === 'single' ? '单整帧缓冲' : '双整帧缓冲轮换'}] 帧数=${row.frames} ` +
      `总 tick=${row.ticks} 配置载荷容量=${row.capacityBits} 位 峰值驻留=${row.peakResidentBits} 位 ` +
      `空线tick=${row.emptyLineTicks} 背压tick=${row.backpressureTicks} 消息核对=${row.recoveredAll ? '通过' : '失败'}`);
    allOk = check('总 tick', row.ticks, exp.ticks) && allOk;
    allOk = check('缓冲容量(位)', row.capacityBits, exp.capacityBits) && allOk;
    allOk = row.frames === 100 && row.recoveredAll && allOk;
  }

  console.log('\n--- 基准 B：同一批 64 码字、初始 D4、tick40 开头下达 D2 ---');
  for (const h of ['single', 'double'] as const) {
    const row = r.switch64[h];
    const exp = REFERENCE_EXPECTED.switch64[h];
    console.log(`[${h === 'single' ? '单整帧缓冲' : '双整帧缓冲轮换'}] 总 tick=${row.totalTicks} ` +
      `生效帧号=#${row.effectFrameNo}（0-based） 首 D2 帧从第 ${row.firstCw1Based} 码字起 ` +
      `首线位 tick=${row.firstLineTick} 帧数=${row.frames} 空线tick=${row.emptyLineTicks} ` +
      `背压tick=${row.backpressureTicks} 消息核对=${row.recoveredAll ? '通过' : '失败'}`);
    allOk = check('生效帧号', row.effectFrameNo, exp.effectFrameNo) && allOk;
    allOk = check('起始码字(1-based)', row.firstCw1Based, exp.firstCw1Based) && allOk;
    allOk = check('首线位 tick', row.firstLineTick, exp.firstLineTick) && allOk;
    console.log(`  （本组织按协议推得的完整运行总 tick=${row.totalTicks}，内部核对期望 ${exp.totalTicks}）`);
    allOk = check('完整运行总 tick(协议推导)', row.totalTicks, exp.totalTicks) && allOk;
    allOk = row.recoveredAll && allOk;
  }

  console.log(`\n结论：${allOk ? '全部参考锚点与题面一致。' : '存在不一致，需检查 tick 语义。'}`);
  if (!allOk) throw new Error('突发信道参考核对未通过');
}

main();
