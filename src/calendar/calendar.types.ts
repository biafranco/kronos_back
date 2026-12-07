import type { Origin } from '@prisma/client';

export type CalendarItemType = 'event' | 'task' | 'habit' | 'goal';

export type CalendarItemSource = 'EVENT' | 'ENTRY' | 'DEADLINE' | 'RECURRENCE';

export interface CalendarItem {
  id: string;
  entityId: string;
  title: string;
  description: string | null;
  type: CalendarItemType;
  source: CalendarItemSource;
  origin: Origin;
  revision: number | null;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  completed: boolean;
  categoryId: string | null;
  durationMinutes: number;
  conflict: boolean;
  conflictIds: string[];
  date: string;
  occurrenceDate?: string;
}

export interface CalendarDay {
  date: string;
  items: CalendarItem[];
  scheduledMinutes: number;
  availabilityMinutes: number | null;
  overloaded: boolean;
  hasConflicts: boolean;
}
