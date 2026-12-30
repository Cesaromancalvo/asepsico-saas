import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import * as cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { describeTrustProxy, parseTrustProxy } from './config/trust-proxy';
import { buildCorsDelegate } from './config/cors';
import { setupApiDocs } from './config/api-docs';
import { applyPublicEndpointSwitches, waitlistEnabled } from './config/public-endpoints';
import { WAITLIST_PATH, assertWaitlistConfig, retiredWaitlistEnvVarsSet } from './waitlist/waitlist.config';
import { waitlistBodyParser } from './waitlist/waitlist-body.middleware';
import { PORTAL_SIGNUP_PUBLIC_PATH } from './portal-signup/portal-signup.config';
import { assertMailConfig } from './mail/mail.config';
import { assertNotificationEmailConfig } from './notifications/email/notification-email.config';

async function bootstrap() {
  // Se valida ANTES de crear la app: un TRUST_PROXY mal escrito debe impedir el arranque, no
  // dejar el rate limiting por IP abierto (o compartido entre todos) en silencio.
  // Ver src/config/trust-proxy.ts y ops/PILOT_RUNBOOK.md (topología de Render).
  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV);
  // Igual con la lista de espera pública, solo si está encendida: orígenes CORS y WAITLIST_SECRET (obligatorio en producción).
  if (waitlistEnabled()) assertWaitlistConfig();
  // Variables de transición de la v5/v6 (retiradas): se ignoran; solo se avisa (nombre, nunca el valor).
  for (const name of retiredWaitlistEnvVarsSet()) {
    new Logger('Waitlist').warn(`${name} está puesta pero ya no se usa (versión retirada): se ignora. Bórrala del entorno.`);
  }
  // Aviso por correo de la lista de espera: con WAITLIST_NOTIFY_ENABLED=true exige la configuración de correo completa.
  assertMailConfig();
  // Avisos por email (equipo/pacientes): con su interruptor en true exige su configuración completa.
  assertNotificationEmailConfig();

  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');

  // Detrás del proxy de Render, req.ip (clave del ThrottlerGuard) debe ser la IP del cliente que
  // añade el proxy, nunca una entrada de X-Forwarded-For escrita por el propio cliente.
  app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
  new Logger('Bootstrap').log(`trust proxy: ${describeTrustProxy(trustProxy)}`);

  app.use(cookieParser());
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  // Rutas públicas opcionales apagadas: 404 antes de CORS, parsers y controladores.
  const disabledPaths = applyPublicEndpointSwitches(app);
  if (disabledPaths.length) new Logger('Bootstrap').log(`rutas públicas apagadas: ${disabledPaths.join(', ')}`);
  // CORS por ruta: la app (WEB_ORIGIN, con credenciales) y, solo en /public/waitlist, la landing.
  app.enableCors(buildCorsDelegate());
  // Límite de 16 KB en la ruta pública (después de CORS, antes de los parsers globales de 100 KB).
  app.use(WAITLIST_PATH, waitlistBodyParser());
  // Mismo límite de 16 KB (y JSON obligatorio) en el alta pública del portal por QR.
  app.use(PORTAL_SIGNUP_PUBLIC_PATH, waitlistBodyParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));

  // /docs: solo con API_DOCS_ENABLED=true.
  setupApiDocs(app);

  await app.listen(Number(process.env.API_PORT ?? 4000));
}
bootstrap();
