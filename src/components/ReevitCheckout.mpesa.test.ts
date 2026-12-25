import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import type { PaymentMethod } from '@reevit/core';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReevitCheckout from './ReevitCheckout.svelte';

const NUMBER = '712345678';
const E164 = '254712345678';

function intent(id: string, status = 'pending') {
  return {
    id,
    org_id: 'org_1',
    connection_id: 'conn_mpesa',
    provider: 'mpesa',
    method: 'mobile_money',
    status,
    client_secret: `secret_${id}`,
    psp_public_key: '',
    amount: 75500,
    currency: 'KES',
    fee_amount: 0,
    fee_currency: 'KES',
    net_amount: 75500,
    available_psps: [{ provider: 'mpesa', name: 'M-Pesa', methods: ['mobile_money'] }],
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> };

/**
 * A fake backend. `confirm` decides what each confirm-intent poll answers; the
 * default is that the payment stays pending.
 */
function fakeBackend(confirm: (paymentId: string, poll: number) => { status: number; body: unknown } = () => ({ status: 200, body: { status: 'pending' } })) {
  const calls: Call[] = [];
  const polls = new Map<string, number>();
  let selects = 0;

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, method, body });
    const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status });

    if (url.includes('/confirm-intent')) {
      const id = /payments\/([^/]+)\/confirm-intent/.exec(url)![1];
      const n = (polls.get(id) ?? 0) + 1;
      polls.set(id, n);
      const answer = confirm(id, n);
      return json(answer.status, { id, amount: 75500, currency: 'KES', ...(answer.body as object) });
    }
    if (url.endsWith('/select')) {
      selects += 1;
      return json(200, { payment_intent: intent(`pay_mpesa_${selects}`) });
    }
    if (url.includes('/v1/checkout/sessions/')) {
      return json(200, { id: 'sess', client_secret: 'x', session_secret: 'cs_unused', payment_intent: intent('pay_original') });
    }
    if (url.endsWith('/v1/payments/intents')) {
      return json(201, intent('pay_mpesa_intent'));
    }
    return json(404, { message: 'not found' });
  });

  vi.stubGlobal('fetch', fetchMock);
  return { calls, polls, fetchMock, confirmCalls: () => calls.filter((c) => c.url.includes('/confirm-intent')) };
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await tick();
}

async function flush() {
  await advance(0);
}

async function payWithMpesa() {
  await flush();
  await fireEvent.input(screen.getByLabelText('M-Pesa number'), { target: { value: NUMBER } });
  await fireEvent.click(screen.getByRole('button', { name: 'Pay KES 755.00' }));
  await flush();
}

// @reevit/core caches intents per session/reference for ten minutes, so every test gets its own.
let seq = 0;
const sessionProps = () => ({ isOpen: true, sessionSecret: `cs_mpesa_${++seq}`, paymentMethods: ['mobile_money'] as PaymentMethod[], successDelayMs: 0 });
const intentProps = () => ({ isOpen: true, publicKey: 'pfk_test', amount: 75500, currency: 'KES', reference: `order_${++seq}`, paymentMethods: ['mobile_money'] as PaymentMethod[], successDelayMs: 0 });

const q = (hook: string) => document.querySelector(`[data-reevit="${hook}"]`) as HTMLElement | null;

