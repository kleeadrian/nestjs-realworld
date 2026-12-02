import { ConfigService } from '@nestjs/config';
import { jwtSecret, validateEnvironment } from './environment';

const secret = 'a'.repeat(64);
const valid = { JWT_SECRET: secret, DATABASE_URL: 'file:./test.db' };

describe('environment configuration', () => {
  it('accepts SQLite and a strong secret with the default port', () => {
    expect(validateEnvironment(valid)).toMatchObject({ ...valid, PORT: 3000 });
    expect(jwtSecret(new ConfigService(valid))).toBe(secret);
  });

  it('accepts an explicit port, including an ephemeral test port', () => {
    expect(validateEnvironment({ ...valid, PORT: '4567' }).PORT).toBe(4567);
    expect(validateEnvironment({ ...valid, PORT: 0 }).PORT).toBe(0);
  });

  it.each([undefined, '', 'secret-key', 'defaultSecret', ' '.repeat(64), 123])(
    'rejects invalid JWT configuration without disclosing it: %s',
    (JWT_SECRET) => {
      expect(() => validateEnvironment({ ...valid, JWT_SECRET })).toThrow(
        'JWT_SECRET must contain at least 32 non-padding characters',
      );
      expect(() => jwtSecret(new ConfigService({ JWT_SECRET }))).toThrow(
        'JWT_SECRET must contain at least 32 non-padding characters',
      );
    },
  );

  it.each([undefined, '', 'file:', 'postgresql://localhost/db', 123])(
    'rejects a missing or unsupported database URL: %s',
    (DATABASE_URL) => {
      expect(() => validateEnvironment({ ...valid, DATABASE_URL })).toThrow(
        'DATABASE_URL must be a non-empty SQLite file: URL',
      );
    },
  );

  it.each(['nope', -1, 65536, 1.5])('rejects invalid port %s', (PORT) => {
    expect(() => validateEnvironment({ ...valid, PORT })).toThrow('PORT must');
  });
});
