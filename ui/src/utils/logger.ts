const isBrowser = typeof window !== 'undefined';

const shouldEmitDebugInfo = (): boolean => {
  if (!isBrowser) {
    return false;
  }

  return process.env.NODE_ENV === 'development' || process.env.NEXT_PUBLIC_DEBUG_LOGS === 'true';
};

export const logger = {
  debug: (...args: unknown[]): void => {
    if (shouldEmitDebugInfo()) {
      console.debug(...args);
    }
  },
  info: (...args: unknown[]): void => {
    if (shouldEmitDebugInfo()) {
      console.info(...args);
    }
  },
  warn: (...args: unknown[]): void => {
    console.warn(...args);
  },
  error: (...args: unknown[]): void => {
    console.error(...args);
  },
};

export default logger;