describe('M-Pesa completes in the checkout', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends the number with the session selection and never calls the /mpesa route', async () => {
    const backend = fakeBackend();
    render(ReevitCheckout, { props: sessionProps() });
    await payWithMpesa();

    expect(screen.getByText('Approve on your phone')).toBeTruthy();
    const select = backend.calls.find((c) => c.url.endsWith('/select'));
    expect(select?.body).toEqual({ method: 'mobile_money', provider: 'mpesa', phone: E164 });
    expect(backend.calls.some((c) => /\/mpesa(\?|$)/.test(c.url))).toBe(false);
    for (const call of backend.fetchMock.mock.calls) {
      const headers = ((call[1] as RequestInit | undefined)?.headers ?? {}) as Record<string, string>;
      expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('x-reevit-public-key');
      // The number never rides in a URL or in a header.
      expect(String(call[0])).not.toContain(E164);
      expect(JSON.stringify(headers)).not.toContain(E164);
    }
  });

  it('sends the number when the intent is created (public-key mode)', async () => {
    const backend = fakeBackend();
    render(ReevitCheckout, { props: intentProps() });
    await payWithMpesa();

    const intents = backend.calls.filter((c) => c.url.endsWith('/v1/payments/intents'));
    expect(intents.length).toBeGreaterThan(0);
    const mine = intents[intents.length - 1];
    expect((mine.body.metadata as Record<string, unknown>).customer_phone).toBe(E164);
    expect(backend.calls.some((c) => /\/mpesa(\?|$)/.test(c.url))).toBe(false);
  });

  it('keeps waiting while the payment is pending and never reports success', async () => {
    const backend = fakeBackend();
    const onSuccess = vi.fn();
    render(ReevitCheckout, { props: sessionProps(), events: { success: onSuccess } });
    await payWithMpesa();

    await advance(4000);
    await advance(4000);
    await advance(4000);

    expect(backend.confirmCalls().length).toBe(3);
    expect(screen.getByText('Approve on your phone')).toBeTruthy();
    expect(q('receipt')).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('ends on succeeded with the receipt and delivers success once', async () => {
    fakeBackend((_id, poll) => ({ status: 200, body: { id: 'pay_mpesa_1', status: poll >= 3 ? 'succeeded' : 'pending', provider_ref_id: 'ws_CO_1' } }));
    const onSuccess = vi.fn();
    render(ReevitCheckout, { props: sessionProps(), events: { success: onSuccess } });
    await payWithMpesa();

    await advance(4000);
    await advance(4000);
    expect(onSuccess).not.toHaveBeenCalled();
    await advance(4000);
    await flush();

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess.mock.calls[0][0].detail).toMatchObject({ paymentId: 'pay_mpesa_1', status: 'success', pspReference: 'ws_CO_1' });
  });

  it('ends on a failed payment with the failure panel and Try again sends a fresh prompt', async () => {
    const backend = fakeBackend((id) => ({ status: 200, body: { id, status: id === 'pay_mpesa_1' ? 'failed' : 'pending' } }));
    const onSuccess = vi.fn();
    const onError = vi.fn();
    render(ReevitCheckout, { props: sessionProps(), events: { success: onSuccess, error: onError } });
    await payWithMpesa();

    await advance(4000);

    expect(q('failure')?.textContent).toContain('Payment not approved');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0].detail).toMatchObject({ code: 'PAYMENT_DECLINED' });

    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();

    const selects = backend.calls.filter((c) => c.url.endsWith('/select'));
    expect(selects).toHaveLength(2);
    expect(selects[1].body).toEqual({ method: 'mobile_money', provider: 'mpesa', phone: E164, attempt: 1 });
    expect(screen.getByText('Approve on your phone')).toBeTruthy();
  });

  it('treats a cancelled or expired payment as a terminal failure', async () => {
    fakeBackend(() => ({ status: 200, body: { status: 'expired' } }));
    render(ReevitCheckout, { props: sessionProps() });
    await payWithMpesa();
    await advance(4000);
    expect(q('failure')).not.toBeNull();
  });

  it('gives up at the timeout with the timeout wording and never reports success', async () => {
    const backend = fakeBackend();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    render(ReevitCheckout, { props: sessionProps(), events: { success: onSuccess, error: onError } });
    await payWithMpesa();

    await advance(119_000);
    expect(screen.getByText('Approve on your phone')).toBeTruthy();
    await advance(2_000);

    expect(q('failure')?.textContent).toContain('No response in time');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0].detail).toMatchObject({ code: 'PAYMENT_TIMEOUT' });

    const polled = backend.confirmCalls().length;
    await advance(60_000);
    expect(backend.confirmCalls().length).toBe(polled);
  });

  it('backs off after errors and still finishes when the backend recovers', async () => {
    const backend = fakeBackend((_id, poll) =>
      poll <= 3 ? { status: 503, body: { message: 'down' } } : { status: 200, body: { status: 'succeeded' } });
    const onSuccess = vi.fn();
    render(ReevitCheckout, { props: sessionProps(), events: { success: onSuccess } });
    await payWithMpesa();

    await advance(4000); // poll 1 -> error, next wait 8 s
    expect(backend.confirmCalls().length).toBe(1);
    await advance(7000);
    expect(backend.confirmCalls().length).toBe(1);
    await advance(1000); // poll 2 -> error, next wait 16 s
    expect(backend.confirmCalls().length).toBe(2);
    await advance(16_000); // poll 3 -> error, still 16 s (capped)
    expect(backend.confirmCalls().length).toBe(3);
    await advance(16_000); // poll 4 -> succeeded
    await flush();
    expect(backend.confirmCalls().length).toBeGreaterThanOrEqual(4);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('stops polling when the checkout is closed', async () => {
    const backend = fakeBackend();
    const view = render(ReevitCheckout, { props: sessionProps() });
    await payWithMpesa();
    await advance(4000);
    expect(backend.confirmCalls().length).toBe(1);

    await fireEvent.click(q('close') as HTMLElement);
    await fireEvent.click(await screen.findByRole('button', { name: /leave/i }));
    await advance(30_000);
    expect(backend.confirmCalls().length).toBe(1);
    view.unmount();
  });

  it('stops polling when the component unmounts', async () => {
    const backend = fakeBackend();
    const view = render(ReevitCheckout, { props: sessionProps() });
    await payWithMpesa();
    await advance(4000);
    view.unmount();
    await advance(30_000);
    expect(backend.confirmCalls().length).toBe(1);
  });
});

