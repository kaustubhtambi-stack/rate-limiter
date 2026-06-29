/**
 * Concurrency / load test: fires many requests at the SAME instant (in
 * parallel, not sequentially) against the token bucket endpoint, to verify
 * the Redis Lua script's atomicity actually prevents race conditions.
 *
 * If the increment-and-check logic were NOT atomic (e.g. plain GET then SET
 * instead of a single Lua script), concurrent requests could all read the
 * same "tokens remaining" value and all be allowed through, exceeding the
 * configured capacity. This test proves that does NOT happen here.
 *
 * Run: node loadTest.js   (with server.js already running on port 3000)
 */

const http = require('http');

function fireRequest(path) {
  return new Promise((resolve) => {
    http.get(`http://localhost:3000${path}`, (res) => {
      resolve(res.statusCode);
    }).on('error', () => resolve('ERR'));
  });
}

async function main() {
  const CONCURRENT_REQUESTS = 30; // far more than capacity=5
  console.log(`Firing ${CONCURRENT_REQUESTS} concurrent requests at /api/token-bucket (capacity=5)...`);

  const promises = [];
  for (let i = 0; i < CONCURRENT_REQUESTS; i++) {
    promises.push(fireRequest('/api/token-bucket'));
  }
  const results = await Promise.all(promises);

  const allowed = results.filter((code) => code === 200).length;
  const rejected = results.filter((code) => code === 429).length;
  const errors = results.filter((code) => code !== 200 && code !== 429).length;

  console.log(`Allowed (200): ${allowed}`);
  console.log(`Rejected (429): ${rejected}`);
  console.log(`Other/errors: ${errors}`);

  if (allowed <= 5) {
    console.log('\nPASS: allowed count did not exceed capacity despite 30 concurrent requests.');
  } else {
    console.log('\nFAIL: race condition let more requests through than capacity allows!');
  }
}

main();
