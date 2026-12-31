import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request = require('supertest');
import { setupApiDocs } from '../src/config/api-docs';

@Controller('probe')
class ProbeController {
  @Get() probe() { return { ok: true }; }
}

const DOCS_PATHS = ['/docs', '/docs/', '/docs-json', '/docs-yaml', '/docs/swagger-ui-init.js', '/api/v1/docs'];

describe('documentación de la API (/docs)', () => {
  let app: INestApplication;
  const build = async (env: Record<string, string>) => {
    app = (await Test.createTestingModule({ controllers: [ProbeController] }).compile()).createNestApplication();
    app.setGlobalPrefix('api/v1');
    const mounted = setupApiDocs(app, env as any);
    await app.init();
    return mounted;
  };
  afterEach(async () => app?.close());

  it.each([undefined, '', 'false', '1', 'TRUE', ' true'])('en producción con API_DOCS_ENABLED=%j → 404', async (value) => {
    expect(await build({ NODE_ENV: 'production', ...(value === undefined ? {} : { API_DOCS_ENABLED: value }) })).toBe(false);
    for (const path of DOCS_PATHS) expect([path, (await request(app.getHttpServer()).get(path)).status]).toEqual([path, 404]);
    await request(app.getHttpServer()).get('/api/v1/probe').expect(200);
  });

  it('sin NODE_ENV tampoco se publica', async () => {
    expect(await build({})).toBe(false);
    await request(app.getHttpServer()).get('/docs').expect(404);
  });

  it('con API_DOCS_ENABLED="true" se publica', async () => {
    expect(await build({ NODE_ENV: 'production', API_DOCS_ENABLED: 'true' })).toBe(true);
    await request(app.getHttpServer()).get('/docs').expect(200);
    await request(app.getHttpServer()).get('/docs-json').expect(200);
  });

  it('main.ts solo monta la documentación a través de setupApiDocs', () => {
    const main = readFileSync(join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    expect(main).toContain('setupApiDocs(app)');
    expect(main).not.toContain('SwaggerModule');
  });
});
