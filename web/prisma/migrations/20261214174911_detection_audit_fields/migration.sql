-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_detections" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "personTrackId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "zoneId" INTEGER,
    "patientId" INTEGER,
    "identityConfidence" REAL NOT NULL,
    "mobilityAidId" INTEGER,
    "aidLabel" TEXT NOT NULL,
    "aidConfidence" REAL NOT NULL,
    "modelVersion" TEXT,
    "nPoints" INTEGER,
    "merged" BOOLEAN NOT NULL DEFAULT false,
    "activityState" TEXT,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "timestamp" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "detections_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "zones" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "detections_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "detections_mobilityAidId_fkey" FOREIGN KEY ("mobilityAidId") REFERENCES "mobility_aids" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_detections" ("activityState", "aidConfidence", "aidLabel", "eventId", "eventType", "id", "identityConfidence", "mobilityAidId", "modelVersion", "needsReview", "patientId", "personTrackId", "receivedAt", "roomId", "timestamp", "zoneId") SELECT "activityState", "aidConfidence", "aidLabel", "eventId", "eventType", "id", "identityConfidence", "mobilityAidId", "modelVersion", "needsReview", "patientId", "personTrackId", "receivedAt", "roomId", "timestamp", "zoneId" FROM "detections";
DROP TABLE "detections";
ALTER TABLE "new_detections" RENAME TO "detections";
CREATE UNIQUE INDEX "detections_eventId_key" ON "detections"("eventId");
CREATE INDEX "detections_timestamp_idx" ON "detections"("timestamp");
CREATE INDEX "detections_patientId_timestamp_idx" ON "detections"("patientId", "timestamp");
-- The seven-class model has a rollator class; existing databases get the aid without re-seeding.
INSERT OR IGNORE INTO "mobility_aids" ("name") VALUES ('rollator');
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
