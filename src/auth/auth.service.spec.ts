import { JwtService } from '@nestjs/jwt';
import { hash } from 'argon2';
import { User } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { LocalStrategy } from './local.strategy';
import { JwtStrategy } from './jwt.strategy';
import { ConfigService } from '@nestjs/config';

describe('authentication', () => {
  const secret = 'test-secret-'.repeat(4);
  const prisma = { user: { findFirst: jest.fn(), findUnique: jest.fn() } };
  const jwt = new JwtService({ secret });
  const service = new AuthService(prisma as unknown as PrismaService, jwt);
  let user: User;

  beforeAll(async () => {
    user = {
      id: 1,
      email: 'reader@example.test',
      name: 'reader',
      password: await hash('password123'),
      bio: null,
      image: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  });
  beforeEach(() => jest.resetAllMocks());

  it('verifies a password without replacing the stored hash', async () => {
    prisma.user.findFirst.mockResolvedValue(user);
    await expect(service.validateUser(user.email, 'password123')).resolves.toBe(
      user,
    );
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: user.email },
    });
  });

  it('rejects wrong passwords and missing/passwordless users', async () => {
    prisma.user.findFirst.mockResolvedValue(user);
    await expect(
      service.validateUser(user.email, 'incorrect'),
    ).resolves.toBeNull();
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(
      service.validateUser(user.email, 'password123'),
    ).resolves.toBeNull();
    prisma.user.findFirst.mockResolvedValue({ ...user, password: null });
    await expect(
      service.validateUser(user.email, 'password123'),
    ).resolves.toBeNull();
  });

  it('returns a signed token and public user fields only', async () => {
    const result = await service.getUserWithToken(user);
    expect(
      jwt.verify<{ sub: number; username: string }>(result.token),
    ).toMatchObject({
      sub: user.id,
      username: user.name,
    });
    expect(result).not.toHaveProperty('password');
    expect(result.bio).toBe('');
    expect(result.image).toBe('');
  });

  it('local strategy rejects invalid credentials', async () => {
    const strategy = new LocalStrategy(service);
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(strategy.validate(user.email, 'wrong')).rejects.toThrow(
      'Unauthorized',
    );
    prisma.user.findFirst.mockResolvedValue(user);
    await expect(strategy.validate(user.email, 'password123')).resolves.toBe(
      user,
    );
  });

  it('JWT strategy resolves subjects and refuses missing configuration', async () => {
    const strategy = new JwtStrategy(
      prisma as unknown as PrismaService,
      new ConfigService({ JWT_SECRET: secret }),
    );
    prisma.user.findUnique.mockResolvedValue(user);
    await expect(strategy.validate({ sub: 1 })).resolves.toBe(user);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 1 } });
    expect(
      () =>
        new JwtStrategy(
          prisma as unknown as PrismaService,
          new ConfigService(),
        ),
    ).toThrow('JWT_SECRET');
  });
});
