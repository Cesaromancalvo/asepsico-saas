import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/** Documentación OpenAPI (/docs, /docs-json, /docs-yaml). Solo con API_DOCS_ENABLED="true" exacto, en cualquier entorno. */
export function apiDocsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.API_DOCS_ENABLED === 'true';
}

export function setupApiDocs(app: INestApplication, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!apiDocsEnabled(env)) return false;
  const config = new DocumentBuilder()
    .setTitle('AsePsico API')
    .setDescription('API del sistema operativo para la práctica psicológica')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
  return true;
}
