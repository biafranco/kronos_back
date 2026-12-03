import { LEVEL_TITLES } from '../gamification.constants.js';

export function calculateLevel(totalXp: number) {
  let level = 1;
  let accumulatedXp = 0;
  let requiredXp = 100;

  while (totalXp >= accumulatedXp + requiredXp) {
    accumulatedXp += requiredXp;
    level++;
    requiredXp = 100 + (level - 1) * 50;
  }

  const currentXp = totalXp - accumulatedXp;

  const title = [...LEVEL_TITLES]
    .reverse()
    .find((item) => level >= item.level)?.title
    ?? 'Aprendiz';

  return {
    level,
    title,
    totalXp,
    currentXp,
    requiredXp,
    nextLevelAt: accumulatedXp + requiredXp,
    progress: Math.round(
      (currentXp / requiredXp) * 100,
    ),
  };
}