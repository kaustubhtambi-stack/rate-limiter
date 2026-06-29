# Rate Limiter Middleware (Token Bucket + Sliding Window)

Configurable Express middleware implementing two rate-limiting algorithms,
backed by Redis for distributed, atomic counters across multiple server instances.

## Matches resume bullets
- **Token bucket and sliding window** algorithms as configurable middleware for a Node.js/Express API
- **Redis with atomic operations** (via Lua scripts, the atomic equivalent of INCR/EXPIRE for multi-step logic) to maintain distributed counters consistent across multiple server instances
- **Edge cases handled**: fixed-window boundary bursts (solved by sliding window's rolling log instead of hard resets) and clock skew (solved by using Redis's own server-side `TIME` command instead of trusting each app server's local clock)
- **Load-tested** under concurrent requests (see `loadTest.js`)

## Files
- `tokenBucket.js` — token bucket algorithm, Lua-script-based atomic refill+consume
- `slidingWindow.js` — sliding window algorithm using a Redis sorted set (ZSET) as a rolling timestamp log
- `server.js` — Express demo wiring both up as middleware on separate routes
- `loadTest.js` — fires 30 concurrent requests to prove the atomic script prevents race conditions

## Run it yourself
Requires Redis running locally (`redis-server`) and Node.js.

```bash
npm install
node server.js
# in another terminal:
node loadTest.js
```

## Why Lua scripts instead of plain INCR/EXPIRE
A single `INCR` is atomic, but the *token bucket* logic needs multiple steps
(read tokens, compute refill, check threshold, write back) — doing that as
separate Redis commands would let two concurrent requests both read the same
stale value and both succeed, exceeding the limit. Wrapping the whole
sequence in a Lua script makes Redis execute it as one atomic unit, which is
the real-world fix used in production rate limiters (this is effectively
what packages like `rate-limiter-flexible` do under the hood).

## Verified results from actual runs
- Token bucket (capacity=5, refill 1/sec): first 5 requests → 200, next 5 → 429
- After draining and waiting 3s: exactly 3 more requests succeeded (3 tokens refilled)
- Sliding window (max=5 per 10s): first 5 → 200, requests 6-7 → 429
- Concurrency test: 30 simultaneous requests, capacity 5 → exactly 5 allowed, 25 rejected, 0 race-condition leaks
