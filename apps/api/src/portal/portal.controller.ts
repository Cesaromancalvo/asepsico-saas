import { Body, Controller, Delete, Get, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { randomBytes } from 'crypto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CsrfGuard, PortalCsrfGuard } from '../common/guards/csrf.guard';
import { ChangePortalPasswordDto, EnablePortalDto, PortalLoginDto } from './dto/portal.dto';
import { SaveTaskProgressDto } from './dto/task-response.dto';
import { RequestDeletionDto } from './dto/request-deletion.dto';
import { CSRF_COOKIE, PORTAL_CSRF_COOKIE } from '../auth/cookie.util';
import { AllowTemporaryPassword, PortalGuard } from './portal.guard';
import { PortalService } from './portal.service';

@Controller()
export class PortalController {
  constructor(private readonly service:PortalService) {}

  private setSessionCookies(res:Response, accessToken:string) {
    res.cookie('portal_access_token', accessToken, { httpOnly:true, secure:process.env.NODE_ENV==='production', sameSite:'lax', path:'/api/v1/portal', maxAge:30*60*1000 });
    // Las dos cookies CSRF con COOKIE_DOMAIN (p. ej. .asepsico.es): la web (app.) tiene que poder leerlas
    // con document.cookie para reenviar una en x-csrf-token. portal_access_token sigue host-only
    // en la API: es httpOnly y solo lo necesita la API. Con COOKIE_DOMAIN se borra antes el
    // csrf_token antiguo host-only de la API (de antes de COOKIE_DOMAIN): si conviviera con el
    // nuevo, el navegador enviaría los dos y el double-submit podría comparar con el antiguo.
    if (process.env.COOKIE_DOMAIN) res.clearCookie(CSRF_COOKIE, { secure:process.env.NODE_ENV==='production', sameSite:'lax', path:'/' });
    const csrfOptions = { httpOnly:false, secure:process.env.NODE_ENV==='production', sameSite:'lax' as const, path:'/', domain:process.env.COOKIE_DOMAIN || undefined, maxAge:30*60*1000 };
    // La del portal es la suya. La compartida se sigue emitiendo mientras haya webs que lean esa.
    res.cookie(PORTAL_CSRF_COOKIE, randomBytes(32).toString('base64url'), csrfOptions);
    res.cookie(CSRF_COOKIE, randomBytes(32).toString('base64url'), csrfOptions);
  }

  @Post('portal/auth/login')
  async login(@Body() dto:PortalLoginDto, @Res({passthrough:true}) res:Response) {
    const result = await this.service.login(dto);
    this.setSessionCookies(res, result.accessToken);
    return { patient:result.patient, mustChangePassword:result.mustChangePassword };
  }

  @Post('portal/auth/logout') @UseGuards(PortalCsrfGuard)
  logout(@Res({passthrough:true}) res:Response) {
    res.clearCookie('portal_access_token',{path:'/api/v1/portal'});
    // csrf_token no se borra: puede ser la de una sesión profesional abierta en el mismo navegador.
    res.clearCookie(PORTAL_CSRF_COOKIE,{path:'/',domain:process.env.COOKIE_DOMAIN || undefined});
    return {ok:true};
  }

  @Get('portal/dashboard') @AllowTemporaryPassword() @UseGuards(PortalGuard)
  dashboard(@Req() req:any) { return this.service.dashboard(req.portalUser); }

  @Get('portal/export-data') @UseGuards(PortalGuard)
  exportData(@Req() req:any) { return this.service.exportData(req.portalUser); }

  @Post('portal/request-deletion') @UseGuards(PortalGuard, PortalCsrfGuard)
  requestDeletion(@Req() req:any, @Body() dto:RequestDeletionDto) { return this.service.requestDeletion(req.portalUser, dto.reason); }

  @Patch('portal/tasks/:taskId/progress') @UseGuards(PortalGuard, PortalCsrfGuard)
  saveTaskProgress(@Req() req:any,@Param('taskId') taskId:string,@Body() dto:SaveTaskProgressDto){return this.service.saveTaskProgress(req.portalUser,taskId,dto);}

  @Post('portal/tasks/:taskId/submit') @UseGuards(PortalGuard, PortalCsrfGuard)
  submitTask(@Req() req:any,@Param('taskId') taskId:string){return this.service.submitTask(req.portalUser,taskId);}

  @Patch('portal/password') @AllowTemporaryPassword() @UseGuards(PortalGuard, PortalCsrfGuard)
  async changePassword(@Req() req:any, @Body() dto:ChangePortalPasswordDto, @Res({passthrough:true}) res:Response) {
    const { accessToken } = await this.service.changePassword(req.portalUser,dto);
    this.setSessionCookies(res, accessToken);
    return { ok:true };
  }

  @Get('patients/:patientId/portal-accounts') @UseGuards(JwtAuthGuard)
  listAccounts(@Req() req:any, @Param('patientId') patientId:string) { return this.service.listAccounts(req.user.workspaceId, req.user, patientId); }

  @Post('patients/:patientId/portal-account') @UseGuards(JwtAuthGuard, CsrfGuard)
  enable(@Req() req:any,@Param('patientId') patientId:string,@Body() dto:EnablePortalDto){ return this.service.enable(req.user.workspaceId,req.user,patientId,dto); }

  @Delete('patients/:patientId/portal-account') @UseGuards(JwtAuthGuard, CsrfGuard)
  disable(@Req() req:any,@Param('patientId') patientId:string){ return this.service.disable(req.user.workspaceId,req.user,patientId); }
}
