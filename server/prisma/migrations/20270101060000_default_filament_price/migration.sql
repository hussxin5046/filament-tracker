-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN "filamentPrice" REAL NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "JobUsage" ADD COLUMN "estimated" BOOLEAN NOT NULL DEFAULT false;
