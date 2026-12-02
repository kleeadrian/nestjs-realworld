import { ConfigService } from '@nestjs/config';
import { createApp } from './app';

async function bootstrap() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(
    app.get(ConfigService).getOrThrow<number>('PORT'),
    '0.0.0.0',
  );
}

bootstrap().catch(() => {
  // Nest logs startup errors. Do not print configuration or secrets here.
  process.exitCode = 1;
});
