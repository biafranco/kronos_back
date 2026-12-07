CREATE TABLE "WebSession" (
  "id" TEXT PRIMARY KEY,
  "payload" TEXT NOT NULL,
  "idleUntil" TIMESTAMP(3) WITH TIME ZONE NOT NULL,
  "absoluteUntil" TIMESTAMP(3) WITH TIME ZONE NOT NULL
);

CREATE INDEX "WebSession_idleUntil_idx" ON "WebSession" ("idleUntil");

CREATE TABLE "WebAuthLimit" (
  "id" INTEGER PRIMARY KEY,
  "bucket" BIGINT NOT NULL,
  "count" INTEGER NOT NULL
);
