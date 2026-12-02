import { NestApplicationOptions, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  ExpressAdapter,
  NestExpressApplication,
} from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as express from 'express';
import { AppModule } from './app.module';
import { EntityNotFoundFilter } from './filters/entity-not-found.filter';
import { readBody, sendBodyError } from './http/body.middleware';
import { SupportedContentTypeGuard } from './http/supported-content-type.guard';
import {
  disableConditionalResponses,
  rejectInvalidPreflight,
} from './http/http-compat.middleware';

const BODY_LIMIT_BYTES = 1024 * 1024;

export async function createApp(options: NestApplicationOptions = {}) {
  // Express builds its router, with the routing options below, the first time
  // middleware is added. ExpressAdapter adds middleware in its constructor, so
  // these settings must be applied to the instance before it is wrapped.
  const instance = express()
    .disable('x-powered-by')
    .disable('etag')
    .enable('case sensitive routing')
    .enable('strict routing')
    .set('query parser', 'simple');

  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(instance),
    {
      abortOnError: false,
      bodyParser: false,
      ...options,
    },
  );

  app
    .use(disableConditionalResponses)
    .use(rejectInvalidPreflight)
    .enableCors({ methods: 'GET,HEAD,POST' });
  app.use(readBody(BODY_LIMIT_BYTES)).use(sendBodyError);

  app
    .useGlobalGuards(new SupportedContentTypeGuard())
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
