import type { Request, Response } from 'express';
import { addresses, digest, envelope, mailAccounts, openDraft, writeDraft } from '../cxmail/drafts.js';
import { mailReceipt, changeBoard } from '../session/follow-up.js';

const writing = new Set<string>();

export async function mailAction(req: Request, res: Response, dir: string) {
  const { op } = req.params;
  const body = req.body ?? {};
  const fail = (status: number, error: string) => res.status(status).json({ error });
  const host = req.get('host') || '';
  if (res.locals?.duoDashboard !== true && (
    !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) ||
    (req.get('origin') && req.get('origin') !== 'http://' + host)
  ))
    return fail(403, 'Open the local dashboard.');

  if (op === 'mail-accounts') return res.json({ accounts: mailAccounts() });
  const previous = mailReceipt(dir);
  if (op === 'mail-open') {
    if (!previous) return fail(404, 'No linked draft.');
    try {
      await openDraft(previous);
      return res.sendStatus(204);
    } catch {
      return fail(503, 'Could not open the draft. Check Drafts in CXMail.');
    }
  }
  if (writing.has(dir)) return fail(409, 'A draft is already being saved. Please wait.');
  const fields = envelope(op === 'email' ? { account: '', subject: '', to: '', ...body } : body);
  if (!fields || typeof body.text !== 'string' || body.text.length > 16000 || body.text.includes('\0'))
    return fail(400, 'Check the fields and keep the message to 16,000 characters or fewer.');
  const draft = { ...fields, text: body.text };
  if (op === 'email') {
    changeBoard(dir, (s) => {
      s.email = draft.text;
      if (body.subject != null) s.envelope = fields;
    });
    return res.json({ mailChanges: !!previous && digest(draft) !== previous.digest });
  }
  if (op !== 'mail-save') return res.sendStatus(400);
  if (!draft.subject.trim() || !draft.text.trim()) return fail(400, 'Add a subject and message first.');
  if (
    (draft.to.trim() && !addresses(draft.to).length) ||
    addresses(draft.to).some((a) => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a))
  )
    return fail(400, 'Use email addresses separated by commas, or leave To blank.');
  if (!mailAccounts().some((a) => a.id === draft.account)) return fail(400, 'Choose an active CXMail account.');
  if (previous && (previous.account !== draft.account || previous.uid !== body.uid || previous.id !== body.id))
    return fail(409, 'This draft changed. Reopen the meeting before updating it.');
  if (!previous && (body.id || body.uid)) return fail(409, 'Reopen the meeting to check this draft.');

  // Save the local copy before the handoff. An interrupted create may already
  // have reached IMAP, so require a deliberate check before trying again.
  let uncertain = false;
  changeBoard(dir, (s) => {
    uncertain = !!s.mailPending && body.checked !== true;
    if (uncertain) return;
    s.email = draft.text;
    s.envelope = fields;
    s.mailPending = true;
  });
  if (uncertain) return fail(409, 'Check CXMail Drafts before trying again.');
  writing.add(dir);
  try {
    const receipt = previous?.digest === digest(draft) ? previous : await writeDraft(draft, previous);
    changeBoard(dir, (s) => {
      s.mailReceipt = receipt;
      delete s.mailPending;
    });
    return res.json({ receipt });
  } catch (error) {
    if (error instanceof Error && error.message === 'Draft changed in CXMail.') {
      changeBoard(dir, (s) => {
        delete s.mailPending;
      });
      return fail(409, 'Edited in CXMail. Open the draft there to keep those changes.');
    }
    return fail(502, 'Saved locally. Check CXMail Drafts before retrying. The save could not be confirmed.');
  } finally {
    writing.delete(dir);
  }
}
