import { describe, it, expect } from 'vitest';
import { channelFields, emptyChannelSettings } from './pages/NotificationChannelsSection';
import { NOTIFICATION_SECRET_FIELDS } from './notificationSecrets';

/**
 * Every field in the notification draft must belong to exactly one channel
 * card.
 *
 * `isChannelDirty` compares only the fields listed in `channelFields`, so a
 * field present in the draft but absent from the map is editable and invisible:
 * its card never goes dirty, Save stays disabled, and the value cannot be kept.
 * A field listed under two channels makes both cards dirty on one edit.
 *
 * This is the shape of the ntfy problem in issue #317 one layer up. The backend
 * supported `username` + `password` Basic auth all along; the form simply had no
 * username input, so the mode was unreachable. Adding the input without adding
 * it to the map would have left it equally unreachable, with no test to say so.
 */

describe('notification channel field coverage', () => {
  const draftKeys = Object.keys(emptyChannelSettings()).sort();
  const mapped = Object.values(channelFields).flat() as string[];

  it('lists every draft field exactly once', () => {
    expect([...mapped].sort()).toEqual(draftKeys);
  });

  it('lists no field twice', () => {
    const duplicates = mapped.filter((field, i) => mapped.indexOf(field) !== i);
    expect(duplicates).toEqual([]);
  });

  it('names no field that is not in the draft', () => {
    expect(mapped.filter(field => !draftKeys.includes(field))).toEqual([]);
  });

  it('covers every credential field, so a secret edit marks its card dirty', () => {
    for (const field of NOTIFICATION_SECRET_FIELDS) {
      expect(mapped, field).toContain(field);
    }
  });
});

describe('issue #317: ntfy exposes both authentication modes', () => {
  it('carries a username alongside the token', () => {
    // username + password sends Basic, password alone sends Bearer. Without a
    // username in the draft the Basic path cannot be configured at all.
    const draft = emptyChannelSettings();
    expect(draft).toHaveProperty('ntfy_username');
    expect(draft).toHaveProperty('ntfy_password');
  });

  it('tracks the username as part of the ntfy card', () => {
    expect(channelFields.ntfy).toContain('ntfy_username');
    expect(channelFields.ntfy).toContain('ntfy_password');
  });

  it('treats the username as ordinary data, not a withheld secret', () => {
    // A username is not a credential: withholding it would render an empty box
    // with no "(set)" marker, which is a field lying about its state.
    expect(NOTIFICATION_SECRET_FIELDS as readonly string[]).not.toContain('ntfy_username');
    expect(NOTIFICATION_SECRET_FIELDS as readonly string[]).toContain('ntfy_password');
  });
});
