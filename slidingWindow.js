/**
 * Sliding Window rate limiter -- Express middleware backed by Redis.
 *
 * Unlike fixed-window counters (which reset hard at e.g. minute boundaries
 * and let a client send 2x the limit by timing requests around the
 * boundary -- the "fixed-window boundary burst" problem), this approach
 * keeps a rolling log of request timestamps per client and only counts
 * requests within the last `windowMs` milliseconds. This is smoother and
 * closes the boundary-burst loophole, at the cost of more memory
 * (storing timestamps instead of one integer).
 *
 * Implementation: a Redis Sorted Set (ZSET) per client, where the score
 * and member are both the request timestamp. On each request we:
 *   1. Remove entries older than the window (ZREMRANGEBYSCORE)
 *   2. Count remaining entries (ZCARD)
 *   3. If under the limit, add the new timestamp (ZADD) and allow
 * All of this runs inside a single Lua script for atomicity, so two
 * concurrent requests from the same client can't both read "9 requests
 * so far" and both add a 10th when the limit is 10.
 *
 * Clock skew note: timestamps are generated on whichever server instance
 * handles the request. If server clocks drift relative to each other,
 * windows can be slightly inconsistent across instances. Mitigation:
 * use Redis's own TIME command (server-side clock) instead of trusting
 * each app server's local clock -- done below via redis.call('TIME').
 */

const Redis = require('ioredis');

// KEYS[1] = sorted set key for this client
// ARGV[1] = windowMs
// ARGV[2] = maxRequests
const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local windowMs = tonumber(ARGV[1])
local maxRequests = tonumber(ARGV[2])

local time = redis.call("TIME")
local nowMs = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

local windowStart = nowMs - windowMs
redis.call("ZREMRANGEBYSCORE", key, 0, windowStart)

local currentCount = redis.call("ZCARD", key)

local allowed = 0
if currentCount < maxRequests then
  redis.call("ZADD", key, nowMs, nowMs .. "-" .. math.random(1, 1000000))
  allowed = 1
  currentCount = currentCount + 1
end

redis.call("PEXPIRE", key, windowMs)

return {allowed, maxRequests - currentCount}
`;

function createSlidingWindowLimiter({ redisClient, windowMs = 60000, maxRequests = 10, keyPrefix = 'sw:' }) {
  return async function slidingWindowMiddleware(req, res, next) {
    const clientId = req.ip || 'anonymous';
    const key = `${keyPrefix}${clientId}`;

    try {
      const [allowed, remaining] = await redisClient.eval(
        SLIDING_WINDOW_SCRIPT,
        1,
        key,
        windowMs,
        maxRequests
      );

      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, remaining));

      if (allowed === 1) {
        next();
      } else {
        res.status(429).json({ error: 'Too many requests. Slide over, try again later.' });
      }
    } catch (err) {
      console.error('Sliding window limiter error:', err);
      next();
    }
  };
}

module.exports = { createSlidingWindowLimiter };
