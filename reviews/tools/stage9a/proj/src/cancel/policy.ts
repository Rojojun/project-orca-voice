/** 남은 날에 따른 취소 수수료 */
export function feeRate(daysLeft: number): number {
  if (daysLeft >= 7) return 0;
  if (daysLeft >= 3) return 0.3;
  if (daysLeft >= 1) return 0.5;
  return 1;
}
