import { ConfigService } from '@nestjs/config';

function requireJwtSecret(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 32) {
    throw new Error(
      'JWT_SECRET must contain at least 32 non-padding characters',
    );
  }
  return value;
}

export function jwtSecret(config: ConfigService): string {
  return requireJwtSecret(config.get<unknown>('JWT_SECRET'));
}

export function validateEnvironment(env: Record<string, unknown>) {
  const secret = requireJwtSecret(env.JWT_SECRET);
  const databaseUrl = env.DATABASE_URL;
  if (
    typeof databaseUrl !== 'string' ||
    !databaseUrl.startsWith('file:') ||
    databaseUrl.length <= 5
  ) {
    throw new Error('DATABASE_URL must be a non-empty SQLite file: URL');
  }
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535');
  }
  return { ...env, JWT_SECRET: secret, DATABASE_URL: databaseUrl, PORT: port };
}
