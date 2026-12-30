import { createFakeProvider } from './fake.js';
import { createRazorpayProvider } from './razorpay.js';

/** @returns {import('./interface.js').PaymentProvider} */
export function createProvider({ payments }) {
  return payments.provider === 'razorpay' ? createRazorpayProvider(payments.razorpay) : createFakeProvider();
}
