/**
 * WhatsApp interactive messages (reply buttons and lists), built within the
 * Cloud API limits so Meta never rejects a send at delivery time:
 *
 * - body text: 1024 chars
 * - reply buttons: 1-3, title 20 chars, id 256 chars
 * - list: button label 20 chars, 1-10 rows in total, row title 24 chars,
 *   row description 72 chars, section title 24 chars
 *
 * Interactive messages are free-form, so they can only be sent inside the 24h
 * customer service window. Outside it the outbox falls back to a template.
 */

export interface ReplyButton { id: string; title: string }
export interface ListRow { id: string; title: string; description?: string }
export interface ListSection { title?: string; rows: ListRow[] }

export type WhatsAppInteractive =
  | { type: 'buttons'; buttons: ReplyButton[] }
  | { type: 'list'; button: string; sections: ListSection[] };

export const BODY_LIMIT = 1024;

function clip(text: string, max: number): string {
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

export function buttons(...items: ReplyButton[]): WhatsAppInteractive {
  if (items.length < 1 || items.length > 3) throw new Error('WhatsApp allows 1 to 3 reply buttons');
  const ids = new Set(items.map((item) => item.id));
  if (ids.size !== items.length) throw new Error('Reply button ids must be unique');
  return {
    type: 'buttons',
    buttons: items.map((item) => ({ id: item.id.slice(0, 256), title: clip(item.title, 20) })),
  };
}

export function list(button: string, sections: ListSection[]): WhatsAppInteractive {
  const total = sections.reduce((sum, section) => sum + section.rows.length, 0);
  if (total < 1 || total > 10) throw new Error('WhatsApp lists hold 1 to 10 rows');
  return {
    type: 'list',
    button: clip(button, 20),
    sections: sections.map((section) => ({
      ...(section.title ? { title: clip(section.title, 24) } : {}),
      rows: section.rows.map((row) => ({
        id: row.id.slice(0, 200),
        title: clip(row.title, 24),
        ...(row.description ? { description: clip(row.description, 72) } : {}),
      })),
    })),
  };
}

/** The Cloud API `interactive` object for a message. */
export function toCloudInteractive(body: string, interactive: WhatsAppInteractive): Record<string, unknown> {
  const text = clip(body, BODY_LIMIT);
  if (interactive.type === 'buttons') {
    return {
      type: 'button',
      body: { text },
      action: {
        buttons: interactive.buttons.map((button) => ({ type: 'reply', reply: { id: button.id, title: button.title } })),
      },
    };
  }
  return {
    type: 'list',
    body: { text },
    action: { button: interactive.button, sections: interactive.sections },
  };
}

/** Rejects anything stored in the outbox that is not a well-formed interactive. */
export function parseStoredInteractive(value: unknown): WhatsAppInteractive | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  try {
    if (candidate.type === 'buttons' && Array.isArray(candidate.buttons)) {
      return buttons(...(candidate.buttons as ReplyButton[]).map((b) => ({ id: String(b.id), title: String(b.title) })));
    }
    if (candidate.type === 'list' && Array.isArray(candidate.sections) && typeof candidate.button === 'string') {
      return list(candidate.button, (candidate.sections as ListSection[]).map((section) => ({
        ...(section.title ? { title: String(section.title) } : {}),
        rows: (Array.isArray(section.rows) ? section.rows : []).map((row) => ({
          id: String(row.id),
          title: String(row.title),
          ...(row.description ? { description: String(row.description) } : {}),
        })),
      })));
    }
  } catch {
    return null;
  }
  return null;
}
