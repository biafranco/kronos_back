ALTER TABLE "Competition" ADD COLUMN "scoringVersion" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "CompetitionContribution" (
  "participantId" TEXT NOT NULL REFERENCES "CompetitionParticipant"("id") ON DELETE CASCADE,
  "metric" "CompetitionMetric" NOT NULL,
  "sourceKey" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "units" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY ("participantId", "metric", "sourceKey")
);

CREATE FUNCTION kronos_record_competition_contribution() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  value jsonb;
  owner_id text;
  source_id text;
  contribution_metric "CompetitionMetric";
  effective_at timestamp;
  recorded_at timestamp;
  units integer := 1;
  candidate record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    value := to_jsonb(OLD);
  ELSE
    value := to_jsonb(NEW);
  END IF;
  owner_id := value->>'userId';
  source_id := value->>'id';
  effective_at := (value->>'completedAt')::timestamp;
  CASE TG_TABLE_NAME
    WHEN 'Task' THEN
      contribution_metric := 'TASKS';
      IF value->>'status' <> 'COMPLETED' THEN effective_at := NULL; END IF;
    WHEN 'Goal' THEN contribution_metric := 'GOALS';
    WHEN 'HabitLog' THEN
      contribution_metric := 'HABITS';
      SELECT "userId" INTO owner_id FROM "Habit" WHERE id = value->>'habitId';
    WHEN 'FocusSession' THEN
      contribution_metric := 'FOCUS_MINUTES';
      IF value->>'phase' <> 'FOCUS' OR value->>'status' <> 'COMPLETED' THEN RETURN NULL; END IF;
      effective_at := (value->>'endedAt')::timestamp;
      units := (value->>'elapsedSeconds')::integer;
    WHEN 'ExperienceLog' THEN
      contribution_metric := 'XP';
      source_id := value->>'sourceKey';
      units := (value->>'points')::integer;
      effective_at := CASE WHEN TG_OP <> 'DELETE' THEN (value->>'occurredAt')::timestamp END;
  END CASE;

  -- Lock in a stable order. Finalization and check-in use the same competition row.
  FOR candidate IN
    SELECT c.id, c."startsAt", c."endsAt", p.id AS participant_id, p."acceptedAt",
      EXISTS (SELECT 1 FROM "GroupMember" m WHERE m."groupId" = c."groupId" AND m."userId" = owner_id AND m."leftAt" IS NULL) AS member
    FROM "CompetitionParticipant" p
    JOIN "Competition" c ON c.id = p."competitionId"
    WHERE p."userId" = owner_id AND p."withdrawnAt" IS NULL
      AND c."scoringVersion" = 1 AND c.status IN ('OPEN', 'ACTIVE')
      AND c."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      AND EXISTS (
        SELECT 1 FROM "CompetitionRule" r WHERE r."competitionId" = c.id
        AND (r.metric = contribution_metric OR (contribution_metric <> 'XP' AND r.metric = 'ACTIVE_DAYS'))
      )
    ORDER BY c.id
    FOR NO KEY UPDATE OF c
  LOOP
    recorded_at := clock_timestamp() AT TIME ZONE 'UTC';
    IF recorded_at >= candidate."endsAt" THEN CONTINUE; END IF;
    IF effective_at IS NULL THEN
      UPDATE "CompetitionContribution" s SET active = false
      WHERE s."participantId" = candidate.participant_id AND s.metric = contribution_metric AND s."sourceKey" = source_id;
    ELSIF candidate.member AND recorded_at >= candidate."startsAt"
      AND effective_at >= GREATEST(candidate."startsAt", candidate."acceptedAt")
      AND effective_at < candidate."endsAt" AND units > 0 THEN
      INSERT INTO "CompetitionContribution" ("participantId", "metric", "sourceKey", "occurredAt", "units", "active")
      VALUES (candidate.participant_id, contribution_metric, source_id, effective_at, units, true)
      ON CONFLICT ("participantId", "metric", "sourceKey") DO UPDATE SET active = true;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER kronos_task_competition AFTER INSERT OR UPDATE OF "completedAt", "status" ON "Task"
FOR EACH ROW EXECUTE FUNCTION kronos_record_competition_contribution();
CREATE TRIGGER kronos_goal_competition AFTER INSERT OR UPDATE OF "completedAt" ON "Goal"
FOR EACH ROW EXECUTE FUNCTION kronos_record_competition_contribution();
CREATE TRIGGER kronos_habit_competition AFTER INSERT OR UPDATE OF "completedAt" ON "HabitLog"
FOR EACH ROW EXECUTE FUNCTION kronos_record_competition_contribution();
CREATE TRIGGER kronos_focus_competition AFTER INSERT OR UPDATE OF "endedAt", "status" ON "FocusSession"
FOR EACH ROW EXECUTE FUNCTION kronos_record_competition_contribution();
CREATE TRIGGER kronos_xp_competition AFTER INSERT OR DELETE ON "ExperienceLog"
FOR EACH ROW EXECUTE FUNCTION kronos_record_competition_contribution();

CREATE INDEX "CompetitionParticipant_userId_idx" ON "CompetitionParticipant"("userId");
