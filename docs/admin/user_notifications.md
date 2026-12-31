# PriceStalker: User Notifications Guide

PriceStalker supports a wide range of notification channels and customizable alerts to keep you updated on price movements.

---

## 1. Notification Channels Setup
You can configure and test your notification channels under **User Settings → Notifications**:

> **Credentials are write-only.** Once a bot token, webhook URL, app token,
> password, Apprise config key or set of webhook headers is saved, PriceStalker
> does not send it back to your browser. The field shows as **(set)** and stays
> empty: leave it empty to keep what is stored, type a new value to replace it,
> or use **Clear** to remove it. The **Send Test Notification** buttons use the
> saved credentials, so they keep working without you re-entering anything.

### Telegram
1. Create a bot via [@BotFather](https://t.me/botfather) on Telegram.
2. Get your Chat ID from [@userinfobot](https://t.me/userinfobot).
3. Enter both Bot Token and Chat ID in Settings → Notifications.

### Discord
1. Go to Server Settings → Integrations → Webhooks → New Webhook.
2. Copy the Webhook URL, and paste it into Settings → Notifications.

### Pushover
1. Create an account at [pushover.net](https://pushover.net).
2. Note your User Key, and create an application at [pushover.net/apps](https://pushover.net/apps/build) to get an API Token.
3. Enter both in Settings → Notifications.

### ntfy.sh
1. Pick a unique topic name (e.g. `pricestalker-yourname-abc123`).
2. Subscribe on your phone via the [ntfy app](https://ntfy.sh/app) or by navigating to `https://ntfy.sh/your-topic-name`.
3. Enter the topic in Settings → Notifications. 
* *Note: Self-hosted ntfy is also supported—simply enter your server URL and optional username/password credentials.*

### Gotify (Self-hosted)
1. Deploy [Gotify](https://gotify.net/docs/install).
2. Create an application in Gotify to retrieve an App Token.
3. Enter your Gotify server URL and the App Token in Settings → Notifications; click **Test Connection** to verify before saving.

### Apprise
[Apprise](https://github.com/caronc/apprise) reaches over 100 services through one integration. PriceStalker talks to an [apprise-api](https://github.com/caronc/apprise-api) server, so deploy that first (for example the `caronc/apprise` container).

In **Settings → Notifications → Apprise**:
* **Server URL**: The apprise-api base URL, e.g. `http://apprise:8000`.
* **Config Key**: Optional. Names a configuration stored on the apprise-api server; alerts are posted to `/notify/<key>`. Leave empty for stateless mode. apprise-api has no authentication of its own, and this key also reads the stored configuration back (`/get/<key>`, `/json/urls/<key>`) with every token in it, so it is treated as a credential and is write-only.
* **Apprise URLs**: Stateless mode only, used when there is no config key. One or more Apprise service URLs such as `ntfys://topic`, separated by commas, spaces or new lines. These usually embed credentials, so the field is write-only like the other secrets.
* **Tag**: Optional. Routes the alert to the services carrying this tag within a stored configuration. It is only sent together with a config key; in stateless mode it is ignored, because apprise-api would match no services and deliver nothing.
* **Message Template**: Optional. Leave blank for the same event-aware wording the ntfy and Telegram channels use, with the product link appended. The request is JSON-encoded for you, so no escaping is needed.

The channel is active once it has a server URL and either a config key or Apprise URLs (fields containing only spaces do not count). Click **Send Test Notification** after saving to verify.

Each alert is sent with a title naming the event and an Apprise `type` that lets the receiving service style it:

| Event | Apprise `type` |
|---|---|
| `price_drop`, `target_price`, `back_in_stock` | `success` |
| `product_restored`, `price_announced` | `info` |
| `not_available` | `warning` |

### Email (SMTP)
1. In **Settings → Notifications**, enable **Email Notifications**.
2. Enter your **SMTP Server Host** (e.g. `smtp.example.com`), **Port** (e.g. `587` or `465`), and optional **SMTP Username** / **Password** (`smtp_pass` is write-only like other credentials).
3. Configure **TLS Mode** (defaults to **Auto** — implicit TLS on port `465`, opportunistic STARTTLS otherwise) and **Verify TLS Certificate** (defaults to off for compatibility with self-signed or internal mail relays).
4. Set your **From Address** and recipient **To Address**.
5. Choose which **Email Event Filters** should trigger emails:
   * **Price drops / target price** (default: on)
   * **Back in stock / availability changes** (default: on)
   * **Product unavailable / auto-paused** (default: on)
   * **Transient scrape failures ("Still retrying")** such as bot-check challenges (default: off — keeps transient retries in the in-app notification feed without spamming your inbox)
6. Optionally customize the Subject and Body message templates, or leave them blank to use the built-in event-aware email layout.
7. Click **Test Email** to verify delivery.

### Custom Webhook
For integrations with Home Assistant, Apprise, n8n, Zapier, or custom APIs, select **Custom Webhook** in Settings → Notifications:
* **URL**: The endpoint of the receiver.
* **Headers**: Optional JSON object of header key-value pairs (e.g. `{"Authorization": "Bearer ..."}`). `Content-Type: application/json` is sent by default; a `Content-Type` of your own replaces it. If the headers are not a JSON object, nothing is sent and the failure is logged, rather than sending without them. They usually carry an `Authorization` value, so the whole document is a credential and is write-only: it shows as **(set)** and empty, typing replaces it wholesale, and **Clear** removes it. The page still knows whether your stored headers make the payload template plain text or JSON, because the server tells it — the media type is not a secret.
* **Payload Template**: Optional. Leave blank to send PriceStalker's default JSON payload, below. If you supply one, variables in **double** braces are substituted — `{{product_name}}`, not `{product_name}`. Single braces are left untouched.
  * Write the template as JSON and keep **every** variable inside quotes: `{"title": "{{product_name}}"}`. Each value is escaped for you, so a product named `Monitor 27" 4K` arrives intact. Do not leave a variable bare, even a numeric one such as `{{current_price}}`: it reads `unavailable` when there is no price, which is not valid JSON.
  * A variable's value is inserted as text and never expanded again, so a product name that contains `{{reason}}` stays as written.
  * If the template is not valid JSON, nothing is sent and the failure is logged. The settings page flags this as you type and will not save it.
  * **Plain text**: to send something other than JSON, set a `Content-Type` header that does not mention JSON, e.g. `{"Content-Type": "text/plain"}`. The template is then sent as written, with no escaping and no requirement to be JSON.

The request is always a `POST`. (v1 had a configurable method; v2 does not.)

**Default payload**, sent when no body template is set:

```json
{
  "event": "price_drop",
  "product": "Sony WH-1000XM5",
  "productId": 409,
  "url": "https://shop.example/p/1",
  "price": 249.99,
  "oldPrice": 299.00,
  "targetPrice": 250.00,
  "currency": "CHF",
  "oldStockStatus": "out_of_stock",
  "newStockStatus": "in_stock",
  "reason": null,
  "paused": null,
  "timestamp": "2026-09-05T09:20:00.000Z"
}
```

`event` is one of `price_drop`, `target_price`, `back_in_stock`, `price_announced`, `not_available`, `product_restored`. Any field that does not apply to an event is `null` — including `currency`, which is `null` rather than a guessed `USD` when the scrape could not resolve one.

* *Tip: Hit **Send Test** to send a test payload. Webhook.site is an excellent tool for testing webhook payloads.*

---

## 2. Customizable Message Templates
Under your notification channel configurations, you can customize the message formats across channels. The full set of variables, resolved for every channel and every event:

| Variable | Meaning |
|---|---|
| `{{product_name}}` | Product name |
| `{{product_url}}` | Product URL (**not** `{{url}}`) |
| `{{product_id}}` | Numeric id, or `N/A` |
| `{{price}}` | Current price with its currency attached, e.g. `CHF 49.90`, or `unavailable` |
| `{{current_price}}` | Current price as a bare number, e.g. `49.90`, or `unavailable` |
| `{{old_price}}` | Previous price as a bare number, or `unavailable` |
| `{{currency}}` | ISO code, or empty when the scrape could not resolve one |
| `{{currency_symbol}}` | Symbol where one is recognised, otherwise empty |
| `{{type}}` | Event, de-underscored, e.g. `back in stock` |
| `{{old_stock_status}}` / `{{new_stock_status}}` | Stock either side of the change, e.g. `Out of stock` |
| `{{reason}}` | Why a product could not be read, on unavailable alerts |

One template covers **every** event, so wording it around a price drop reads
oddly on a back-in-stock or unavailable alert. Use `{{type}}` and
`{{new_stock_status}}` to describe what happened, or leave the field empty to
get wording chosen per event.

---

## 3. Alert Event Types
PriceStalker tracks and announces six distinct lifecycle event types across all channels:

* **Price Drop (`price_drop`)**: Triggers when the price drops below your configured threshold or below the previous price.
* **Target Price (`target_price`)**: Triggers when a product hits or goes below your specified target price.
* **Back in Stock (`back_in_stock`)**: Triggers when an item transitions from out-of-stock / member-only to available.
* **Price Announced (`price_announced`)**: Triggers when a price is first detected or announced on a previously unpriced listing.
* **Unavailable (`unavailable`)**: Triggers when a product page cannot be reached after repeated attempts, including the specific reason (e.g. HTTP 404, connection timeout, bot wall).
* **Resumed (`resumed`)**: Triggers when an unavailable product becomes reachable again and monitoring is automatically resumed.
* **Any-Change Alerts**: When enabled on a product, fires on every recorded price movement (up or down).
