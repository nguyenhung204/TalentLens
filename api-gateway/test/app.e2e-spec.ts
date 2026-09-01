import request from 'supertest';

const gatewayBaseUrl =
  process.env.API_E2E_BASE_URL?.replace(/\/$/, '') ?? 'http://127.0.0.1:3001';

/**
 * Black-box Gateway smoke test.
 *
 * The Compose stack owns Kafka, Redis, Temporal and the other asynchronous
 * dependencies. Starting a second AppModule in Jest creates duplicate
 * consumers and does not exercise the deployed Gateway. This test therefore
 * targets the running API process; set API_E2E_BASE_URL for non-local stacks.
 */
describe('API Gateway runtime (e2e)', () => {
  it('serves a healthy API with its backing dependencies ready', async () => {
    await request(gatewayBaseUrl).get('/health').expect(200);
  });

  it('protects the root route from anonymous callers', async () => {
    await request(gatewayBaseUrl).get('/').expect(401);
  });
});
