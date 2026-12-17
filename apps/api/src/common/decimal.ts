import { Prisma } from '@prisma/client';

/** Convert a nullable Prisma Decimal to a number (or null) for DTO serialization. */
export function decToNum(d: Prisma.Decimal | null | undefined): number | null {
  return d === null || d === undefined ? null : d.toNumber();
}

/** Convert a required Prisma Decimal to a number. */
export function decToNumReq(d: Prisma.Decimal): number {
  return d.toNumber();
}
