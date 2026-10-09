import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { CheckoutService } from '../src/services/checkout-service.js';

const contract = parse(readFileSync(resolve(process.cwd(), 'openapi.yaml'), 'utf8'));
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });

describe('OpenAPI contract', () => {
  it('parses as OpenAPI 3.1 and describes the implemented transaction and evidence methods', () => {
    expect(contract.openapi).toBe('3.1.0');
    expect(contract.paths['/api/transactions'].post.requestBody.content['application/json'].schema.required)
      .toEqual(['title', 'amount_kobo', 'initiator_role', 'counterparty_reference']);
    expect(contract.paths['/api/transactions/{id}/evidence'].put).toBeDefined();
    expect(contract.paths['/api/transactions/{id}/evidence'].post).toBeUndefined();
  });

  it('validates a real checkout service response against its documented schema', async () => {
    const checkout = new CheckoutService({
      findByToken: async () => ({
        id: 'transaction-id',
        reference: 'VSP-123456',
        title: 'Test item',
        description: null,
        state: 'CREATED',
        amount_kobo: '10000',
        buyer_fee_kobo: '200',
        buyer_total_kobo: '10200',
        checkout_expires_at: new Date('2026-10-09T12:00:00.000Z'),
        checkout_opened_at: null,
        delivery_method: 'SELLER_RIDER',
        delivery_window: 'Tomorrow morning',
      }),
      stampOpened: async () => undefined,
    });
    const response = await checkout.view('a'.repeat(32), new Date('2026-10-08T12:00:00.000Z'));
    const schema = contract.paths['/checkout/{token}'].get.responses['200'].content['application/json'].schema;
    const validate = ajv.compile(schema);

    expect(validate(response)).toBe(true);
    expect(response).not.toHaveProperty('seller');
    expect(response?.delivery).not.toHaveProperty('destination_address');
  });
});
