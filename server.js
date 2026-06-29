/**
 * Demo Express server using both rate limiters as configurable middleware.
 * Run: node server.js
 * Requires a Redis instance running on localhost:6379 (default ioredis config).
 */

const express = require('express');
const Redis = require('ioredis');
const { createTokenBucketLimiter } = require('./tokenBucket');
const { createSlidingWindowLimiter } = require('./slidingWindow');

const app = express();
const redisClient = new Redis(); // defaults to localhost:6379

// Route protected by token bucket: capacity 5, refills 1 token/sec
app.get(
  '/api/token-bucket',
  createTokenBucketLimiter({ redisClient, capacity: 5, refillRatePerSecond: 1 }),
  (req, res) => res.json({ message: 'Request allowed under token bucket policy' })
);

// Route protected by sliding window: max 5 requests per 10 seconds
app.get(
  '/api/sliding-window',
  createSlidingWindowLimiter({ redisClient, windowMs: 10000, maxRequests: 5 }),
  (req, res) => res.json({ message: 'Request allowed under sliding window policy' })
);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Rate limiter demo server running on port ${PORT}`));

module.exports = app;
