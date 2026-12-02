import { ArticlesService } from './articles.service';
import { PrismaService } from '../prisma/prisma.service';

describe('article pagination', () => {
  const service = new ArticlesService({} as PrismaService);
  it('defaults to and caps pages at 20 articles', () => {
    expect(service.limit({ offset: 0, limit: 5 })).toBe(5);
    expect(service.limit({ offset: 0, limit: 100 })).toBe(20);
    expect(
      service.limit({ offset: 0 } as Parameters<typeof service.limit>[0]),
    ).toBe(20);
  });
});
