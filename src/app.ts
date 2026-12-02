import { NestApplicationOptions, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { EntityNotFoundFilter } from './filters/entity-not-found.filter';

export async function createApp(options: NestApplicationOptions = {}) {
  const adapter = new FastifyAdapter();
  adapter.getInstance().addHook('onRequest', (request, _reply, done) => {
    const contentLength = request.headers['content-length'];
    if (
      request.headers['content-type'] === 'application/json' &&
      (!contentLength || contentLength === '0')
    ) {
      delete request.headers['content-type'];
    }
    done();
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    {
      cors: true,
      abortOnError: false,
      ...options,
    },
  );

  app
    .useGlobalPipes(new ValidationPipe({ transform: true }))
    .setGlobalPrefix('api')
    .useGlobalFilters(new EntityNotFoundFilter());

  const config = new DocumentBuilder()
    .setTitle('Conduit API')
    .setDescription('Conduit API')
    .setVersion('1.0.0')
    .setContact('RealWorld', 'https://realworld.io/', 'contact@realworld.io')
    .setLicense('MIT Licence', 'https://opensource.org/licenses/MIT')
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'Authorization',
        description: 'Token <JWT>',
      },
      'bearer',
    )
    .addServer('/api')
    .addTag('Articles')
    .addTag('Comments')
    .addTag('Favorites')
    .addTag('Profile')
    .addTag('Tags')
    .addTag('User and Authentication')
    .build();

  const document = SwaggerModule.createDocument(app, config, {
    ignoreGlobalPrefix: true,
  });
  SwaggerModule.setup('api', app, document);

  return app;
}
