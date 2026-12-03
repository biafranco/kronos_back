export const XP_REWARDS = {
  TASK: {
    LOW: 10,
    MEDIUM: 20,
    HIGH: 30,
  },
  SUBTASK: 5,
  HABIT: 15,
  MILESTONE: 20,
  GOAL: 100,
  FOCUS: 25,
  DAILY_CHALLENGE: 150,
} as const;

export const LEVEL_TITLES = [
  { level: 1, title: 'Aprendiz' },
  { level: 5, title: 'Organizador' },
  { level: 10, title: 'Estrategista' },
  { level: 15, title: 'Guardião do Tempo' },
  { level: 20, title: 'Mestre da Produtividade' },
  { level: 30, title: 'Lenda do Tempo' },
] as const;

export const DAILY_CHALLENGES = [
  {
    code: 'COMPLETE_TASKS',
    title: 'Dia produtivo',
    description: 'Conclua 3 tarefas hoje.',
    criterion: 'TASKS_COMPLETED',
    threshold: 3,
    xp: 150,
  },
  {
    code: 'COMPLETE_HABITS',
    title: 'Construindo consistência',
    description: 'Cumpra 2 hábitos hoje.',
    criterion: 'HABITS_COMPLETED',
    threshold: 2,
    xp: 150,
  },
  {
    code: 'FOCUS_SESSIONS',
    title: 'Concentração total',
    description: 'Conclua 2 sessões de foco hoje.',
    criterion: 'FOCUS_SESSIONS_COMPLETED',
    threshold: 2,
    xp: 150,
  },
  {
    code: 'EARN_EXPERIENCE',
    title: 'Pequenos passos',
    description: 'Conquiste 50 XP realizando atividades.',
    criterion: 'ACTIVITY_XP',
    threshold: 50,
    xp: 150,
  },
] as const;