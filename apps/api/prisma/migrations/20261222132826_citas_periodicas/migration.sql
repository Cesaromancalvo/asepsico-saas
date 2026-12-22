-- Citas periódicas: dos columnas opcionales en Session y su índice. Solo añade: las citas existentes
-- quedan con null (citas sueltas) y el código anterior sigue funcionando sin conocerlas.
-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "seriesId" TEXT,
ADD COLUMN     "seriesSlotAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Session_workspaceId_seriesId_idx" ON "Session"("workspaceId", "seriesId");
