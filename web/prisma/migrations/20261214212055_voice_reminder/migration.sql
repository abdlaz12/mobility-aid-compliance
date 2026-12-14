-- CreateTable
CREATE TABLE "voice_recordings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "patientId" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "audio" BLOB NOT NULL,
    "recorderConsentAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "voice_recordings_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "voice_plays" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "patientId" INTEGER NOT NULL,
    "alertId" INTEGER,
    "detectionId" INTEGER NOT NULL,
    "recordingId" INTEGER,
    "location" TEXT NOT NULL,
    "speaker" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "identityConfidence" REAL NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "voice_plays_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "voice_plays_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "voice_plays_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "voice_recordings" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "voice_recordings_patientId_idx" ON "voice_recordings"("patientId");

-- CreateIndex
CREATE INDEX "voice_plays_alertId_idx" ON "voice_plays"("alertId");
