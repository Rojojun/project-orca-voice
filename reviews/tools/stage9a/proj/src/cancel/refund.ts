import { feeRate } from "./policy.ts";

/** 취소한 예약에서 돌려줄 금액(원). 수수료를 빼고 십 원 아래는 버린다. */
export function refundAmount(paid: number, checkIn: Date, canceledAt: Date): number {
  const days = Math.floor((checkIn.getTime() - canceledAt.getTime()) / 86_400_000);
  return Math.floor((paid * (1 - feeRate(days))) / 10) * 10;
}
