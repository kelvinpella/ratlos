import pino, { type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string): Logger {
  return pino({
    name: 'ratlos',
    level,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export function logError(logger: Logger, error: unknown, message: string): void {
  const err = error instanceof Error ? error : new Error(String(error), { cause: error });
  logger.error({ err }, message);
}
