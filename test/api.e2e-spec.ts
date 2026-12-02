import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import {
  IncomingHttpHeaders,
  OutgoingHttpHeaders,
  Server,
  request as httpRequest,
} from 'node:http';
import { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import * as request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../src/prisma/prisma.service';
import { UserResponse } from '../src/user/dto/current-user.dto';
import {
  SingleArticleResponse,
  MultipleArticlesResponse,
} from '../src/articles/dto/article.dto';
import { SingleCommentResponse } from '../src/articles/comments/dto/comment.dto';
import { ProfileResponse } from '../src/profiles/dto/profile.dto';

type RawResponse = {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
};

describe('Conduit API with isolated SQLite', () => {
  let app: NestExpressApplication;
  let server: Server;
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
  const api = () => request(server);
  const json = <T>(response: { body: unknown }) => response.body as T;

  function raw(
    method: string,
    path: string,
    requestHeaders: OutgoingHttpHeaders = {},
    payload?: string | Buffer,
    { holdLastByte = false } = {},
  ): Promise<RawResponse> {
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path,
          headers: requestHeaders,
          agent: false,
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (text += chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text,
            }),
          );
        },
      );
      req.on('error', reject);
      if (
        payload === undefined &&
        requestHeaders['content-length'] === undefined &&
        requestHeaders['transfer-encoding'] === undefined
      ) {
        // Node adds Content-Length: 0 to bodyless POST/PUT unless both framing
        // headers are removed; these cases must reach the server with neither.
        req.removeHeader('content-length');
        req.removeHeader('transfer-encoding');
      }
      if (payload === undefined) {
        req.end();
      } else if (holdLastByte) {
        // Servers reject an oversized body as soon as the limit is crossed and
        // close the socket. Sending the final byte only after the rest has been
        // flushed lets the response arrive instead of a connection reset.
        req.write(payload.slice(0, -1), () =>
          setTimeout(() => req.end(payload.slice(-1)), 50),
        );
      } else {
        req.end(payload);
      }
    });
  }

  function expectErrorBody(
    response: { status: number; body: unknown },
    statusCode: number,
    error?: string,
  ) {
    expect(response.status).toBe(statusCode);
    const body = response.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      error === undefined
        ? ['message', 'statusCode']
        : ['error', 'message', 'statusCode'],
    );
    expect(body.statusCode).toBe(statusCode);
    expect(body.message).toBeDefined();
    if (error !== undefined) expect(body.error).toBe(error);
  }

  const expectRawError = (
    response: RawResponse,
    statusCode: number,
    error?: string,
  ) => {
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expectErrorBody(
      { status: response.status, body: JSON.parse(response.text) as unknown },
      statusCode,
      error,
    );
  };

  async function register(): Promise<Session> {
    const username = `reader-${sequence++}`;
    const email = `${username}@example.test`;
    const response = await api()
      .post('/api/users')
      .send({ user: { username, email, password: 'password123' } });
    expect(response.status).toBe(200);
    const { user } = json<UserResponse>(response);
    expect(user).not.toHaveProperty('password');
    return user;
  }

  async function createArticle(user: Session, input = articleInput) {
    const response = await api()
      .post('/api/articles')
      .set(headers(user))
      .send({ article: input });
    expect(response.status).toBe(200);
    return json<SingleArticleResponse>(response).article;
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
    prisma = app.get(PrismaService);
    server = app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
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
      if (server?.listening) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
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
    const response = await api().get('/api/tags');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ tags: [] });
    expect((await api().get('/api')).status).toBe(200);
    const schema = await api().get('/api-json');
    expect(schema.status).toBe(200);
    expect(json<{ openapi: string }>(schema).openapi).toMatch(/^3\./);
  });

  it('registers, logs in, and resolves a signed token', async () => {
    const user = await register();
    const login = await api()
      .post('/api/users/login')
      .send({ user: { email: user.email, password: 'password123' } });
    expect(login.status).toBe(200);
    const token = json<UserResponse>(login).user.token;
    const response = await api()
      .get('/api/user')
      .set({ authorization: `Token ${token}` });
    expect(response.status).toBe(200);
    expect(json<UserResponse>(response).user.email).toBe(user.email);
    expect(
      await prisma.user.findUniqueOrThrow({ where: { email: user.email } }),
    ).not.toHaveProperty('password', 'password123');
  });

  it('rejects incorrect login, missing/invalid/expired tokens and wrong schemes', async () => {
    const user = await register();
    const login = await api()
      .post('/api/users/login')
      .send({ user: { email: user.email, password: 'wrong-password' } });
    expect(login.status).toBe(401);
    const unknown = await api()
      .post('/api/users/login')
      .send({ user: { email: 'unknown@example.test', password: 'wrong' } });
    expect(unknown.status).toBe(401);
    const jwt = new JwtService({ secret });
    for (const authorization of [
      undefined,
      'Token invalid',
      `Bearer ${user.token}`,
      `Token ${jwt.sign({ sub: 999999 })}`,
      `Token ${jwt.sign({ sub: 1 }, { expiresIn: -1 })}`,
      `Token ${new JwtService({ secret: 'other-secret' }).sign({ sub: 1 })}`,
    ]) {
      const response = await api()
        .get('/api/user')
        .set(authorization ? { authorization } : {});
      expect(response.status).toBe(401);
    }
    expect(
      (await api().post('/api/articles').send({ article: articleInput }))
        .status,
    ).toBe(401);
    expect(
      (await api().get('/api/articles').set({ authorization: 'Token invalid' }))
        .status,
    ).toBe(200);
  });

  it('rejects duplicate emails and updates public user information', async () => {
    const user = await register();
    const other = await register();
    const duplicate = await api()
      .post('/api/users')
      .send({
        user: {
          username: 'duplicate',
          email: user.email,
          password: 'password123',
        },
      });
    expect(duplicate.status).toBe(400);
    const conflict = await api()
      .put('/api/user')
      .set(headers(user))
      .send({ user: { email: other.email } });
    expect(conflict.status).toBe(400);
    const updated = await api()
      .put('/api/user')
      .set(headers(user))
      .send({
        user: {
          username: 'updated',
          bio: 'A reader',
          image: 'https://example.test/avatar.png',
        },
      });
    expect(updated.status).toBe(200);
    expect(json<UserResponse>(updated).user).toMatchObject({
      username: 'updated',
      bio: 'A reader',
    });
    const unchanged = await api()
      .put('/api/user')
      .set(headers(user))
      .send({ user: {} });
    expect(unchanged.status).toBe(200);
    expect(json<UserResponse>(unchanged).user.image).toBe(
      'https://example.test/avatar.png',
    );
  });

  it('creates, reads, filters and updates articles and lists sorted tags', async () => {
    const author = await register();
    const article = await createArticle(author);
    expect(article.tagList).toEqual(['agents', 'testing']);
    const tags = await api().get('/api/tags');
    expect(tags.body).toEqual({ tags: ['agents', 'testing'] });
    const get = await api().get(`/api/articles/${article.slug}`);
    expect(get.status).toBe(200);
    expect(json<SingleArticleResponse>(get).article.author.following).toBe(
      false,
    );
    const list = await api().get(
      `/api/articles?author=${author.username}&tag=agents&limit=1&offset=0`,
    );
    expect(list.status).toBe(200);
    expect(json<MultipleArticlesResponse>(list).articlesCount).toBe(1);
    expect(json<MultipleArticlesResponse>(list).articles).toHaveLength(1);
    const empty = await api().get('/api/articles?tag=missing');
    expect(json<MultipleArticlesResponse>(empty).articlesCount).toBe(0);
    const update = await api()
      .put(`/api/articles/${article.slug}`)
      .set(headers(author))
      .send({
        article: {
          title: 'Revised title',
          description: 'Revised description',
          body: 'Revised body',
        },
      });
    expect(update.status).toBe(200);
    expect(json<SingleArticleResponse>(update).article.body).toBe(
      'Revised body',
    );
    const unchanged = await api()
      .put(`/api/articles/${article.slug}`)
      .set(headers(author))
      .send({ article: {} });
    expect(unchanged.status).toBe(200);
    expect(json<SingleArticleResponse>(unchanged).article.title).toBe(
      'Revised title',
    );
  });

  it('enforces authorship and returns not-found for missing/deleted articles', async () => {
    const author = await register();
    const other = await register();
    const article = await createArticle(author);
    const duplicate = await api()
      .post('/api/articles')
      .set(headers(author))
      .send({ article: articleInput });
    expect(duplicate.status).toBe(400);
    for (const method of ['PUT', 'DELETE'] as const) {
      const response =
        method === 'PUT'
          ? await api()
              .put(`/api/articles/${article.slug}`)
              .set(headers(other))
              .send({ article: { body: 'unauthorized' } })
          : await api()
              .delete(`/api/articles/${article.slug}`)
              .set(headers(other));
      expect(response.status).toBe(400);
    }
    expect((await api().get('/api/articles/missing')).status).toBe(404);
    expect(
      (await api().delete(`/api/articles/${article.slug}`).set(headers(author)))
        .status,
    ).toBe(200);
    expect((await api().get(`/api/articles/${article.slug}`)).status).toBe(404);
  });

  it('makes favorites idempotent and filters by the favoriting user', async () => {
    const author = await register();
    const reader = await register();
    const article = await createArticle(author);
    for (let i = 0; i < 2; i++) {
      const response = await api()
        .post(`/api/articles/${article.slug}/favorite`)
        .set(headers(reader));
      expect(response.status).toBe(200);
      expect(json<SingleArticleResponse>(response).article).toMatchObject({
        favorited: true,
        favoritesCount: 1,
      });
    }
    const list = await api()
      .get(`/api/articles?favorited=${reader.username}`)
      .set(headers(reader));
    expect(json<MultipleArticlesResponse>(list).articlesCount).toBe(1);
    for (let i = 0; i < 2; i++) {
      const response = await api()
        .delete(`/api/articles/${article.slug}/favorite`)
        .set(headers(reader));
      expect(response.status).toBe(200);
      expect(json<SingleArticleResponse>(response).article).toMatchObject({
        favorited: false,
        favoritesCount: 0,
      });
    }
  });

  it('makes following idempotent and restricts the feed to followed authors', async () => {
    const author = await register();
    const reader = await register();
    await createArticle(author);
    const profile = await api().get(`/api/profiles/${author.username}`);
    expect(json<ProfileResponse>(profile).profile.following).toBe(false);
    const initialFeed = await api()
      .get('/api/articles/feed')
      .set(headers(reader));
    expect(json<MultipleArticlesResponse>(initialFeed).articlesCount).toBe(0);
    for (let i = 0; i < 2; i++) {
      const follow = await api()
        .post(`/api/profiles/${author.username}/follow`)
        .set(headers(reader));
      expect(follow.status).toBe(200);
      expect(json<ProfileResponse>(follow).profile.following).toBe(true);
    }
    const feed = await api().get('/api/articles/feed').set(headers(reader));
    expect(json<MultipleArticlesResponse>(feed).articlesCount).toBe(1);
    const self = await api()
      .post(`/api/profiles/${reader.username}/follow`)
      .set(headers(reader));
    expect(self.status).toBe(400);
    for (let i = 0; i < 2; i++) {
      const unfollow = await api()
        .delete(`/api/profiles/${author.username}/follow`)
        .set(headers(reader));
      expect(unfollow.status).toBe(200);
      expect(json<ProfileResponse>(unfollow).profile.following).toBe(false);
    }
    const finalFeed = await api()
      .get('/api/articles/feed')
      .set(headers(reader));
    expect(json<MultipleArticlesResponse>(finalFeed).articlesCount).toBe(0);
    expect((await api().get('/api/profiles/missing')).status).toBe(404);
  });

  it('creates/lists comments and enforces delete ownership and article association', async () => {
    const author = await register();
    const reader = await register();
    const outsider = await register();
    const article = await createArticle(author);
    const response = await api()
      .post(`/api/articles/${article.slug}/comments`)
      .set(headers(reader))
      .send({ comment: { body: 'A useful article' } });
    expect(response.status).toBe(200);
    const comment = json<SingleCommentResponse>(response).comment;
    const list = await api().get(`/api/articles/${article.slug}/comments`);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({
      comments: [{ id: comment.id, body: 'A useful article' }],
    });
    const denied = await api()
      .delete(`/api/articles/${article.slug}/comments/${comment.id}`)
      .set(headers(outsider));
    expect(denied.status).toBe(400);
    const secondArticle = await api()
      .post('/api/articles')
      .set(headers(author))
      .send({
        article: { ...articleInput, title: 'Another article', tagList: [] },
      });
    expect(secondArticle.status).toBe(200);
    const secondSlug = json<SingleArticleResponse>(secondArticle).article.slug;
    const mismatch = await api()
      .delete(`/api/articles/${secondSlug}/comments/${comment.id}`)
      .set(headers(author));
    expect(mismatch.status).toBe(400);
    const invalid = await api()
      .delete(`/api/articles/${article.slug}/comments/not-a-number`)
      .set(headers(author));
    expect(invalid.status).toBe(400);
    const removed = await api()
      .delete(`/api/articles/${article.slug}/comments/${comment.id}`)
      .set(headers(reader));
    expect(removed.status).toBe(200);
    expect(
      (await api().get(`/api/articles/${article.slug}/comments`)).body,
    ).toEqual({ comments: [] });
    const own = await api()
      .post(`/api/articles/${article.slug}/comments`)
      .set(headers(reader))
      .send({ comment: { body: 'Author can moderate' } });
    const moderated = await api()
      .delete(
        `/api/articles/${article.slug}/comments/${json<SingleCommentResponse>(own).comment.id}`,
      )
      .set(headers(author));
    expect(moderated.status).toBe(200);
  });

  // These cases pin the HTTP behavior observed on the original platform so a
  // platform change cannot silently alter status codes, routing or error
  // shapes. Some expectations record pre-existing defects (500s) on purpose.
  describe('HTTP platform compatibility', () => {
    const MiB = 1048576;
    const loginBody = (size: number) => {
      const prefix =
        '{"user":{"email":"nobody@example.test","password":"x","pad":"';
      const suffix = '"}}';
      return prefix + 'a'.repeat(size - prefix.length - suffix.length) + suffix;
    };
    const assetPath = (html: string, page: string, file: string) => {
      const ref = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
        .map((match) => match[1])
        .find((value) => value.endsWith(file));
      expect(ref).toBeDefined();
      return new URL(ref as string, `http://localhost${page}`).pathname;
    };

    it('routes /articles/feed before /articles/:slug', async () => {
      const author = await register();
      const reader = await register();
      const article = await createArticle(author, {
        ...articleInput,
        title: 'Feed',
      });
      expect(article.slug).toBe('feed');
      expectErrorBody(await api().get('/api/articles/feed'), 401);
      const feed = await api().get('/api/articles/feed').set(headers(reader));
      expect(feed.status).toBe(200);
      expect(feed.body).toEqual({ articles: [], articlesCount: 0 });
      expectErrorBody(await api().get('/api/articles/Feed'), 404);
    });

    it('accepts bodyless POST, PUT and DELETE with or without a JSON content type', async () => {
      const author = await register();
      const reader = await register();
      const variants: Record<string, OutgoingHttpHeaders> = {
        'no content type or length': {},
        'content length 0': { 'content-length': '0' },
        'JSON content type, content length 0': {
          'content-type': 'application/json',
          'content-length': '0',
        },
        'JSON content type, no content length': {
          'content-type': 'application/json',
        },
      };
      for (const [name, variant] of Object.entries(variants)) {
        const article = await createArticle(author, {
          ...articleInput,
          title: `Bodyless ${name}`,
        });
        const auth = { ...variant, ...headers(reader) };
        const favorite = await raw(
          'POST',
          `/api/articles/${article.slug}/favorite`,
          auth,
        );
        expect([name, favorite.status]).toEqual([name, 200]);
        expect(JSON.parse(favorite.text)).toMatchObject({
          article: { favorited: true, favoritesCount: 1 },
        });
        const unfavorite = await raw(
          'DELETE',
          `/api/articles/${article.slug}/favorite`,
          auth,
        );
        expect([name, unfavorite.status]).toEqual([name, 200]);
        expect(JSON.parse(unfavorite.text)).toMatchObject({
          article: { favorited: false, favoritesCount: 0 },
        });
        const follow = await raw(
          'POST',
          `/api/profiles/${author.username}/follow`,
          auth,
        );
        expect([name, follow.status]).toEqual([name, 200]);
        expect(JSON.parse(follow.text)).toMatchObject({
          profile: { following: true },
        });
        const unfollow = await raw(
          'DELETE',
          `/api/profiles/${author.username}/follow`,
          auth,
        );
        expect([name, unfollow.status]).toEqual([name, 200]);
        expect(JSON.parse(unfollow.text)).toMatchObject({
          profile: { following: false },
        });
        // Pre-existing: the handler expects a user object and fails without one.
        expectRawError(await raw('PUT', '/api/user', auth), 500);
        expectRawError(await raw('POST', '/api/users/login', variant), 401);
        const removed = await raw('DELETE', `/api/articles/${article.slug}`, {
          ...variant,
          ...headers(author),
        });
        expect([name, removed.status]).toEqual([name, 200]);
        expect((await api().get(`/api/articles/${article.slug}`)).status).toBe(
          404,
        );
      }
    });

    it('rejects malformed JSON with 400 and passes JSON scalars to handlers', async () => {
      const user = await register();
      const send = (path: string, body: string) =>
        api().post(path).set('Content-Type', 'application/json').send(body);
      expectErrorBody(await send('/api/users/login', '{"user":'), 400);
      expectErrorBody(await send('/api/users/login', 'not json'), 400);
      expectErrorBody(await send('/api/users/login', '   '), 400);
      expectErrorBody(await send('/api/nope', '{"user":'), 400);
      expectErrorBody(
        await api()
          .delete('/api/articles/missing/favorite')
          .set(headers(user))
          .set('Content-Type', 'application/json')
          .send('{x}'),
        400,
      );
      for (const scalar of ['null', '123', 'true', '"text"', '[]']) {
        expectErrorBody(await send('/api/users/login', scalar), 401);
      }
      for (const scalar of ['null', '[]']) {
        expectErrorBody(await send('/api/users', scalar), 500);
      }
      for (const poisoned of [
        '{"__proto__":{"admin":true}}',
        '{"user":{"__proto__":{"admin":true}}}',
        '{"constructor":{"prototype":{"admin":true}}}',
      ]) {
        const response = await send('/api/users/login', poisoned);
        expect([poisoned, response.status]).toEqual([poisoned, 400]);
        expectErrorBody(response, 400);
      }
      expectErrorBody(
        await send('/api/users/login', '{"constructor":{"admin":true}}'),
        401,
      );
      // Request Content-Encoding is not decoded: compressed bytes are not JSON.
      const compressed = gzipSync(JSON.stringify({ user: {} }));
      expectRawError(
        await raw(
          'POST',
          '/api/users/login',
          {
            'content-type': 'application/json',
            'content-encoding': 'gzip',
            'content-length': String(compressed.length),
          },
          compressed,
        ),
        400,
      );
      expectRawError(
        await raw(
          'POST',
          '/api/users/login',
          {
            'content-type': 'application/json',
            'content-encoding': 'unknown',
            'content-length': '2',
          },
          '{}',
        ),
        401,
      );
    });

    it('requires a body when a JSON content type other than bare application/json is sent', async () => {
      const user = await register();
      const cases: [string, string, OutgoingHttpHeaders][] = [
        [
          'POST',
          '/api/users/login',
          { 'content-type': 'application/json; charset=utf-8' },
        ],
        [
          'POST',
          '/api/users/login',
          {
            'content-type': 'application/json; charset=utf-8',
            'content-length': '0',
          },
        ],
        [
          'POST',
          '/api/users/login',
          { 'content-type': 'Application/JSON', 'content-length': '0' },
        ],
        [
          'PUT',
          '/api/user',
          {
            ...headers(user),
            'content-type': 'application/json; charset=utf-8',
            'content-length': '0',
          },
        ],
        [
          'DELETE',
          '/api/articles/missing',
          {
            'content-type': 'application/json; charset=utf-8',
            'content-length': '0',
          },
        ],
      ];
      for (const [method, path, requestHeaders] of cases) {
        const label = `${method} ${JSON.stringify(requestHeaders['content-type'])}`;
        const response = await raw(method, path, requestHeaders);
        expect([label, response.status]).toEqual([label, 400]);
        expectRawError(response, 400);
      }
    });

    it('decodes bodies as UTF-8 whatever charset is declared', async () => {
      const login = (contentType: string, payload: string | Buffer) =>
        raw(
          'POST',
          '/api/users/login',
          {
            'content-type': contentType,
            'content-length': String(Buffer.byteLength(payload)),
          },
          payload,
        );
      for (const contentType of [
        'application/json; charset=latin1',
        'application/json; charset=utf-16',
        'application/json; charset=unknown',
      ]) {
        const response = await login(contentType, '{}');
        expect([contentType, response.status]).toEqual([contentType, 401]);
      }
      for (const contentType of [
        'text/plain; charset=utf-16',
        'text/plain; charset=unknown',
        'application/x-www-form-urlencoded; charset=latin1',
        'application/x-www-form-urlencoded; charset=unknown',
      ]) {
        const response = await login(contentType, 'a=1');
        expect([contentType, response.status]).toEqual([contentType, 401]);
      }
      expectRawError(await login('application/json', '\ufeff{}'), 401);
      const manyFields = Array.from({ length: 1500 }, (_, i) => `k${i}=1`);
      expectRawError(
        await login('application/x-www-form-urlencoded', manyFields.join('&')),
        401,
      );
      // Invalid UTF-8 in a plain-text body no longer matches its byte length.
      expectRawError(
        await login('text/plain', Buffer.from([0x61, 0xff, 0x62])),
        400,
      );
    });
    it('returns 415 for unsupported content types and accepts JSON, text and flat forms', async () => {
      const user = await register();
      const credentials = JSON.stringify({
        user: { email: user.email, password: 'wrong-password' },
      });
      for (const type of [
        'text/xml',
        'application/xml',
        'text/html',
        'multipart/form-data; boundary=x',
        'application/vnd.api+json',
        'application/json-patch+json',
        'application/octet-stream',
      ]) {
        const response = await api()
          .post('/api/users/login')
          .set('Content-Type', type)
          .send(credentials);
        expect([type, response.status]).toEqual([type, 415]);
        expectErrorBody(response, 415);
      }
      expectRawError(
        await raw(
          'POST',
          '/api/users/login',
          { 'content-length': String(credentials.length) },
          credentials,
        ),
        415,
      );
      expectRawError(
        await raw(
          'POST',
          '/api/users/login',
          { 'content-type': '', 'content-length': '2' },
          '{}',
        ),
        415,
      );
      expectRawError(
        await raw('POST', '/api/users/login', {
          'content-type': 'text/xml',
          'content-length': '0',
        }),
        415,
      );
      expectRawError(
        await raw('DELETE', '/api/articles/missing/favorite', {
          ...headers(user),
          'content-type': 'text/xml',
        }),
        415,
      );
      expectRawError(
        await raw(
          'DELETE',
          '/api/articles/missing/favorite',
          { 'content-length': '3' },
          'abc',
        ),
        415,
      );
      // The content type is checked before authentication.
      expectRawError(
        await raw(
          'DELETE',
          '/api/articles/missing/favorite',
          { 'content-type': 'text/xml', 'content-length': '3' },
          '<a>',
        ),
        415,
      );

      for (const type of [
        'application/json',
        'application/json; charset=utf-8',
        'application/json;charset=utf-8',
        'Application/JSON',
      ]) {
        const response = await api()
          .post('/api/users/login')
          .set('Content-Type', type)
          .send(credentials);
        expect([type, response.status]).toEqual([type, 401]);
      }
      const form = `user[email]=${encodeURIComponent(user.email)}&user[password]=password123`;
      const flatForm = await api()
        .post('/api/users/login')
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send(form);
      expectErrorBody(flatForm, 401);
      expectErrorBody(
        await api()
          .post('/api/users')
          .set('Content-Type', 'application/x-www-form-urlencoded')
          .send(
            'user[username]=form&user[email]=form@example.test&user[password]=password123',
          ),
        500,
      );
      expectErrorBody(
        await api()
          .post('/api/users/login')
          .set('Content-Type', 'text/plain')
          .send(credentials),
        401,
      );
      expectErrorBody(
        await api()
          .post('/api/users')
          .set('Content-Type', 'text/plain')
          .send(
            JSON.stringify({
              user: {
                username: 'text',
                email: 'text@example.test',
                password: 'password123',
              },
            }),
          ),
        500,
      );
      const textEmpty = await raw('POST', '/api/users/login', {
        'content-type': 'text/plain',
        'content-length': '0',
      });
      expectRawError(textEmpty, 401);

      const getWithBody = await raw(
        'GET',
        '/api/tags',
        { 'content-type': 'text/xml', 'content-length': '3' },
        '<a>',
      );
      expect(getWithBody.status).toBe(200);
      for (const method of ['GET', 'HEAD']) {
        const ignored = await raw(
          method,
          '/api/tags',
          { 'content-type': 'application/json', 'content-length': '3' },
          '{x}',
        );
        expect([method, ignored.status]).toEqual([method, 200]);
      }
      expectRawError(
        await raw(
          'POST',
          '/api/nope',
          { 'content-type': 'text/xml', 'content-length': '3' },
          '<a>',
        ),
        404,
        'Not Found',
      );
      expectRawError(
        await raw(
          'PATCH',
          '/api/user',
          {
            ...headers(user),
            'content-type': 'text/xml',
            'content-length': '3',
          },
          '<a>',
        ),
        404,
        'Not Found',
      );
    });

    it('accepts bodies up to exactly 1 MiB and rejects larger ones with 413', async () => {
      const exact = loginBody(MiB);
      const over = loginBody(MiB + 1);
      expect(Buffer.byteLength(exact)).toBe(MiB);
      expect(Buffer.byteLength(over)).toBe(MiB + 1);
      expectErrorBody(
        await api()
          .post('/api/users/login')
          .set('Content-Type', 'application/json')
          .send(exact),
        401,
      );
      const chunked = {
        'content-type': 'application/json; charset=utf-8',
        'transfer-encoding': 'chunked',
      };
      expectRawError(
        await raw('POST', '/api/users/login', chunked, exact, {
          holdLastByte: true,
        }),
        401,
      );
      expectRawError(
        await raw('POST', '/api/users/login', chunked, over, {
          holdLastByte: true,
        }),
        413,
      );
      expectRawError(
        await raw('POST', '/api/nope', chunked, over, { holdLastByte: true }),
        413,
      );
      for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
        const response = await raw(
          'POST',
          '/api/users/login',
          { 'content-type': type, 'transfer-encoding': 'chunked' },
          'a='.padEnd(MiB + 1, 'a'),
          { holdLastByte: true },
        );
        expect([type, response.status]).toEqual([type, 413]);
        expectRawError(response, 413);
      }
    });

    it('answers 413 for a declared Content-Length over 1 MiB without reading the body', async () => {
      expectRawError(
        await raw(
          'POST',
          '/api/users/login',
          { 'content-type': 'application/json', 'content-length': '2000000' },
          '{}',
        ),
        413,
      );
    });

    // Approved behavior change: Fastify answered 415 because the bare
    // application/json Content-Type of a chunked request was discarded.
    it('accepts chunked JSON bodies with a bare application/json content type', async () => {
      const username = `chunked${randomBytes(4).toString('hex')}`;
      const response = await raw(
        'POST',
        '/api/users',
        { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        JSON.stringify({
          user: {
            username,
            email: `${username}@example.test`,
            password: 'password123',
          },
        }),
      );
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toMatchObject({ user: { username } });
    });

    it('applies CORS to simple, preflight and error responses', async () => {
      const origin = 'https://example.test';
      const simple = await api().get('/api/tags').set('Origin', origin);
      expect(simple.status).toBe(200);
      expect(simple.headers['access-control-allow-origin']).toBe('*');
      expect(simple.headers.vary).toBeUndefined();
      const preflight = await api()
        .options('/api/articles')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(preflight.status).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('*');
      expect(preflight.headers['access-control-allow-methods']).toBe(
        'GET,HEAD,POST',
      );
      expect(preflight.headers['access-control-allow-headers']).toBe(
        'authorization,content-type',
      );
      expect(preflight.headers.vary).toBe('Access-Control-Request-Headers');
      expect(preflight.text).toBe('');
      const unknownRoute = await api()
        .options('/api/nope')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'GET');
      expect(unknownRoute.status).toBe(204);
      expect(unknownRoute.headers['access-control-allow-origin']).toBe('*');
      expect(unknownRoute.headers['access-control-allow-methods']).toBe(
        'GET,HEAD,POST',
      );
      for (const preflightHeaders of [
        {},
        { Origin: origin },
        { 'Access-Control-Request-Method': 'GET' },
      ]) {
        const invalid = await api().options('/api/tags').set(preflightHeaders);
        expect(invalid.status).toBe(400);
        expect(invalid.headers['content-type']).toMatch(/^text\/plain/);
        expect(invalid.text).toBe('Invalid Preflight Request');
        expect(invalid.headers['access-control-allow-origin']).toBe('*');
      }
      const unauthorized = await api().get('/api/user').set('Origin', origin);
      expectErrorBody(unauthorized, 401);
      expect(unauthorized.headers['access-control-allow-origin']).toBe('*');
    });

    it('returns 404 for unknown routes and unsupported methods without Allow', async () => {
      for (const [method, path] of [
        ['GET', '/api/nope'],
        ['POST', '/api/nope'],
        ['GET', '/'],
        ['PATCH', '/api/tags'],
        ['POST', '/api/tags'],
        ['DELETE', '/api/tags'],
      ] as const) {
        const response = await raw(method, path);
        expect([method, path, response.status]).toEqual([method, path, 404]);
        expect(response.headers.allow).toBeUndefined();
        expectRawError(response, 404, 'Not Found');
      }
    });

    it('matches paths case-sensitively and strictly', async () => {
      const user = await register();
      const article = await createArticle(user);
      for (const path of [
        '/API/tags',
        '/api/Tags',
        '/api/tags/',
        '/api//tags',
        '/api/articles/feed/',
        `/api/articles/${article.slug}/`,
        `/api/profiles/${user.username}/`,
        '/api/user/',
        '/api-json/',
        '/API-JSON',
      ]) {
        const response = await api().get(path).set(headers(user));
        expect([path, response.status]).toEqual([path, 404]);
        expectErrorBody(response, 404, 'Not Found');
      }
      expect((await api().get('/api/articles/')).status).toBe(404);
      const head = await raw('HEAD', '/api/tags');
      expect(head.status).toBe(200);
      expect(head.headers['content-type']).toMatch(/^application\/json/);
      expect(head.text).toBe('');
    });

    it('parses query strings without nesting and keeps repeated keys', async () => {
      const author = await register();
      await createArticle(author);
      await createArticle(author, {
        ...articleInput,
        title: 'Untagged',
        tagList: [],
      });
      const count = async (query: string) => {
        const response = await api().get(`/api/articles?${query}`);
        expect([query, response.status]).toEqual([query, 200]);
        return json<MultipleArticlesResponse>(response).articlesCount;
      };
      expect(await count('tag=agents')).toBe(1);
      expect(await count('tag=%61gents')).toBe(1);
      expect(await count('tag[]=agents')).toBe(2);
      expect(await count('tag[0]=agents')).toBe(2);
      expect(await count('author[name]=nobody')).toBe(2);
      const page = await api().get('/api/articles?limit=1&offset=1');
      expect(json<MultipleArticlesResponse>(page)).toMatchObject({
        articlesCount: 2,
        articles: [expect.anything()],
      });
      // Pre-existing: repeated keys arrive as arrays, which the service rejects.
      expectErrorBody(
        await api().get('/api/articles?tag=agents&tag=testing'),
        500,
      );
      expectErrorBody(await api().get('/api/articles?limit=1&limit=2'), 500);
      const bracketQuery = await api().post(
        `/api/users/login?user[email]=${encodeURIComponent(author.email)}&user[password]=password123`,
      );
      expectErrorBody(bracketQuery, 401);
    });

    it('keeps error response shapes and authentication schemes', async () => {
      const user = await register();
      const unauthorized = await api().get('/api/user');
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.body).toEqual({
        message: 'Unauthorized',
        statusCode: 401,
      });
      expectErrorBody(
        await api()
          .get('/api/user')
          .set({ authorization: `Bearer ${user.token}` }),
        401,
      );
      expect(
        (
          await api()
            .get('/api/user')
            .set({ authorization: `token ${user.token}` })
        ).status,
      ).toBe(200);
      expectErrorBody(await api().get('/api/articles/missing'), 404);
      expectErrorBody(await api().get('/api/profiles/missing'), 404);
      expectErrorBody(
        await api()
          .delete('/api/articles/missing/comments/not-a-number')
          .set(headers(user)),
        400,
        'Bad Request',
      );
      expectErrorBody(
        await api()
          .post(`/api/profiles/${user.username}/follow`)
          .set(headers(user)),
        400,
        'Bad Request',
      );
      const failure = await api().get('/api/articles?limit=abc');
      expectErrorBody(failure, 500);
      expect(failure.body).toMatchObject({ message: 'Internal server error' });
    });

    it('sends only the expected headers on JSON responses', async () => {
      const response = await api().get('/api/tags');
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe(
        'application/json; charset=utf-8',
      );
      expect(
        Object.keys(response.headers)
          .filter(
            (name) => !['connection', 'keep-alive', 'date'].includes(name),
          )
          .sort(),
      ).toEqual([
        'access-control-allow-origin',
        'content-length',
        'content-type',
      ]);
      const conditional = await api()
        .get('/api/tags')
        .set('If-None-Match', '*');
      expect(conditional.status).toBe(200);
      expect(conditional.body).toEqual({ tags: [] });
    });

    it('serves Swagger UI with its assets and the OpenAPI documents', async () => {
      for (const page of ['/api', '/api/']) {
        const ui = await raw('GET', page);
        expect([page, ui.status]).toEqual([page, 200]);
        expect(ui.headers['content-type']).toMatch(/^text\/html/);
        expect(ui.text).toContain('<div id="swagger-ui"></div>');
        for (const [file, type] of [
          ['swagger-ui.css', /^text\/css/],
          ['swagger-ui-bundle.js', /javascript/],
          ['swagger-ui-standalone-preset.js', /javascript/],
          ['swagger-ui-init.js', /javascript/],
        ] as const) {
          const path = assetPath(ui.text, page, file);
          expect(path).toBe(`/api/${file}`);
          const asset = await raw('GET', path);
          expect([path, asset.status]).toEqual([path, 200]);
          expect(asset.headers['content-type']).toMatch(type);
          expect(asset.text.length).toBeGreaterThan(1000);
        }
      }
      const init = await raw('GET', '/api/swagger-ui-init.js');
      expect(init.text).toContain('"openapi": "3.0.0"');
      const schema = await api().get('/api-json');
      expect(schema.status).toBe(200);
      expect(schema.headers['content-type']).toMatch(/^application\/json/);
      const document = json<{
        openapi: string;
        paths: Record<string, unknown>;
        components: { securitySchemes: Record<string, unknown> };
      }>(schema);
      expect(document.openapi).toMatch(/^3\./);
      expect(document.paths).toHaveProperty(['/articles/feed']);
      expect(document.paths).toHaveProperty(['/articles/{slug}']);
      expect(document.components.securitySchemes.bearer).toEqual({
        type: 'apiKey',
        in: 'header',
        name: 'Authorization',
        description: 'Token <JWT>',
      });
      const yaml = await raw('GET', '/api-yaml');
      expect(yaml.status).toBe(200);
      expect(yaml.headers['content-type']).toMatch(/yaml/);
      expect(yaml.text).toMatch(/^openapi: 3\./);
      expectErrorBody(await api().get('/api/nope.css'), 404, 'Not Found');
    });
  });
});