describe('ReevitCheckout never treats a pending payment as paid', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete window.PaystackPop;
  });

  async function providerSaysPaid(confirm: (poll: number) => unknown) {
    if (!document.getElementById('paystack-script')) {
      const script = document.createElement('script');
      script.id = 'paystack-script';
      document.head.appendChild(script);
    }
    const resumeTransaction = vi.fn();
    window.PaystackPop = class {
      newTransaction = vi.fn();
      resumeTransaction = resumeTransaction;
    } as any;
    let poll = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).includes('/confirm-intent')) return new Response('{}', { status: 200 });
      const out = confirm(++poll);
      if (out instanceof Error) throw out;
      return out instanceof Response ? out : new Response(JSON.stringify({ id: 'pay_mock_1', amount: 75500, currency: 'GHS', ...(out as object) }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onClose = vi.fn();
    const onStateChange = vi.fn();
    render(ReevitCheckout, {
      props: {
        isOpen: true,
        publicKey: 'pfk_test',
        paymentMethods: ['card'] as PaymentMethod[],
        successDelayMs: 0,
        initialPaymentIntent: {
          id: 'pay_mock_1',
          clientSecret: 'cs_mock_1',
          amount: 75500,
          currency: 'GHS',
          status: 'pending',
          recommendedPsp: 'paystack',
          availableMethods: ['card'],
          availableProviders: [{ provider: 'paystack', name: 'Paystack', methods: ['card'] }],
        } as any,
      },
      events: { success: onSuccess, error: onError, close: onClose, stateChange: onStateChange },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Card' }));
    await flush();
    resumeTransaction.mock.calls[0][1].onSuccess({ reference: 'ref_1', trans: '1', status: 'success', message: 'ok', transaction: 't', trxref: 'ref_1' });
    await flush();
    const states = () => onStateChange.mock.calls.map((c) => c[0].detail);
    return { onSuccess, onError, onClose, states, fetchMock };
  }

  it('shows a calm Confirming state with no Try again, keeps polling, and succeeds once it says succeeded', async () => {
    const { onSuccess, onError, states, fetchMock } = await providerSaysPaid((poll) => ({ id: 'pay_mock_1', status: poll >= 4 ? 'succeeded' : 'pending' }));

    expect(screen.getByRole('heading', { name: 'Confirming your payment' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(q('failure')).toBeNull();
    expect(states()).toContain('confirming');

    await advance(4000);
    await advance(4000);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await advance(4000);

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess.mock.calls[0][0].detail).toMatchObject({ status: 'success' });
    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/confirm-intent')).length).toBe(4);
  });


  const NON_DEFINITIVE: Array<[string, (poll: number) => unknown]> = [
    ['a 503', (poll) => (poll === 1 ? new Response('{"message":"down"}', { status: 503 }) : { id: 'pay_mock_1', status: 'succeeded' })],
    ['a 429', (poll) => (poll === 1 ? new Response('{}', { status: 429 }) : { id: 'pay_mock_1', status: 'succeeded' })],
    ['a network error', (poll) => (poll === 1 ? new TypeError('Failed to fetch') : { id: 'pay_mock_1', status: 'succeeded' })],
    ['an unparseable answer', (poll) => (poll === 1 ? new Response('<html>bad gateway</html>', { status: 200 }) : { id: 'pay_mock_1', status: 'succeeded' })],
  ];

  it.each(NON_DEFINITIVE)('keeps confirming, with no Try again, when the first check is %s', async (_name, respond) => {
    const { onSuccess, onError } = await providerSaysPaid(respond);

    expect(screen.getByRole('heading', { name: 'Confirming your payment' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(q('failure')).toBeNull();
    expect(onError).not.toHaveBeenCalled();

    await advance(16_000);

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('shows the failure panel when the first check is a definitive decline', async () => {
    const { onSuccess, onError } = await providerSaysPaid(() => new Response('{"message":"Card declined"}', { status: 402 }));

    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(q('failure')).not.toBeNull();
    expect(screen.queryByText('Confirming your payment')).toBeNull();
  });

  it('can be closed while confirming, without cancelling the payment or asking to stay', async () => {
    const { onSuccess, onClose, fetchMock } = await providerSaysPaid(() => ({ id: 'pay_mock_1', status: 'pending' }));

    await fireEvent.click(q('close') as HTMLElement);
    await flush();

    expect(q('leave')).toBeNull();
    expect(onClose).toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/cancel'))).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('at the deadline shows a non-retry still-confirming panel and calls neither onSuccess nor onError', async () => {
    const { onSuccess, onError, onClose, states } = await providerSaysPaid(() => ({ id: 'pay_mock_1', status: 'pending' }));

    const heading = screen.getByRole('heading', { name: 'Confirming your payment' });
    await advance(7_900);
    expect(heading.textContent).toBe('Confirming your payment');
    await advance(200);
    expect(heading.textContent).toBe('Waiting for Paystack');
    expect(document.querySelector('.reevit-confirming [role="status"]')?.textContent).toContain('Paystack is taking longer than usual');
    await advance(37_000);
    expect(heading.textContent).toBe('Still waiting for Paystack');
    expect(heading.isConnected).toBe(true); // same node, so the shell's focus stays put
    await advance(73_900);
    expect(screen.getByRole('heading', { name: 'Still waiting for Paystack' })).toBeTruthy();
    await advance(6_000);

    expect(screen.getByText('We’re still confirming this payment')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(states()).toContain('pending');

    await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('shows the failure panel when the backend says the payment failed', async () => {
    const { onSuccess, onError } = await providerSaysPaid(() => ({ id: 'pay_mock_1', status: 'failed' }));

    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0].detail).toMatchObject({ code: 'PAYMENT_FAILED' });
    expect(q('failure')).not.toBeNull();
  });
});
