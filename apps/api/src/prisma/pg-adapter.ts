import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Pin every Postgres session opened by `@prisma/adapter-pg` to UTC.
 *
 * `@prisma/adapter-pg` serializes `Date` parameters as UTC wall-clock text
 * without an offset, so a non-UTC server `TimeZone` (common on native Postgres
 * installs) causes Postgres to store timestamps shifted by the server's offset.
 */
export const PG_SESSION_OPTIONS = '-c TimeZone=UTC';

export function createPgAdapter(connectionString: string | undefined): PrismaPg {
  return new PrismaPg({ connectionString, options: PG_SESSION_OPTIONS });
}
