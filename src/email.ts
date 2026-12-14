import { Injectable, Logger, Module } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { readConfig } from './config';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly config = readConfig();
  private readonly transport: Transporter | undefined;

  constructor() {
    if (this.config.SMTP_HOST) this.transport = createTransport({ host: this.config.SMTP_HOST, port: this.config.SMTP_PORT, secure: this.config.SMTP_PORT === 465, requireTLS: this.config.SMTP_PORT !== 465, auth: { user: this.config.SMTP_USER!, pass: this.config.SMTP_PASSWORD! }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 });
  }

  async welcome(to: string, name?: string): Promise<void> {
    if (!this.transport) return;
    const greeting = name ? `Hello ${name},` : 'Hello,';
    try {
      await this.transport.sendMail({ from: this.config.SMTP_FROM, to, subject: 'Welcome to PAHADORA', text: `${greeting}\n\nYour PAHADORA account has been created. Thank you for joining us.\n\nThe PAHADORA team`, html: `<!doctype html><html><body style="margin:0;background:#f5f3ed;font-family:Arial,sans-serif;color:#203e34"><div style="max-width:560px;margin:24px auto;padding:32px;background:#fff"><h1 style="font-size:24px">Welcome to PAHADORA</h1><p>${escapeHtml(greeting)}</p><p>Your PAHADORA account has been created. Thank you for joining us.</p><p>The PAHADORA team</p></div></body></html>` });
    } catch {
      // SMTP errors can contain recipient addresses or server credentials; do not log them.
      this.logger.error('Welcome email delivery failed');
    }
  }
}
@Module({ providers: [EmailService], exports: [EmailService] })
export class EmailModule {}
