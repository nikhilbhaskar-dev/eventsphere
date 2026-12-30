const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';
let loading;

/** Loads Razorpay's script only when someone starts paying. */
function loadScript() {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.onload = resolve;
    script.onerror = () => {
      loading = undefined; // allow another try
      script.remove();
      reject(new Error('The payment window could not load. Check your connection and try again.'));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Opens Razorpay's payment window. Card details go to Razorpay, never to us.
 * @returns {Promise<{ paymentId: string, signature: string } | null>} null if the buyer closed it
 */
export async function payWithRazorpay({ checkout, secondsLeft, title, user }) {
  await loadScript();
  return new Promise((resolve) => {
    new window.Razorpay({
      key: checkout.keyId,
      order_id: checkout.providerOrderId,
      amount: checkout.amountPaise,
      currency: checkout.currency,
      name: 'EventSphere',
      description: title,
      prefill: { name: user.name, email: user.email },
      timeout: secondsLeft, // the window closes when the hold ends
      theme: { color: '#123c33' },
      handler: (r) => resolve({ paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }),
      modal: { ondismiss: () => resolve(null) },
    }).open();
  });
}
