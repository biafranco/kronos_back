import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

// Acquire before reading activity state. All XP writers for the same user
// serialize here, including the daily challenge's read of the XP ledger.
export async function lockActivityOwner(tx: Prisma.TransactionClient, userId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE
  `;
  if (!rows.length) throw new NotFoundException('User not found');
}
