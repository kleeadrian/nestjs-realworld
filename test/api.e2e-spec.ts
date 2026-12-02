import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../src/prisma/prisma.service';
import { UserResponse } from '../src/user/dto/current-user.dto';
import {
  SingleArticleResponse,
  MultipleArticlesResponse,
} from '../src/articles/dto/article.dto';
import { SingleCommentResponse } from '../src/articles/comments/dto/comment.dto';
import { ProfileResponse } from '../src/profiles/dto/profile.dto';

describe('Conduit API with isolated SQLite', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let directory: string;
  let sequence = 0;
  const previous = {
    DATABASE_URL: process.env.DATABASE_URL,
    JWT_SECRET: process.env.JWT_SECRET,
  };
  const secret = randomBytes(32).toString('hex');
  type Session = { username: string; email: string; token: string };
  const headers = (user: Session) => ({ authorization: `Token ${user.token}` });
  const articleInput = {
    title: 'Agent readiness',
    description: 'A practical check',
    body: 'Test the real API',
    tagList: ['testing', 'agents'],
  };

  async function register(): Promise<Session> {
    const username = `reader-${sequence++}`;
    const email = `${username}@example.test`;
    const response = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: { user: { username, email, password: 'password123' } },
    });
    expect(response.statusCode).toBe(200);
    const { user } = response.json<UserResponse>();
    expect(user).not.toHaveProperty('password');
    return user;
  }

  async function createArticle(user: Session) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/articles',
      headers: headers(user),
      payload: { article: articleInput },
    });
    expect(response.statusCode).toBe(200);
    return response.json<SingleArticleResponse>().article;
  }

  beforeAll(async () => {
    directory = mkdtempSync(join(process.cwd(), '.test-db-'));
    process.env.DATABASE_URL = `file:${join(directory, 'test.db')}`;
    process.env.JWT_SECRET = secret;
    execFileSync(
      process.execPath,
      [join(process.cwd(), 'node_modules/prisma/build/index.js'), 'db', 'push'],
      { env: process.env, stdio: 'pipe' },
    );
    const { createApp } = await import('../src/app');
    app = await createApp({ logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
  }, 30000);

  beforeEach(async () => {
    await prisma.$transaction([
      prisma.articleFavorite.deleteMany(),
      prisma.comment.deleteMany(),
      prisma.articleTag.deleteMany(),
      prisma.article.deleteMany(),
      prisma.followerUser.deleteMany(),
      prisma.tag.deleteMany(),
      prisma.user.deleteMany(),
    ]);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true });
      for (const key of ['DATABASE_URL', 'JWT_SECRET'] as const) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });

  it('serves public tags, Swagger UI and generated OpenAPI', async () => {
    const response = await app.inject('/api/tags');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ tags: [] });
    expect((await app.inject('/api')).statusCode).toBe(200);
    const schema = await app.inject('/api-json');
    expect(schema.statusCode).toBe(200);
    expect(schema.json<{ openapi: string }>().openapi).toMatch(/^3\./);
  });

  it('registers, logs in, and resolves a signed token', async () => {
    const user = await register();
    const login = await app.inject({
      method: 'POST',
      url: '/api/users/login',
      payload: { user: { email: user.email, password: 'password123' } },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json<UserResponse>().user.token;
    const response = await app.inject({
      url: '/api/user',
      headers: { authorization: `Token ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<UserResponse>().user.email).toBe(user.email);
    expect(
      await prisma.user.findUniqueOrThrow({ where: { email: user.email } }),
    ).not.toHaveProperty('password', 'password123');
  });

  it('rejects incorrect login, missing/invalid/expired tokens and wrong schemes', async () => {
    const user = await register();
    const login = await app.inject({
      method: 'POST',
      url: '/api/users/login',
      payload: { user: { email: user.email, password: 'wrong-password' } },
    });
    expect(login.statusCode).toBe(401);
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/users/login',
      payload: { user: { email: 'unknown@example.test', password: 'wrong' } },
    });
    expect(unknown.statusCode).toBe(401);
    const jwt = new JwtService({ secret });
    for (const authorization of [
      undefined,
      'Token invalid',
      `Bearer ${user.token}`,
      `Token ${jwt.sign({ sub: 999999 })}`,
      `Token ${jwt.sign({ sub: 1 }, { expiresIn: -1 })}`,
      `Token ${new JwtService({ secret: 'other-secret' }).sign({ sub: 1 })}`,
    ]) {
      const response = await app.inject({
        url: '/api/user',
        headers: authorization ? { authorization } : {},
      });
      expect(response.statusCode).toBe(401);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/articles',
          payload: { article: articleInput },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: '/api/articles',
          headers: { authorization: 'Token invalid' },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('rejects duplicate emails and updates public user information', async () => {
    const user = await register();
    const other = await register();
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: {
        user: {
          username: 'duplicate',
          email: user.email,
          password: 'password123',
        },
      },
    });
    expect(duplicate.statusCode).toBe(400);
    const conflict = await app.inject({
      method: 'PUT',
      url: '/api/user',
      headers: headers(user),
      payload: { user: { email: other.email } },
    });
    expect(conflict.statusCode).toBe(400);
    const updated = await app.inject({
      method: 'PUT',
      url: '/api/user',
      headers: headers(user),
      payload: {
        user: {
          username: 'updated',
          bio: 'A reader',
          image: 'https://example.test/avatar.png',
        },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json<UserResponse>().user).toMatchObject({
      username: 'updated',
      bio: 'A reader',
    });
    const unchanged = await app.inject({
      method: 'PUT',
      url: '/api/user',
      headers: headers(user),
      payload: { user: {} },
    });
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json<UserResponse>().user.image).toBe(
      'https://example.test/avatar.png',
    );
  });

  it('creates, reads, filters and updates articles and lists sorted tags', async () => {
    const author = await register();
    const article = await createArticle(author);
    expect(article.tagList).toEqual(['agents', 'testing']);
    const tags = await app.inject('/api/tags');
    expect(tags.json()).toEqual({ tags: ['agents', 'testing'] });
    const get = await app.inject(`/api/articles/${article.slug}`);
    expect(get.statusCode).toBe(200);
    expect(get.json<SingleArticleResponse>().article.author.following).toBe(
      false,
    );
    const list = await app.inject(
      `/api/articles?author=${author.username}&tag=agents&limit=1&offset=0`,
    );
    expect(list.statusCode).toBe(200);
    expect(list.json<MultipleArticlesResponse>().articlesCount).toBe(1);
    expect(list.json<MultipleArticlesResponse>().articles).toHaveLength(1);
    const empty = await app.inject('/api/articles?tag=missing');
    expect(empty.json<MultipleArticlesResponse>().articlesCount).toBe(0);
    const update = await app.inject({
      method: 'PUT',
      url: `/api/articles/${article.slug}`,
      headers: headers(author),
      payload: {
        article: {
          title: 'Revised title',
          description: 'Revised description',
          body: 'Revised body',
        },
      },
    });
    expect(update.statusCode).toBe(200);
    expect(update.json<SingleArticleResponse>().article.body).toBe(
      'Revised body',
    );
    const unchanged = await app.inject({
      method: 'PUT',
      url: `/api/articles/${article.slug}`,
      headers: headers(author),
      payload: { article: {} },
    });
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json<SingleArticleResponse>().article.title).toBe(
      'Revised title',
    );
  });

  it('enforces authorship and returns not-found for missing/deleted articles', async () => {
    const author = await register();
    const other = await register();
    const article = await createArticle(author);
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/articles',
      headers: headers(author),
      payload: { article: articleInput },
    });
    expect(duplicate.statusCode).toBe(400);
    for (const method of ['PUT', 'DELETE'] as const) {
      const response = await app.inject({
        method,
        url: `/api/articles/${article.slug}`,
        headers: headers(other),
        ...(method === 'PUT'
          ? { payload: { article: { body: 'unauthorized' } } }
          : {}),
      });
      expect(response.statusCode).toBe(400);
    }
    expect((await app.inject('/api/articles/missing')).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/articles/${article.slug}`,
          headers: headers(author),
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(`/api/articles/${article.slug}`)).statusCode).toBe(
      404,
    );
  });

  it('makes favorites idempotent and filters by the favoriting user', async () => {
    const author = await register();
    const reader = await register();
    const article = await createArticle(author);
    for (let i = 0; i < 2; i++) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/articles/${article.slug}/favorite`,
        headers: headers(reader),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<SingleArticleResponse>().article).toMatchObject({
        favorited: true,
        favoritesCount: 1,
      });
    }
    const list = await app.inject({
      url: `/api/articles?favorited=${reader.username}`,
      headers: headers(reader),
    });
    expect(list.json<MultipleArticlesResponse>().articlesCount).toBe(1);
    for (let i = 0; i < 2; i++) {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/articles/${article.slug}/favorite`,
        headers: headers(reader),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<SingleArticleResponse>().article).toMatchObject({
        favorited: false,
        favoritesCount: 0,
      });
    }
  });

  it('makes following idempotent and restricts the feed to followed authors', async () => {
    const author = await register();
    const reader = await register();
    await createArticle(author);
    const profile = await app.inject(`/api/profiles/${author.username}`);
    expect(profile.json<ProfileResponse>().profile.following).toBe(false);
    const initialFeed = await app.inject({
      url: '/api/articles/feed',
      headers: headers(reader),
    });
    expect(initialFeed.json<MultipleArticlesResponse>().articlesCount).toBe(0);
    for (let i = 0; i < 2; i++) {
      const follow = await app.inject({
        method: 'POST',
        url: `/api/profiles/${author.username}/follow`,
        headers: headers(reader),
      });
      expect(follow.statusCode).toBe(200);
      expect(follow.json<ProfileResponse>().profile.following).toBe(true);
    }
    const feed = await app.inject({
      url: '/api/articles/feed',
      headers: headers(reader),
    });
    expect(feed.json<MultipleArticlesResponse>().articlesCount).toBe(1);
    const self = await app.inject({
      method: 'POST',
      url: `/api/profiles/${reader.username}/follow`,
      headers: headers(reader),
    });
    expect(self.statusCode).toBe(400);
    for (let i = 0; i < 2; i++) {
      const unfollow = await app.inject({
        method: 'DELETE',
        url: `/api/profiles/${author.username}/follow`,
        headers: headers(reader),
      });
      expect(unfollow.statusCode).toBe(200);
      expect(unfollow.json<ProfileResponse>().profile.following).toBe(false);
    }
    const finalFeed = await app.inject({
      url: '/api/articles/feed',
      headers: headers(reader),
    });
    expect(finalFeed.json<MultipleArticlesResponse>().articlesCount).toBe(0);
    expect((await app.inject('/api/profiles/missing')).statusCode).toBe(404);
  });

  it('creates/lists comments and enforces delete ownership and article association', async () => {
    const author = await register();
    const reader = await register();
    const outsider = await register();
    const article = await createArticle(author);
    const response = await app.inject({
      method: 'POST',
      url: `/api/articles/${article.slug}/comments`,
      headers: headers(reader),
      payload: { comment: { body: 'A useful article' } },
    });
    expect(response.statusCode).toBe(200);
    const comment = response.json<SingleCommentResponse>().comment;
    const list = await app.inject(`/api/articles/${article.slug}/comments`);
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      comments: [{ id: comment.id, body: 'A useful article' }],
    });
    const denied = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${article.slug}/comments/${comment.id}`,
      headers: headers(outsider),
    });
    expect(denied.statusCode).toBe(400);
    const secondArticle = await app.inject({
      method: 'POST',
      url: '/api/articles',
      headers: headers(author),
      payload: {
        article: { ...articleInput, title: 'Another article', tagList: [] },
      },
    });
    expect(secondArticle.statusCode).toBe(200);
    const secondSlug = secondArticle.json<SingleArticleResponse>().article.slug;
    const mismatch = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${secondSlug}/comments/${comment.id}`,
      headers: headers(author),
    });
    expect(mismatch.statusCode).toBe(400);
    const invalid = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${article.slug}/comments/not-a-number`,
      headers: headers(author),
    });
    expect(invalid.statusCode).toBe(400);
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${article.slug}/comments/${comment.id}`,
      headers: headers(reader),
    });
    expect(removed.statusCode).toBe(200);
    expect(
      (await app.inject(`/api/articles/${article.slug}/comments`)).json(),
    ).toEqual({ comments: [] });
    const own = await app.inject({
      method: 'POST',
      url: `/api/articles/${article.slug}/comments`,
      headers: headers(reader),
      payload: { comment: { body: 'Author can moderate' } },
    });
    const moderated = await app.inject({
      method: 'DELETE',
      url: `/api/articles/${article.slug}/comments/${own.json<SingleCommentResponse>().comment.id}`,
      headers: headers(author),
    });
    expect(moderated.statusCode).toBe(200);
  });
});
