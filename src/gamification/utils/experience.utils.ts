import type { Prisma } from '@prisma/client';

interface AwardExperienceData {
  userId: string;
  sourceKey: string;
  reason: string;
  points: number;
  occurredAt?: Date;
}

export async function awardExperience(
  tx: Prisma.TransactionClient,
  data: AwardExperienceData,
): Promise<boolean> {
  const result = await tx.experienceLog.createMany({
    data: {
      userId: data.userId,
      sourceKey: data.sourceKey,
      reason: data.reason,
      points: data.points,
      occurredAt: data.occurredAt ?? new Date(),
    },
    skipDuplicates: true,
  });

  return result.count > 0;
}

export async function revokeExperience(
  tx: Prisma.TransactionClient,
  userId: string,
  sourceKey: string,
): Promise<boolean> {
  const result = await tx.experienceLog.deleteMany({
    where: {
      userId,
      sourceKey,
    },
  });

  return result.count > 0;
}