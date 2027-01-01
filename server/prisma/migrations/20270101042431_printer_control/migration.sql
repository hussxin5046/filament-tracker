-- CreateTable
CREATE TABLE "PrinterControl" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "tokenHash" TEXT,
    "pairingHash" TEXT,
    "pairingExpiresAt" DATETIME,
    "version" TEXT NOT NULL DEFAULT '',
    "lastSeenAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PrinterControl_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PrinterControl_workspaceId_key" ON "PrinterControl"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "PrinterControl_tokenHash_key" ON "PrinterControl"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "PrinterControl_pairingHash_key" ON "PrinterControl"("pairingHash");
