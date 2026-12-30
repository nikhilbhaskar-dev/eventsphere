import nodemailer from 'nodemailer';

/** Any SMTP server: Mailpit locally, a real one in production. */
export function createMailer({ smtpUrl, from }) {
  const transport = nodemailer.createTransport(smtpUrl, {
    from,
    // Without limits, a silent mail server would block the worker for minutes.
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10_000,
  });
  return {
    /** @param {{ to: string, subject: string, text: string, attachments?: object[] }} message */
    send: (message) => transport.sendMail(message),
    close: () => transport.close(),
  };
}
