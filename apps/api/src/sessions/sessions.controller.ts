import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

import { CloseSessionDto } from './dto/close-session.dto';
import { CreateSessionDto } from './dto/create-session.dto';
import { ListSessionsQueryDto } from './dto/list-sessions-query.dto';
import { PatientAgendaQueryDto } from './dto/patient-agenda-query.dto';
import { PatientAgendaService } from './patient-agenda.service';
import { RescheduleSessionDto, RescheduleSessionTimesDto } from './dto/reschedule-session.dto';
import { UpdateSessionNotesDto } from './dto/update-session-notes.dto';
import { SessionSeriesService } from './session-series.service';
import { CreateSessionSeriesDto, RescheduleSessionSeriesDto } from './dto/session-series.dto';
import { SessionsService } from './sessions.service';
import { SessionPreparationService } from './session-preparation.service';

/** Alta, mover y cancelar en bloque: hasta 26 citas por petición, así que menos peticiones por minuto. */
const SERIES_WRITE_THROTTLE = { default: { limit: 20, ttl: 60_000 } };

@ApiTags('sessions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CsrfGuard)
@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly agenda: PatientAgendaService,
    private readonly preparation: SessionPreparationService,
    private readonly series: SessionSeriesService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListSessionsQueryDto,
  ) {
    return this.sessions.list(
      user.workspaceId,
      user,
      query,
    );
  }

  /**
   * Agenda de un paciente. THERAPIST que lo trata: sus citas completas (metadatos) y las de otros
   * profesionales solo como hueco ocupado. OWNER/ADMIN/ASSISTANT: vista administrativa.
   */
  @Get('patient/:patientId/agenda')
  patientAgenda(
    @CurrentUser() user: AuthUser,
    @Param('patientId') patientId: string,
    @Query() query: PatientAgendaQueryDto,
  ) {
    return this.agenda.agenda(
      user.workspaceId,
      user,
      patientId,
      query,
    );
  }

  /**
   * M2 · «Preparar la sesión»: contenido clínico, solo a petición desde la cita. Profesional con
   * proceso ACTIVO con el paciente (o, en solo lectura, autora de un proceso en pausa o cerrado).
   * ASSISTANT y OWNER/ADMIN que no tratan: 403 auditado. Contrato en
   * packages/contracts/src/session-preparation.ts.
   */
  @Get(':id/preparation')
  @Header('Cache-Control', 'no-store')
  prepare(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.preparation.prepare(
      user.workspaceId,
      user,
      id,
    );
  }

  // Detalle con notas y resumen interno (contenido clínico): nunca en caché (Argos, 22/12).
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.sessions.get(
      user.workspaceId,
      user,
      id,
    );
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSessionDto,
  ) {
    return this.sessions.create(
      user.workspaceId,
      user,
      dto,
    );
  }

  /**
   * Citas periódicas: vista previa (no escribe), alta y «esta y las siguientes». Mismos roles que una
   * cita suelta. Contrato y códigos de error en packages/contracts/src/session-series.ts.
   */
  @Post('series/preview')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  previewSeries(@CurrentUser() user: AuthUser, @Body() dto: CreateSessionSeriesDto) {
    return this.series.preview(user.workspaceId, user, dto);
  }

  @Post('series')
  @Throttle(SERIES_WRITE_THROTTLE)
  createSeries(@CurrentUser() user: AuthUser, @Body() dto: CreateSessionSeriesDto) {
    return this.series.create(user.workspaceId, user, dto);
  }

  @Get(':id/series')
  seriesScope(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.series.scope(user.workspaceId, user, id);
  }

  @Patch(':id/series/reschedule')
  @Throttle(SERIES_WRITE_THROTTLE)
  moveSeries(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: RescheduleSessionSeriesDto) {
    return this.series.reschedule(user.workspaceId, user, id, dto);
  }

  @Patch(':id/series/cancel')
  @Throttle(SERIES_WRITE_THROTTLE)
  cancelSeries(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.series.cancel(user.workspaceId, user, id);
  }

  /**
   * «Mover cita» a otra fecha, hora o duración. OWNER/ADMIN/ASSISTANT: cualquier cita del espacio;
   * THERAPIST: solo las suyas. Contrato y códigos de error en packages/contracts/src/session-reschedule.ts.
   */
  @Patch(':id/reschedule')
  move(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RescheduleSessionTimesDto,
  ) {
    return this.sessions.reschedule(
      user.workspaceId,
      user,
      id,
      { startsAt: dto.startsAt, endsAt: dto.endsAt },
    );
  }

  /** Heredado (mismas reglas que /reschedule; admite además notas). La web usa /reschedule. */
  @Patch(':id')
  reschedule(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RescheduleSessionDto,
  ) {
    return this.sessions.reschedule(
      user.workspaceId,
      user,
      id,
      dto,
    );
  }

  @Patch(':id/notes')
  updateNotes(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateSessionNotesDto,
  ) {
    return this.sessions.updateNotes(
      user.workspaceId,
      user,
      id,
      dto,
    );
  }

  @Patch(':id/close')
  close(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CloseSessionDto,
  ) {
    return this.sessions.close(
      user.workspaceId,
      user,
      id,
      dto.status,
    );
  }
}