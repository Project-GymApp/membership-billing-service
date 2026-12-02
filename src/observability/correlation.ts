import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * W3C trace context, carried per request (FR-091, Constitution X).
 *
 * An incoming `traceparent` is adopted when well formed, otherwise one is
 * created. The trace id is the correlation id in every log line, is forwarded
 * on every outbound call, and goes into every envelope this service writes.
 * The tenant joins the context once a request has established one.
 */
export interface RequestContext {
  readonly traceId: string;
  readonly spanId: string;
  tenantId?: string;
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const storage = new AsyncLocalStorage<RequestContext>();

export function contextFrom(header: string | undefined): RequestContext {
  const match = header ? TRACEPARENT.exec(header.trim().toLowerCase()) : null;
  // An all-zero trace id is invalid per the spec; treat it as absent.
  if (match && !/^0+$/.test(match[1])) return { traceId: match[1], spanId: hex(8) };
  return { traceId: hex(16), spanId: hex(8) };
}

export function runWithContext<T>(ctx: RequestContext, work: () => T): T {
  return storage.run(ctx, work);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Records the tenant once established, so later log lines carry it. */
export function setContextTenant(tenantId: string): void {
  const ctx = storage.getStore();
  if (ctx) ctx.tenantId = tenantId;
}

/** The header to send on an outbound call or write into an envelope. */
export function outboundTraceparent(): string {
  const ctx = storage.getStore() ?? contextFrom(undefined);
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

/** Express middleware: every request runs inside its own context. */
export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ctx = contextFrom(req.header('traceparent'));
  res.setHeader('traceparent', `00-${ctx.traceId}-${ctx.spanId}-01`);
  runWithContext(ctx, next);
}

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}
