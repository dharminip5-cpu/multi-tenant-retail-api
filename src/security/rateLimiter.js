import { RateLimitError } from '../errors.js';

/**
 * In-memory per-tenant token bucket rate limiter preventing noisy-neighbor
 * branches from exhausting shared API/database resources at 10x load.
 */
export class TenantRateLimiter {
  constructor(limitPerMinute = 600) {
    this.capacity = Math.max(1, limitPerMinute);
    this.refillPerMs = this.capacity / 60000;
    this.buckets = new Map();
  }

  consume(key) {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, lastRefill: now };
      this.buckets.set(key, bucket);
    } else {
      const elapsed = now - bucket.lastRefill;
      bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerMs);
      bucket.lastRefill = now;
    }

    if (bucket.tokens < 1) {
      const retryAfterSec = Math.max(1, Math.ceil((1 - bucket.tokens) / (this.refillPerMs * 1000)));
      throw new RateLimitError(retryAfterSec);
    }

    bucket.tokens -= 1;
    const remaining = Math.floor(bucket.tokens);
    const resetSec = Math.ceil((this.capacity - bucket.tokens) / (this.refillPerMs * 1000));
    return {
      limit: this.capacity,
      remaining,
      resetSec,
    };
  }
}
