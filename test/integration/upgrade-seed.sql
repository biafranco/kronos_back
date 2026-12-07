INSERT INTO "User" (id, "keycloakId", username, email, name, "updatedAt")
VALUES ('upgrade-user', 'upgrade-subject', 'upgrade-user', 'upgrade@example.test', 'Synthetic upgrade', NOW());

INSERT INTO "UserPreferences" (id, "userId", "dailyWorkloadLimitMinutes", "updatedAt")
VALUES ('upgrade-preferences', 'upgrade-user', 80, NOW());

INSERT INTO "Task" (id, title, "userId", "updatedAt")
VALUES ('upgrade-task', 'Synthetic activity', 'upgrade-user', NOW());

INSERT INTO "Event" (id, title, "userId", "startsAt", "endsAt", "updatedAt")
VALUES ('upgrade-event', 'Synthetic event', 'upgrade-user', NOW(), NOW() + INTERVAL '1 hour', NOW());

INSERT INTO "CalendarEntry" (id, "userId", "taskId", "startsAt", "endsAt", "updatedAt")
VALUES ('upgrade-block', 'upgrade-user', 'upgrade-task', NOW(), NOW() + INTERVAL '1 hour', NOW());

INSERT INTO "FocusSession" (id, "userId", "taskId", "plannedSeconds", status, "updatedAt")
VALUES
  ('upgrade-focus', 'upgrade-user', 'upgrade-task', 60, 'PAUSED', NOW()),
  ('upgrade-duplicate', 'upgrade-user', 'upgrade-task', 60, 'RUNNING', NOW());
