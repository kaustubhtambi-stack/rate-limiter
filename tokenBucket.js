/**
 * Token Bucket rate limiter -- Express middleware backed by Redis.
 *
 * Each client (identified by req.ip or an API key) has a "bucket" of tokens.
 * Tokens refill at a fixed rate over time. Each request consumes 1 token.
 * If the bucket is empty, the request is rejected (429).
 *
 * Why this allows burstiness: if a client hasn't made requests in a while,
 * tokens accumulate (up to the bucket capacity), so they can burst up to
 * `capacity` requests immediately before being throttled.
 *
 * Atomicity: we use a Lua script executed via Redis EVAL. Redis guarantees
 * a Lua script runs as a single atomic operation -- no other client's
 * request can interleave between reading the current token count and
 * writing the updated one. This is what prevents race conditions when
 * multiple server instances hit the same Redis backend concurrently.
 */

const Redis = require('ioredis');

// Lua script: refill tokens based on elapsed time, then try to consume one.
// KEYS[1] = bucket key
// ARGV[1] = capacity (max tokens)
// ARGV[2] = refillRatePerSecond (tokens added per second)
// ARGV[3] = now (current unix time in ms, passed in so logic is testable/deterministic)
const TOKEN_BUCKET_SCRIPT = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refillRate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])

local bucket = redis.call("HMGET", key, "tokens", "lastRefill")
local tokens = tonumber(bucket[1])
local lastRefill = tonumber(bucket[2])

if tokens == nil then
  tokens = capacity
  lastRefill = now
end

local elapsedSeconds = math.max(0, (now - lastRefill) / 1000)
local refillAmount = elapsedSeconds * refillRate
tokens = math.min(capacity, tokens + refillAmount)

local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end

redis.call("HMSET", key, "tokens", tokens, "lastRefill", now)
redis.call("EXPIRE", key, 3600)

return {allowed, tokens}
`;

function createTokenBucketLimiter({ redisClient, capacity = 10, refillRatePerSecond = 1, keyPrefix = 'tb:' }) {
  // Cache the script load (EVALSHA would be even more efficient, but EVAL
  // with the inline script is simpler to read and still atomic).
  return async function tokenBucketMiddleware(req, res, next) {
    const clientId = req.ip || 'anonymous';
    const key = `${keyPrefix}${clientId}`;
    const now = Date.now();

    try {
      const [allowed, remaining] = await redisClient.eval(
        TOKEN_BUCKET_SCRIPT,
        1,
        key,
        capacity,
        refillRatePerSecond,
        now
      );

      res.setHeader('X-RateLimit-Limit', capacity);
      res.setHeader('X-RateLimit-Remaining', Math.floor(remaining));

      if (allowed === 1) {
        next();
      } else {
        res.status(429).json({ error: 'Too many requests. Bucket empty, try again shortly.' });
      }
    } catch (err) {
      // Fail-open on Redis errors so an outage doesn't take down the whole API.
      console.error('Token bucket limiter error:', err);
      next();
    }
  };
}

module.exports = { createTokenBucketLimiter };
