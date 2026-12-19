// Network-boundary stub used only by the isolated browser test backend.
// It cannot be enabled by the application in any deployed environment.
const originalFetch = globalThis.fetch;
const orders = new Map();
let counter = 0;
globalThis.fetch = async function(input, init = {}) {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.origin !== 'https://api.razorpay.com') return originalFetch(input, init);
  if (url.pathname === '/v1/orders' && init.method === 'POST') {
    const { amount, currency, receipt } = JSON.parse(init.body);
    const order = { id: `order_browser${++counter}`, amount, currency, receipt };
    orders.set(order.id, order);
    return Response.json(order);
  }
  if (url.pathname.startsWith('/v1/payments/')) {
    const order = [...orders.values()].at(-1);
    if (!order) return Response.json({ error: { description: 'Order not found' } }, { status: 404 });
    return Response.json({ id: url.pathname.split('/').at(-1), order_id: order.id, amount: order.amount, currency: order.currency, status: 'captured' });
  }
  throw new Error(`Unexpected test gateway request: ${url.pathname}`);
};
