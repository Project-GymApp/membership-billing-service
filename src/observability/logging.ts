import { currentContext } from './correlation';

/**
 * Structured logs carrying tenant and correlation id (Constitution X, FR-029).
 *
 * The logger is given identifiers, never an event: a description, a display
 * name or any payload value must not reach a log line. Anything not on the
 * list below is dropped rather than trusted.
 */
export interface LogContext {
  readonly tenantId?: string;
  readonly eventId?: string;
  readonly eventType?: string;
  readonly producer?: string;
  readonly reason?: string;
  readonly outcome?: string;
  readonly detail?: string;
}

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

/** Error codes are safe to log; messages may interpolate connection details or values. */
export function errorCode(err: unknown): string {
  return (err as { code?: string })?.code ?? (err as Error)?.name ?? 'unknown';
}
