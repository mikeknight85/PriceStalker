import axios from 'axios';
import { NotificationProvider, NotificationPayload, NOTIFICATION_TIMEOUT_MS } from '../types';
import { logger } from '../../../utils/system/logger';
import { interpolateTemplate, formatDefaultMessage } from '../utils';

export class TelegramProvider implements NotificationProvider {
  constructor(
    private botToken: string,
    private chatId: string,
    private template?: string | null
  ) {}

  async send(payload: NotificationPayload): Promise<boolean> {
    try {
      const message = this.template
        ? interpolateTemplate(this.template, payload)
        : formatDefaultMessage(payload);

      const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;

      await axios.post(url, {
        chat_id: this.chatId,
        text: message,
        // HTML parse mode only for a custom template, where the user may
        // actually be using tags. The default message contains no markup, and
        // sending it as HTML meant any product name containing &, < or > was
        // rejected by the API with a 400 -- a whole class of products whose
        // alerts silently never arrived.
        ...(this.template ? { parse_mode: 'HTML' as const } : {}),
        disable_web_page_preview: false,
      }, { timeout: NOTIFICATION_TIMEOUT_MS });

      logger.info(`Notify | Telegram | Sent to chat ${this.chatId}`, 'Notifications');
      return true;
    } catch (error) {
      logger.error(`Notify | Telegram | Failed: ${error}`, 'Notifications', error);
      return false;
    }
  }
}
