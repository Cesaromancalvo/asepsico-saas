-- Bloqueo temporal por cuenta en el login del personal. Aditiva: dos columnas nuevas, sin tocar datos.
ALTER TABLE "User" ADD COLUMN "loginFailedAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN "loginLockedUntil" TIMESTAMP(3);
