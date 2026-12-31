import { Body, Controller, Get, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { randomBytes } from 'crypto';
import { PortalCsrfGuard } from '../common/guards/csrf.guard';
import { ChangePortalPasswordDto, PortalLoginDto } from './dto/portal.dto';
import { SaveTaskProgressDto } from './dto/task-response.dto';
import { RequestDeletionDto } from './dto/request-deletion.dto';
import { PORTAL_CSRF_COOKIE } from '../auth/cookie.util';
import { AllowTemporaryPassword, PortalGuard } from './portal.guard';
import { PortalService } from './portal.service';

/** Por IP, igual que el login del personal. La espera por cuenta va aparte (portal-login-lock.ts). */
const PORTAL_LOGIN_THROTTLE = { default: { limit: 5, ttl: 60_000 } };

@Controller()
export class PortalController {
  constructor(private readonly service:PortalService) {}

  private setSessionCookies(res:Response, accessToken:string) {
    res.cookie('portal_access_token', accessToken, { httpOnly:true, secure:process.env.NODE_ENV==='production', sameSite:'lax', path:'/api/v1/portal', maxAge:30*60*1000 });
    // CSRF del portal con COOKIE_DOMAIN (p. ej. .asepsico.es): la web (app.) tiene que poder leerla con
    // document.cookie para reenviarla en x-csrf-token. portal_access_token sigue host-only en la API: es
    // httpOnly y solo lo necesita la API. csrf_token es de la sesión profesional: el portal no la toca.
    res.cookie(PORTAL_CSRF_COOKIE, randomBytes(32).toString('base64url'), { httpOnly:false, secure:process.env.NODE_ENV==='production', sameSite:'lax' as const, path:'/', domain:process.env.COOKIE_DOMAIN || undefined, maxAge:30*60*1000 });
  }

  @Throttle(PORTAL_LOGIN_THROTTLE)
  @Post('portal/auth/login')
  async login(@Body() dto:PortalLoginDto, @Res({passthrough:true}) res:Response) {
    const result = await this.service.login(dto);
    this.setSessionCookies(res, result.accessToken);
    return { patient:result.patient, mustChangePassword:result.mustChangePassword };
  }

  @Post('portal/auth/logout') @UseGuards(PortalCsrfGuard)
  logout(@Res({passthrough:true}) res:Response) {
    res.clearCookie('portal_access_token',{path:'/api/v1/portal'});
    // csrf_token no se toca: es de la sesión profesional, que puede estar abierta en el mismo navegador.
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
}
