import { refundAmount } from "../cancel/refund.ts";

export type Booking = { paid: number; checkIn: Date; canceledAt?: Date };

/** 한 달 정산: 받은 돈에서 돌려준 돈을 뺀다 */
export const settle = (all: Booking[]): number =>
  all.reduce((sum, b) => sum + b.paid - (b.canceledAt ? refundAmount(b.paid, b.checkIn, b.canceledAt) : 0), 0);
