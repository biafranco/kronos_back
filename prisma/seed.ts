import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const achievements = [
  {
    code: 'FIRST_TASK',
    title: 'Primeira Tarefa',
    description: 'Conclua sua primeira tarefa.',
    icon: '🎯',
    xp: 50,
    criterion: 'TASKS_COMPLETED',
    threshold: 1,
  },
  {
    code: 'STREAK_3',
    title: 'Sequência de 3 dias',
    description: 'Mantenha uma sequência de 3 dias.',
    icon: '🔥',
    xp: 100,
    criterion: 'STREAK',
    threshold: 3,
  },
  {
    code: 'STREAK_7',
    title: 'Sequência de 7 dias',
    description: 'Mantenha uma sequência de 7 dias.',
    icon: '⚡',
    xp: 250,
    criterion: 'STREAK',
    threshold: 7,
  },
  {
    code: 'FOCUS_MASTER',
    title: 'Mestre do Foco',
    description: 'Conclua 10 sessões de foco.',
    icon: '🧠',
    xp: 300,
    criterion: 'FOCUS_SESSIONS_COMPLETED',
    threshold: 10,
  },
  {
    code: 'HABIT_BUILDER',
    title: 'Construtor de Hábitos',
    description: 'Mantenha 5 hábitos ativos.',
    icon: '🌱',
    xp: 200,
    criterion: 'ACTIVE_HABITS',
    threshold: 5,
  },
  {
    code: 'STREAK_30',
    title: 'Sequência de 30 dias',
    description: 'Mantenha uma sequência de 30 dias.',
    icon: '🏅',
    xp: 500,
    criterion: 'STREAK',
    threshold: 30,
  },
  {
    code: 'PRODUCTIVITY_CHAMPION',
    title: 'Campeão de Produtividade',
    description: 'Conclua 100 tarefas.',
    icon: '🏆',
    xp: 1000,
    criterion: 'TASKS_COMPLETED',
    threshold: 100,
  },
  {
    code: 'GOAL_ACHIEVER',
    title: 'Realizador de Metas',
    description: 'Conclua 3 metas.',
    icon: '⭐',
    xp: 750,
    criterion: 'GOALS_COMPLETED',
    threshold: 3,
  },
];

async function main() {
  for (const achievement of achievements) {
    await prisma.achievement.upsert({
      where: {
        code: achievement.code,
      },
      update: achievement,
      create: achievement,
    });
  }

  console.log('Achievements seeded successfully.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });