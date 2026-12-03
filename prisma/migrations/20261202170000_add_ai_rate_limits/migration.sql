CREATE TABLE "AIRateLimit" (
    "key" TEXT NOT NULL,
    "window" INTEGER NOT NULL,
    "count" INTEGER NOT NULL,
    CONSTRAINT "AIRateLimit_pkey" PRIMARY KEY ("key")
);
