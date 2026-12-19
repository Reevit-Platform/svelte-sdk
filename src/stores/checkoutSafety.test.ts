import { openHubtelPopup } from '../bridges/loaders';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaymentIntent, PaymentResult, ReevitCheckoutConfig } from '@reevit/core';
import { createReevitStore } from './reevit';
import { get } from 'svelte/store';

const intent = {
  id: 'pay_1', clientSecret: 'cs_test', amount: 1000, currency: 'GHS',
  availableMethods: ['card'], recommendedPsp: 'hubtel', status: 'pending',
} as PaymentIntent;
const paid = { id: intent.id, amount: intent.amount, currency: intent.currency, status: 'succeeded' };
const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const config: ReevitCheckoutConfig = { publicKey: 'test', amount: 1000, currency: 'GHS', paymentMethods: ['card'] };
function checkout() {
  const onSuccess = vi.fn();
  const onError = vi.fn();
  return { ...createReevitStore({ config: { ...config, initialPaymentIntent: intent }, onSuccess, onError }), onSuccess, onError };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('checkout safety', () => {
  it.each([{ id: 'other' }, { amount: 999 }, { currency: 'USD' }, { amount: undefined }])(
    'keeps a mismatched first and polled success unconfirmed %j', async (mismatch) => {
      vi.useFakeTimers();
      const c = checkout();
      const fetch = vi.fn(async () => response({ ...paid, ...mismatch }));
      vi.stubGlobal('fetch', fetch);
      const check = c.processPayment({});
      await vi.advanceTimersByTimeAsync(130_000);
      await check;
      expect(fetch.mock.calls.length).toBeGreaterThan(1);
      expect(get(c).confirmation).toBe('unconfirmed');
      expect(c.onSuccess).not.toHaveBeenCalled();
      expect(c.onError).not.toHaveBeenCalled();
    }
  );

  it('requires a matching backend confirmation through the compatibility action', async () => {
    const c = checkout();
    const fetch = vi.fn(async () => response(paid));
    vi.stubGlobal('fetch', fetch);
    const result: PaymentResult = {
      ...paid, paymentId: 'pay_1', status: 'success', paymentMethod: 'card',
      reference: 'order', psp: 'hubtel', pspReference: 'txn',
    };
    await c.completePayment({ ...result, paymentId: 'pay_2' });
    expect(c.onSuccess).not.toHaveBeenCalled();
    await c.completePayment(result);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(c.onSuccess).toHaveBeenCalledTimes(1);
    expect('completeDirectPayment' in c).toBe(false);
  });

  it('does not reclassify a throwing merchant handler or deliver twice', async () => {
    const c = checkout();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    c.onSuccess.mockImplementation(() => { throw new Error('merchant failure'); });
    const fetch = vi.fn(async () => response(paid));
    vi.stubGlobal('fetch', fetch);
    await Promise.all([c.processPayment({}), c.processPayment({})]);
    await c.processPayment({});
    expect(c.getStatus()).toBe('success');
    expect(c.onSuccess).toHaveBeenCalledTimes(1);
    expect(c.onError).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['close', 'reset'] as const)('does not cancel during first confirmation on %s', async action => {
    const c = checkout();
    let resolve!: (res: Response) => void;
    const fetch = vi.fn((url: string) => url.includes('/cancel') ? response({}) : new Promise<Response>(r => { resolve = r; }));
    vi.stubGlobal('fetch', fetch);
    const check = c.processPayment({});
    await c[action]();
    resolve(response(paid));
    await check;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(c.onSuccess).not.toHaveBeenCalled();
  });

  it('retires confirmed purchases even with identical shopper details', async () => {
    let count = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('confirm-intent')
      ? response({ ...paid, id: 'pay_' + count })
      : response({ ...paid, id: 'pay_' + ++count, client_secret: 'secret', provider: 'hubtel', status: 'pending' })));
    const onSuccess = vi.fn();
    for (let n = 1; n <= 2; n++) {
      const c = createReevitStore({ config, onSuccess });
      await c.initialize();
      await c.processPayment({});
      expect(c.getResult()?.paymentId).toBe('pay_' + n);
    }
    expect(count).toBe(2);
  });

  it('ignores late provider callbacks while cancellation is pending', async () => {
    let release!: (res: Response) => void;
    const fetch = vi.fn((url: string) => url.includes('/cancel')
      ? new Promise<Response>(resolve => { release = resolve; }) : response(paid));
    vi.stubGlobal('fetch', fetch);
    const c = checkout();
    const { onSuccess, onError } = c;
    const closing = c.close();
    await c.processPayment({});
    c.handlePspError({ code: 'late', message: 'late', recoverable: true });
    release(response({}));
    await closing;
    expect(c.getStatus()).toBe('closed');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('requires the expected amount before opening a tracked Hubtel payment', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const onSuccess = vi.fn();
    const onError = vi.fn();
    await openHubtelPopup({ paymentId: intent.id, onSuccess, onError, onClose: vi.fn() });
    expect(fetch).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
  });
});
