-- CreateTable
CREATE TABLE "PrintStart" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "printerLinkId" TEXT NOT NULL,
    "jobId" TEXT,
    "runId" TEXT,
    "title" TEXT NOT NULL,
    "filaments" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PrintStart_printerLinkId_fkey" FOREIGN KEY ("printerLinkId") REFERENCES "PrinterLink" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PrintStart_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PrintStart_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PrinterRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PrintStart_runId_key" ON "PrintStart"("runId");

-- CreateIndex
CREATE INDEX "PrintStart_printerLinkId_runId_idx" ON "PrintStart"("printerLinkId", "runId");

-- CreateIndex
CREATE INDEX "PrintStart_jobId_idx" ON "PrintStart"("jobId");

