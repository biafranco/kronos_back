-- PostgreSQL rejects this migration if any user already has multiple active
-- sessions. Review the duplicates before deployment; this SQL changes no rows.
CREATE UNIQUE INDEX "FocusSession_one_active_per_user"
ON "FocusSession" ("userId")
WHERE "status" IN ('RUNNING', 'PAUSED');
