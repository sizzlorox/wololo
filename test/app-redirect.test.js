import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorRedirect } from '../src/features/verify/app/web.js';

const origin = 'https://example.org';
for (const [asked, landed, expected] of [
  ['/orders/latest', '/orders/740421', 'ok'],
  ['/orders/740421', '/errors/not-found', 'error'],
  ['/orders/latest', '/orders/740421/receipt', 'ok'],
  ['/orders/latest', '/orders/4041', 'ok'],
  ['/orders/latest', '/orders/7404', 'ok'],
  ['/orders/latest', '/en/404-page', 'error'],
  ['/orders/latest', '/404.html', 'error'],
  ['/404', '/errors/not-found', 'ok'],
  ['/tickets/seat-map', '/503-service-unavailable', 'error'],
  ['/tickets/seat-map', '/fr/503-Service-Unavailable/?retry=30', 'error'],
  ['/503-service-unavailable', '/errors/maintenance', 'ok'],
  ['/tickets/seat-map', '/errors/maintenance', 'error'],
  ['/tickets/seat-map', '/tickets/503', 'ok'],
  ['/help', '/help/503-service-unavailable-guide', 'ok'],
  ['/tickets', '/tickets?next=/503-service-unavailable', 'ok'],
  ['/fr/503-Service-Unavailable/retry', '/errors/maintenance', 'ok'],
  ['/help/503-service-unavailable-guide', '/errors/maintenance', 'error'],
]) {
  test(`redirect from ${asked} to ${landed} is ${expected}`, () => {
    const result = errorRedirect(origin + asked, origin + landed);
    if (expected === 'error') assert.match(result, /redirected from/);
    else assert.equal(result, '');
  });
}
