import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { defaultCxmailDbPath } from '../calendar/cxmail.js';
import { e2eFakeChatEnabled } from '../chat/fake.js';
import { localTool } from '../local-tool.js';
import { SESSION_ID_RE } from '../session/ids.js';

const binary = '/Applications/CXMail.app/Contents/MacOS/cxmail-mcp';
type Account = { id: string; email: string };
export type Envelope = { account: string; subject: string; to: string };
export type MailDraft = Envelope & { text: string };
export type Receipt = { id: string; uid: number; account: string; digest: string };

export function mailAccounts(): Account[] {
  if (e2eFakeChatEnabled())
    return [
      { id: 'work', email: 'alex@example.com' },
      { id: 'studio', email: 'studio@example.com' },
    ];
  if (!existsSync(binary) || !existsSync(defaultCxmailDbPath())) return [];
  const db = new Database(defaultCxmailDbPath(), { readonly: true, timeout: 250 });
  try {
    return db
      .prepare('SELECT id,email FROM accounts WHERE is_active = 1 ORDER BY sort_order, email')
      .all() as Account[];
  } finally {
    db.close();
  }
}

export function envelope(value: Partial<Envelope>): Envelope | null {
  const { account, subject, to } = value;
  if (
    typeof account !== 'string' ||
    account.length > 128 ||
    typeof subject !== 'string' ||
    subject.length > 240 ||
    typeof to !== 'string' ||
    to.length > 2000 ||
    /[\x00-\x1f\x7f]/.test(account + subject + to)
  )
    return null;
  return { account, subject, to };
}

export function addresses(to: string) {
  return [
    ...new Set(
      to
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function digest({ account, subject, to, text }: MailDraft) {
  return createHash('sha256')
    .update(JSON.stringify([account, subject, to, text]))
    .digest('hex');
}

export function draftArgs(draft: MailDraft, previous?: Receipt) {
  return {
    account_id: draft.account,
    subject: draft.subject.trim(),
    body: draft.text,
    to: addresses(draft.to),
    is_html: false,
    ...(previous && { draft_id: previous.id, expected_uid: previous.uid }),
  };
}

// Parse the receipt line only. Advisory text can include excerpts of the message.
export function parseReceipt(text: string, draft: MailDraft, previous?: Receipt): Receipt {
  const line = text.split('\n', 1)[0];
  const id = / — draft_id ([a-f\d-]{36})\b/i.exec(line)?.[1];
  const uid = Number(
    (previous ? /^Draft UID \d+ replaced with UID (\d+) in / : /^Draft saved to .+? \(UID (\d+)\) for /).exec(
      line,
    )?.[1],
  );
  if (!id || !SESSION_ID_RE.test(id) || !Number.isSafeInteger(uid) || !uid || (previous && previous.id !== id))
    throw new Error('Unconfirmed draft.');
  return { account: draft.account, id, uid, digest: digest(draft) };
}

export async function writeDraft(draft: MailDraft, previous?: Receipt): Promise<Receipt> {
  if (e2eFakeChatEnabled())
    return {
      account: draft.account,
      id: previous?.id ?? '00000000-0000-4000-8000-000000000001',
      uid: (previous?.uid ?? 0) + 1,
      digest: digest(draft),
    };
  const reply = await localTool(binary, previous ? 'edit_draft' : 'compose_draft', draftArgs(draft, previous));
  return parseReceipt(reply, draft, previous);
}

export async function openDraft(receipt: Receipt) {
  if (!e2eFakeChatEnabled()) await localTool(binary, 'open_draft', { draft_id: receipt.id });
}
