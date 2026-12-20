import { Module } from '@nestjs/common';
import { MfaService } from '../auth/mfa.service';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PlatformController } from './platform.controller';
import { PlatformWaitlistService } from './platform-waitlist.service';
import { PlatformActivationService } from './platform-activation.service';

/** Capacidad de plataforma PLATFORM_ADMIN: panel privado de la lista de espera e informe de activación del E1. Ver platform-admin.config.ts. */
@Module({ controllers: [PlatformController], providers: [PlatformWaitlistService, PlatformActivationService, PlatformAdminGuard, MfaService] })
export class PlatformModule {}
