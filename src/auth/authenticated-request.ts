import { Request } from 'express';
import { User } from '../generated/prisma/client';

export type AuthenticatedRequest = Request & { user: User };
export type GuestRequest = Request & { user?: User | null };
