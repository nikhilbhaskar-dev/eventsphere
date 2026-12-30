import { z } from 'zod';

/**
 * Accepts only a bare connection string. Libraries print a value they cannot read,
 * password included, so a badly pasted one must never reach them.
 */
export const isConnectionString = (text, ...schemes) =>
  schemes.some((s) => text.startsWith(`${s}://`)) && !/\s/.test(text) && URL.canParse(text);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // split = API and worker apart, with SQS and S3. single = one process, needs only Postgres and Redis.
  RUN_MODE: z.enum(['split', 'single']).default('split'),
  PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z.url(),
  DATABASE_URL: z.string().refine((s) => isConnectionString(s, 'postgres', 'postgresql')),
  REDIS_URL: z.string().refine((s) => isConnectionString(s, 'redis', 'rediss')).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  PROXY_SECRET: z.string().min(32).optional(),
  PAYMENT_PROVIDER: z.enum(['fake', 'razorpay']).default('fake'),
  ALLOW_PRETEND_PAYMENTS: z.enum(['true', 'false']).default('false'),
  // An empty line in .env means "not set".
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  TICKET_SIGNING_SECRET: z.string().min(32),
  AWS_REGION: z.string().default('ap-southeast-1'),
  QUEUE_URL: z.string().default('http://localhost:9324/000000000000/eventsphere'),
  QUEUE_ENDPOINT: z.string().optional(),
  TICKETS_BUCKET: z.string().optional(),
  SMTP_URL: z.string().optional(),
  EMAIL_FROM: z.string().default('EventSphere <tickets@eventsphere.test>'),
}).superRefine((e, ctx) => {
  const fail = (name) => ctx.addIssue({ code: 'custom', path: [name], message: 'invalid' });
  // The fake provider hands out seats for pretend money. A live site must ask for
  // it in a second setting, so that forgetting the first one cannot turn it on.
  if (e.NODE_ENV === 'production' && e.PAYMENT_PROVIDER === 'fake' && e.ALLOW_PRETEND_PAYMENTS !== 'true') fail('PAYMENT_PROVIDER');
  if (e.NODE_ENV === 'production') {
    if (!e.PROXY_SECRET) fail('PROXY_SECRET');
  }
  if (e.NODE_ENV === 'production' && e.RUN_MODE === 'split') {
    if (!e.TICKETS_BUCKET) fail('TICKETS_BUCKET');
    // The defaults point at this machine.
    if (new URL(e.QUEUE_URL).hostname === 'localhost') fail('QUEUE_URL');
    if (!e.SMTP_URL || new URL(e.SMTP_URL).hostname === 'localhost') fail('SMTP_URL');
  }
  if (e.PAYMENT_PROVIDER === 'razorpay') {
    // Test mode only: a live key stops the server from starting.
    if (!e.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) fail('RAZORPAY_KEY_ID');
    if (!e.RAZORPAY_KEY_SECRET) fail('RAZORPAY_KEY_SECRET');
    if (!e.RAZORPAY_WEBHOOK_SECRET) fail('RAZORPAY_WEBHOOK_SECRET');
  }
});

/**
 * Reads settings once at startup, so a missing one fails immediately.
 * Reports names only, never values.
 */
export function loadConfig(env = process.env) {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const names = result.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Missing or invalid settings: ${names}. See .env.example`);
  }
  const e = result.data;
  return {
    isProduction: e.NODE_ENV === 'production',
    isSingleProcess: e.RUN_MODE === 'single',
    port: e.PORT,
    webOrigin: new URL(e.WEB_ORIGIN).origin,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    trustProxyHops: e.TRUST_PROXY_HOPS,
    proxySecret: e.PROXY_SECRET,
    ticketSecret: e.TICKET_SIGNING_SECRET,
    ticketsBucket: e.TICKETS_BUCKET,
    region: e.AWS_REGION,
    queue: {
      url: e.QUEUE_URL,
      region: e.AWS_REGION,
      endpoint: e.QUEUE_ENDPOINT || (e.NODE_ENV === 'production' ? undefined : new URL(e.QUEUE_URL).origin),
    },
    email: { smtpUrl: e.SMTP_URL || 'smtp://localhost:1025', from: e.EMAIL_FROM },
    payments: {
      provider: e.PAYMENT_PROVIDER,
      razorpay: {
        keyId: e.RAZORPAY_KEY_ID,
        keySecret: e.RAZORPAY_KEY_SECRET,
        webhookSecret: e.RAZORPAY_WEBHOOK_SECRET,
      },
    },
    rateLimits: {
      loginPerIp: { limit: 30, windowSeconds: 900 },
      loginPerEmail: { limit: 10, windowSeconds: 900 },
      signupPerIp: { limit: 20, windowSeconds: 3600 },
      holdPerIp: { limit: 120, windowSeconds: 60 },
      holdPerUser: { limit: 30, windowSeconds: 60 },
      paymentPerUser: { limit: 30, windowSeconds: 60 },
      queuePerUser: { limit: 60, windowSeconds: 60 },
      pdfPerUser: { limit: 20, windowSeconds: 60 },
      demoPerIp: { limit: 5, windowSeconds: 3600 },
      demoPerDay: { limit: 50, windowSeconds: 86_400 },
    },
    seatMapMaxAgeMs: 500, // the live map may be this old. Holding a seat never uses it.
    waitingRoom: {
      maxActive: 100, // people choosing seats at once
      batchSize: 20,
      batchMs: 5000,
      passMs: 5 * 60_000,
      absentMs: 3 * 60_000, // browsers slow down hidden tabs to about one request a minute
    },
    // A free server has a tenth of a CPU. Measured there: 1,000 buyers overwhelm it, 300 are fine.
    demo: { buyers: 1000, arrivalMs: 4000, thinkMs: 5000, deadlineMs: 45_000, ...(e.RUN_MODE === 'single' && { buyers: 200, arrivalMs: 8000 }) },
  };
}
