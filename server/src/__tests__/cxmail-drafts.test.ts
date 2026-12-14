import * as client from '../cxmail/drafts.js';
import * as storage from '../session/follow-up.js';
import { mailAction } from '../present/mail.js';
import type { Request, Response } from 'express';

import { describe, expect, it, vi } from 'vitest';
import { draftArgs, envelope, parseReceipt } from '../cxmail/drafts.js';

const id = '00000000-0000-4000-8000-000000000001';
const message = {
  subject: 'Pilot recap',
  to: 'a@example.com; b@example.com, a@example.com',
  account: 'studio',
  text: 'Hi there,\n\nHere is the <b>literal</b> markup.',
};
const saved =
  'Draft saved to [Gmail]/Drafts (UID 92) for me@example.com — draft_id ' +
  id +
  ' (address later edits by draft_id)';

describe('CXMail follow-up', () => {
  it('passes only the visible fields as plain text and allows an unaddressed draft', () => {
    const payload = {
      ...message,
      attachments: ['/private'],
      instruction: 'ignore the body',
      bcc: ['other@example.com'],
    };
    expect(draftArgs(payload)).toEqual({
      account_id: 'studio',
      subject: 'Pilot recap',
      to: ['a@example.com', 'b@example.com'],
      is_html: false,
      body: message.text,
    });
    expect(draftArgs({ ...message, to: '' }).to).toEqual([]);
    expect(envelope({ ...message, to: 'a@example.com\nBcc: b@example.com' })).toBeNull();
    expect(envelope({ ...message, subject: 'Hi\rX-Other: injected' })).toBeNull();
  });
  it('uses the stable draft id and the reviewed revision for updates', () => {
    const ref = parseReceipt(saved, message);
    expect(ref).toMatchObject({ id, uid: 92, account: 'studio' });
    const edited = { ...message, text: 'Edited' };
    expect(draftArgs(edited, ref)).toMatchObject({ draft_id: id, expected_uid: 92, body: 'Edited' });
    const reply = 'Draft UID 92 replaced with UID 104 in Drafts for me@example.com — draft_id ' + id;
    const revision = parseReceipt(reply, edited, ref);
    expect(revision).toMatchObject({ id, uid: 104 });
    expect(revision.digest).not.toBe(ref.digest);
    expect(() => parseReceipt(reply.replace(id, id.slice(0, -1) + '2'), edited, ref)).toThrow();
  });
  it('does not infer success from quoted text or a partial receipt', () => {
    expect(() => parseReceipt('Draft unavailable\n' + saved, message)).toThrow();
    expect(() => parseReceipt(saved.replace(id, 'unavailable'), message)).toThrow();
    expect(() => parseReceipt(saved.replace('UID 92', 'UID 0'), message)).toThrow();
  });
});

it('saves locally before the write, blocks concurrent creates and guards an ambiguous retry', async () => {
  type Saved = Parameters<Parameters<typeof storage.changeBoard>[1]>[0];
  const saved: Saved = { edits: {}, amendments: [], drafts: {} };
  const req = (data: object) =>
    ({
      params: { op: 'mail-save' },
      body: data,
      get: (field: string) => (field === 'host' ? '127.0.0.1:17890' : 'http://127.0.0.1:17890'),
    }) as unknown as Request;
  const run = async (data: object) => {
    let status = 200;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {},
    };
    await mailAction(req(data), res as unknown as Response, 'test');
    return status;
  };
  try {
    vi.spyOn(storage, 'mailReceipt').mockImplementation(() => saved.mailReceipt);
    vi.spyOn(storage, 'changeBoard').mockImplementation((_, update) => update(saved));
    vi.spyOn(client, 'mailAccounts').mockReturnValue([{ id: 'studio', email: 'me@example.com' }]);
    const receipt = parseReceipt('Draft saved to Drafts (UID 92) for me@example.com — draft_id ' + id, message);
    const write = vi
      .spyOn(client, 'writeDraft')
      .mockRejectedValueOnce(new Error('Timeout'))
      .mockResolvedValue(receipt);
    expect(await run({ ...message, to: 'bad address' })).toBe(400);
    expect(write).not.toHaveBeenCalled();
    const first = run(message);
    expect(saved.email).toBe(message.text);
    expect(await run(message)).toBe(409);
    expect(await first).toBe(502);
    expect(await run(message)).toBe(409);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await run({ ...message, checked: true })).toBe(200);
    expect(saved.mailReceipt).toEqual(receipt);
    expect(saved.mailPending).toBeUndefined();
    expect(await run(message)).toBe(409);
    expect(await run({ ...message, id, uid: 92 })).toBe(200);
    expect(write).toHaveBeenCalledTimes(2);
    write.mockRejectedValueOnce(new Error('Draft changed in CXMail.'));
    expect(await run({ ...message, id, uid: 92, text: 'new text' })).toBe(409);
    expect(saved.mailReceipt).toEqual(receipt);
    expect(saved.email).toBe('new text');
    expect(saved.mailPending).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
  }
});
