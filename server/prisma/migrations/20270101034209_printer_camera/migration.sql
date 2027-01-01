-- AlterTable
-- Adds the column in place. Prisma's own draft rebuilt the whole table, which this does not need.
ALTER TABLE "PrinterLink" ADD COLUMN "cameraOn" BOOLEAN NOT NULL DEFAULT false;
