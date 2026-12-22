import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { RequestContext } from './interfaces/request-context.interface';

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const storage = new AsyncLocalStorage<RequestContext>();

export function contextFrom(header: string | undefined): RequestContext {
  const match = header ? TRACEPARENT.exec(header.trim().toLowerCase()) : null;
  if (match && !/^0+$/.test(match[1])) return { traceId: match[1], spanId: hex(8) };
  return { traceId: hex(16), spanId: hex(8) };
}

export function runWithContext<T>(ctx: RequestContext, work: () => T): T {
  return storage.run(ctx, work);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

export function setContextTenant(tenantId: string): void {
  const ctx = storage.getStore();
  if (ctx) ctx.tenantId = tenantId;
}

export function outboundTraceparent(): string {
  const ctx = storage.getStore() ?? contextFrom(undefined);
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ctx = contextFrom(req.header('traceparent'));
  res.setHeader('traceparent', `00-${ctx.traceId}-${ctx.spanId}-01`);
  runWithContext(ctx, next);
}

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}
