import { FastifyRequest } from 'fastify';
import { User } from '../generated/prisma/client';

export type AuthenticatedRequest = FastifyRequest & { user: User };
export type GuestRequest = FastifyRequest & { user?: User | null };
