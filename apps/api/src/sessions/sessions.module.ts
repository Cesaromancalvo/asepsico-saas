import { Module } from '@nestjs/common';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { PatientAgendaService } from './patient-agenda.service';
import { SessionSeriesService } from './session-series.service';
import { SessionPreparationService } from './session-preparation.service';

@Module({ controllers: [SessionsController], providers: [SessionsService, PatientAgendaService, SessionPreparationService, SessionSeriesService], exports: [SessionsService] })
export class SessionsModule {}
