-- El resumen interno de una cita tiene autor. Al cambiar la cita de profesional se archiva aquí, ya
-- cifrado y con su autor, igual que las notas internas de un proceso (ClinicalProcessPrivateNote).
-- Solo aditiva: crea una tabla vacía, no toca datos ni columnas existentes, y el código anterior sigue
-- funcionando sin conocerla.

-- CreateTable
CREATE TABLE "SessionPrivateNote" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'REASSIGNED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionPrivateNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SessionPrivateNote_workspaceId_sessionId_idx" ON "SessionPrivateNote"("workspaceId", "sessionId");

-- CreateIndex
CREATE INDEX "SessionPrivateNote_authorId_idx" ON "SessionPrivateNote"("authorId");

-- AddForeignKey
ALTER TABLE "SessionPrivateNote" ADD CONSTRAINT "SessionPrivateNote_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionPrivateNote" ADD CONSTRAINT "SessionPrivateNote_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionPrivateNote" ADD CONSTRAINT "SessionPrivateNote_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
