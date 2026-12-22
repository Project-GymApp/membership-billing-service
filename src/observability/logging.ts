import { currentContext } from './correlation';
import type { LogContext } from './interfaces/log-context.interface';

const ALLOWED: ReadonlyArray<keyof LogContext> = ['tenantId', 'eventId', 'eventType', 'producer', 'reason', 'outcome', 'detail'];

export class Logger {
  constructor(private readonly scope: string) {}

  info(message: string, context: LogContext = {}): void {
    this.emit('info', message, context);
  }

  warn(message: string, context: LogContext = {}): void {
    this.emit('warn', message, context);
  }

  error(message: string, context: LogContext = {}): void {
    this.emit('error', message, context);
  }

  private emit(level: string, message: string, context: LogContext): void {
    const ctx = currentContext();
    const safe: Record<string, unknown> = { tenantId: ctx?.tenantId, correlationId: ctx?.traceId };
    for (const key of ALLOWED) {
      const value = context[key];
      if (value !== undefined) safe[key] = value;
    }
    const line = JSON.stringify({ level, scope: this.scope, message, ...safe, at: new Date().toISOString() });
    if (level === 'error') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  }
}

export function errorCode(err: unknown): string {
  return (err as { code?: string })?.code ?? (err as Error)?.name ?? 'unknown';
}
