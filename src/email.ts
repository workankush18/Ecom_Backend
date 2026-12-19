import { Injectable, Logger, Module, ServiceUnavailableException } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { readConfig } from './config';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// SMTP errors may contain credentials or recipient addresses. Log only known categories.
function deliveryFailure(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'EAUTH': return 'SMTP authentication failed';
    case 'EDNS': return 'SMTP host lookup failed';
    case 'ETIMEDOUT': return 'SMTP connection or response timed out';
    case 'ECONNECTION': case 'ECONNREFUSED': case 'ECONNRESET': return 'SMTP connection failed';
    case 'ETLS': return 'SMTP TLS negotiation failed';
    case 'EENVELOPE': case 'EMESSAGE': return 'SMTP server rejected the message';
    default: return 'SMTP provider or connection error';
  }
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly config = readConfig();
  private readonly transport: Transporter | undefined;

  constructor() {
    if (this.config.SMTP_HOST) this.transport = createTransport({ host: this.config.SMTP_HOST, port: this.config.SMTP_PORT, secure: this.config.SMTP_PORT === 465, requireTLS: this.config.SMTP_PORT !== 465, auth: { user: this.config.SMTP_USER!, pass: this.config.SMTP_PASSWORD! }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 });
  }

  async sendVendorVerification(to: string, code: string): Promise<void> {
    if (!this.transport) throw new ServiceUnavailableException('Email verification is unavailable');
    try {
      await this.transport.sendMail({ from: this.config.SMTP_FROM, to, subject: 'Your PAHADORA vendor verification code', text: `Your vendor signup verification code is ${code}. It expires in ${Math.ceil(this.config.OTP_EXPIRY_SECONDS / 60)} minutes. If you did not request it, you can ignore this email.` });
    } catch (error) {
      this.logger.error(`Vendor verification email delivery failed: ${deliveryFailure(error)}`);
      throw new ServiceUnavailableException('Unable to send verification email');
    }
  }

  async welcome(to: string, name?: string): Promise<void> {
    if (!this.transport) return;
    const greeting = name ? `Hello ${name},` : 'Hello,';
    try {
      await this.transport.sendMail({ from: this.config.SMTP_FROM, to, subject: 'Welcome to PAHADORA', text: `${greeting}\n\nYour PAHADORA account has been created. Thank you for joining us.\n\nThe PAHADORA team`, html: `<!doctype html><html><body style="margin:0;background:#f5f3ed;font-family:Arial,sans-serif;color:#203e34"><div style="max-width:560px;margin:24px auto;padding:32px;background:#fff"><h1 style="font-size:24px">Welcome to PAHADORA</h1><p>${escapeHtml(greeting)}</p><p>Your PAHADORA account has been created. Thank you for joining us.</p><p>The PAHADORA team</p></div></body></html>` });
    } catch (error) {
      // SMTP errors can contain recipient addresses or server credentials; do not log them.
      this.logger.error(`Welcome email delivery failed: ${deliveryFailure(error)}`);
    }
  }
}
@Module({ providers: [EmailService], exports: [EmailService] })
export class EmailModule {}
