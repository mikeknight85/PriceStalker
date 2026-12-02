import nodemailer from 'nodemailer';
import { NotificationProvider, NotificationPayload } from '../types';
import { logger } from '../../../utils/system/logger';
import { buildEmailContent } from '../utils';

export type SmtpTlsMode = 'auto' | 'tls' | 'starttls' | 'none';

export class EmailProvider implements NotificationProvider {
  constructor(
    private smtpHost: string,
    private smtpPort: number,
    private from: string,
    private to: string,
    private subjectTemplate: string | null | undefined,
    private bodyTemplate: string | null | undefined,
    private smtpUser?: string | null,
    private smtpPass?: string | null,
    private tlsMode: SmtpTlsMode = 'auto',
    private rejectUnauthorized = false
  ) {}

  async send(payload: NotificationPayload): Promise<boolean> {
    try {
      // A configured template wins, whatever the event -- it is the user's
      // choice, and the variables to make one event-aware now exist. Only the
      // fallback is chosen per event, because a single default cannot describe
      // a price drop and a product going missing at the same time.
      const { subject, text, html } = buildEmailContent(
        payload,
        this.subjectTemplate,
        this.bodyTemplate
      );

      const transportOptions: nodemailer.TransportOptions & Record<string, unknown> = {
        host: this.smtpHost,
        port: this.smtpPort,
        secure: this.tlsMode === 'tls' || (this.tlsMode === 'auto' && this.smtpPort === 465),
        requireTLS: this.tlsMode === 'starttls' ? true : undefined,
        ignoreTLS: this.tlsMode === 'none' ? true : undefined,
        auth: this.smtpUser && this.smtpPass ? { user: this.smtpUser, pass: this.smtpPass } : undefined,
        tls: {
          rejectUnauthorized: this.rejectUnauthorized,
        },
      };

      const transporter = nodemailer.createTransport(transportOptions);

      await transporter.sendMail({
        from: this.from,
        to: this.to,
        subject,
        text,
        ...(html ? { html } : {}),
      });

      logger.info(`Notify | Email | Sent to ${this.to} via ${this.smtpHost}`, 'Notifications');
      return true;
    } catch (error) {
      logger.error(`Notify | Email | Failed: ${error}`, 'Notifications', error);
      return false;
    }
  }
}
