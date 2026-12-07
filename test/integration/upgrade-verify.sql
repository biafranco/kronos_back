DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "UserPreferences"
    WHERE id = 'upgrade-preferences' AND "discoverableByEmail" AND "dailyWorkloadLimitMinutes" = 80
  ) OR NOT EXISTS (
    SELECT 1 FROM "CalendarEntry" WHERE id = 'upgrade-block' AND revision = 0 AND origin = 'MANUAL'
  ) OR NOT EXISTS (
    SELECT 1 FROM "Event" WHERE id = 'upgrade-event' AND revision = 0
  ) OR NOT EXISTS (
    SELECT 1 FROM "FocusSession" WHERE id = 'upgrade-focus' AND status = 'PAUSED'
  ) OR to_regclass('"WebSession"') IS NULL OR to_regclass('"CompetitionContribution"') IS NULL THEN
    RAISE EXCEPTION 'Legacy synthetic records or release structures are missing';
  END IF;

  BEGIN
    INSERT INTO "FocusSession" (id, "userId", "plannedSeconds", status, "updatedAt")
    VALUES ('upgrade-index-check', 'upgrade-user', 60, 'RUNNING', NOW());
    RAISE EXCEPTION 'The migrated database accepted a second active focus session';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END;
$$;
