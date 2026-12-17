import nodemailer from 'nodemailer';

export class MailConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MailConfigurationError';
    this.status = 503;
    this.code = 'MAIL_NOT_CONFIGURED';
  }
}

/**
 * Real SMTP delivery for administrator verification codes.
 * Gmail works with host smtp.gmail.com, port 465, and a Google App Password.
 * Missing credentials fail closed instead of exposing codes in responses/logs.
 */
export function createSmtpMailerFromEnv(env = process.env) {
  const user = String(env.SMTP_USER || '').trim();
  const pass = String(env.SMTP_PASS || '');
  const host = String(env.SMTP_HOST || 'smtp.gmail.com').trim();
  const port = Number(env.SMTP_PORT) || 465;
  const secure =
    env.SMTP_SECURE === undefined || env.SMTP_SECURE === ''
      ? port === 465
      : String(env.SMTP_SECURE).toLowerCase() === 'true';
  const from = String(env.MAIL_FROM || user).trim();

  if (!user || !pass || !from) {
    return {
      configured: false,
      async sendAdminCode() {
        throw new MailConfigurationError(
          'Email delivery is not configured. Add SMTP_USER and SMTP_PASS in Settings, then try again.',
        );
      },
    };
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  return {
    configured: true,
    async sendAdminCode({ to, code, expiresAt }) {
      const minutes = Math.max(1, Math.round((expiresAt - Date.now()) / 60000));
      await transporter.sendMail({
        from,
        to,
        subject: 'BirdDev administrator verification code',
        text: [
          'Your BirdDev administrator verification code is:',
          '',
          code,
          '',
          `Enter this code to finish signing in. It expires in ${minutes} minutes.`,
          'If you did not request this code, ignore this email and consider changing your password.',
        ].join('\n'),
        html: [
          '<div style="font-family:Arial,sans-serif;background:#0d0d0d;color:#f2f2f2;padding:24px">',
          '<h2 style="margin:0 0 12px;font-size:20px">BirdDev administrator verification</h2>',
          '<p style="margin:0 0 16px;color:#c8c8c8">Enter this code to finish signing in to the administrator panel.</p>',
          `<p style="margin:0 0 16px;font-size:30px;font-weight:700;letter-spacing:6px;color:#ffffff">${code}</p>`,
          `<p style="margin:0;color:#9b9b9b">The code expires in ${minutes} minutes. If you did not request it, ignore this email.</p>`,
          '</div>',
        ].join(''),
      });
    },
  };
}
