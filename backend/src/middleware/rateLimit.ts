import { Request, Response, NextFunction } from 'express';

interface LimiterOptions {
  windowMs: number;
  maxFailures: number;
  blockMs: number;
}

interface Bucket {
  failures: number;
  windowStart: number;
  blockedUntil: number;
}

/**
 * Small in-memory failure throttler for authentication endpoints. It is deliberately
 * bounded in scope: it protects a single backend process. Phase 2 may move counters
 * to a shared store if the deployment ever runs more than one server process.
 */
export class AttemptLimiter {
  private buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(private readonly options: LimiterOptions) {}

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.blockedUntil < now && now - bucket.windowStart > this.options.windowMs) {
        this.buckets.delete(key);
      }
    }
  }

  isBlocked(key: string): { blocked: boolean; retryAfterSeconds: number } {
    const now = Date.now();
    this.sweep(now);
    const bucket = this.buckets.get(key);
    if (!bucket) return { blocked: false, retryAfterSeconds: 0 };
    if (bucket.blockedUntil > now) {
      return { blocked: true, retryAfterSeconds: Math.ceil((bucket.blockedUntil - now) / 1000) };
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || now - existing.windowStart > this.options.windowMs) {
      this.buckets.set(key, { failures: 1, windowStart: now, blockedUntil: 0 });
      return;
    }
    existing.failures += 1;
    if (existing.failures >= this.options.maxFailures) {
      existing.blockedUntil = now + this.options.blockMs;
      existing.failures = 0;
      existing.windowStart = now;
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }
}

const limiters: AttemptLimiter[] = [];

export function createAttemptLimiter(options: LimiterOptions): AttemptLimiter {
  const limiter = new AttemptLimiter(options);
  limiters.push(limiter);
  return limiter;
}

/** Test helper: clears every limiter created through createAttemptLimiter. */
export function resetAllRateLimits(): void {
  for (const limiter of limiters) limiter.clear();
}

export function clientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').toString().slice(0, 64);
}

export function rateLimitResponse(res: Response, retryAfterSeconds: number): void {
  res.setHeader('Retry-After', String(Math.max(1, retryAfterSeconds)));
  res.status(429).json({
    error: 'Too many attempts. Please wait before trying again.',
    code: 'RATE_LIMITED',
    retryAfterSeconds: Math.max(1, retryAfterSeconds),
  });
}

export type Middleware = (req: Request, res: Response, next: NextFunction) => void;
