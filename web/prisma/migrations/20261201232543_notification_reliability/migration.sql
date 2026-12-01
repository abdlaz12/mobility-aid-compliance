-- CreateTable
CREATE TABLE "system_events" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "kind" TEXT NOT NULL,
    "openedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME,
    "detail" TEXT
);

-- CreateTable
CREATE TABLE "service_status" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "seenAt" DATETIME NOT NULL,
    "detail" TEXT
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_alerts" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "patientId" INTEGER NOT NULL,
    "detectionId" INTEGER NOT NULL,
    "level" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ackDeadline" DATETIME,
    "escalatedAt" DATETIME,
    "reminderTriggered" BOOLEAN NOT NULL DEFAULT false,
    "acknowledgedById" INTEGER,
    "acknowledgedAt" DATETIME,
    "closedAt" DATETIME,
    "reminderCount" INTEGER NOT NULL DEFAULT 0,
    "lastReminderAt" DATETIME,
    CONSTRAINT "alerts_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "alerts_detectionId_fkey" FOREIGN KEY ("detectionId") REFERENCES "detections" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "alerts_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_alerts" ("ackDeadline", "acknowledgedAt", "acknowledgedById", "closedAt", "createdAt", "detectionId", "escalatedAt", "id", "level", "patientId", "reminderTriggered", "status") SELECT "ackDeadline", "acknowledgedAt", "acknowledgedById", "closedAt", "createdAt", "detectionId", "escalatedAt", "id", "level", "patientId", "reminderTriggered", "status" FROM "alerts";
DROP TABLE "alerts";
ALTER TABLE "new_alerts" RENAME TO "alerts";
CREATE INDEX "alerts_status_level_idx" ON "alerts"("status", "level");
CREATE TABLE "new_notifications" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "alertId" INTEGER,
    "systemEventId" INTEGER,
    "userId" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME,
    "trigger" TEXT NOT NULL DEFAULT 'intake',
    "error" TEXT,
    CONSTRAINT "notifications_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "notifications_systemEventId_fkey" FOREIGN KEY ("systemEventId") REFERENCES "system_events" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_notifications" ("alertId", "attempts", "channel", "createdAt", "id", "lastAttemptAt", "sentAt", "status", "trigger", "userId") SELECT "alertId", "attempts", "channel", "createdAt", "id", "lastAttemptAt", "sentAt", "status", "trigger", "userId" FROM "notifications";
DROP TABLE "notifications";
ALTER TABLE "new_notifications" RENAME TO "notifications";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "system_events_kind_resolvedAt_idx" ON "system_events"("kind", "resolvedAt");
