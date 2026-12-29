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
    expect(await run(message)).toBe(412);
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

it('never lets a late or unseen save land on a newer one', async () => {
  type Saved = Parameters<Parameters<typeof storage.changeBoard>[1]>[0];
  const saved: Saved = { edits: {}, amendments: [], drafts: {} };
  const run = async (op: string, text: string, from: { rev?: number; by?: string; seq?: number } = {}) => {
    let status = 200;
    let reply: { rev?: number } = {};
    const res = {
      status(code: number) { status = code; return this; },
      json(body: { rev?: number }) { reply = body; },
    };
    const req = { params: { op }, body: { ...message, text, ...from }, get: () => '127.0.0.1:17890' };
    await mailAction(req as unknown as Request, { ...res, locals: { duoDashboard: true } } as unknown as Response, 'test');
    return [status, reply.rev];
  };
  const phone = (seq: number, rev = 0) => ({ by: 'phone', seq, rev });
  try {
    vi.spyOn(storage, 'mailReceipt').mockImplementation(() => saved.mailReceipt);
    vi.spyOn(storage, 'changeBoard').mockImplementation((_, update) => update(saved));
    vi.spyOn(client, 'mailAccounts').mockReturnValue([{ id: 'studio', email: 'me@example.com' }]);
    const write = vi.spyOn(client, 'writeDraft');
    // The phone never heard back from its first two, so it still names save 0.
    expect(await run('email', 'A', phone(1))).toEqual([200, 1]);
    expect(await run('email', 'C', phone(3))).toEqual([200, 2]);
    expect(await run('email', 'B', phone(2))).toEqual([412, undefined]);
    expect(await run('mail-save', 'B', phone(2))).toEqual([412, undefined]);
    expect(saved.email).toBe('C');
    expect(saved.mailPending).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    // The Mac opened save 2. After it, the phone has to look before it writes.
    expect(await run('email', 'Mac', { by: 'mac', seq: 1, rev: 2 })).toEqual([200, 3]);
    expect((await run('email', 'D', phone(4)))[0]).toBe(412);
    expect(saved.email).toBe('Mac');
    expect(await run('email', 'D', phone(5, 3))).toEqual([200, 4]);
    expect((await run('email', 'Mac 2', { by: 'mac', seq: 2, rev: 3 }))[0]).toBe(412);
    expect(saved.email).toBe('D');
    // A page opened before saves were counted can't see what it would replace.
    expect((await run('email', 'Old page'))[0]).toBe(412);
    // An older Mac app changes the words without counting. They are still newer.
    saved.email = 'Old Mac app';
    expect((await run('email', 'E', phone(6, 4)))[0]).toBe(412);
    // It can do that twice in a row, with the phone opening the first one in between.
    const seen = storage.emailRev(saved);
    saved.email = 'Old Mac app, again';
    expect((await run('email', 'E', phone(7, seen)))[0]).toBe(412);
    const now = storage.emailRev(saved);
    expect(await run('email', 'E', phone(8, now))).toEqual([200, now + 1]);
    expect(storage.emailRev(saved)).toBe(now + 1);
    // Nor can two saves from before anything was counted pass for each other.
    const old = (email: string): Saved => ({ edits: {}, amendments: [], drafts: {}, email });
    expect(storage.emailRev(old('One'))).not.toBe(storage.emailRev(old('Two')));
    expect(storage.emailRev({ edits: {}, amendments: [], drafts: {} })).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});
