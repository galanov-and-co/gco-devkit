# @galanov-and-co/mail

Hands a mail to gco-mail, from any Worker. No dependency, no Node built-in.

```ts
import { fromCustomer, mailer } from '@galanov-and-co/mail';

const answer = await mailer(env).send({
  from: { name: 'Example', address: 'no-reply@notify.example.com' },
  to: user.email,
  subject: `${fromCustomer(host.name)} has stopped`,
  html,
  text,
});
```

`send` never throws and always answers within 10 seconds, with the mail's `mailId`:

| Answer                       | Meaning                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `ok: true`                   | The mail is in gco-mail's queue, and gco-mail does the rest. You don't hear what became of it.               |
| `ok: false`, `'bad_address'` | `to` can't be right.                                                                                         |
| `ok: false`, `'setup'`       | A mistake of ours: a sender that isn't in `MAIL_DOMAINS`, a missing queue, a malformed `id`, 120 KB or more. |
| `ok: false`, `'unreachable'` | The queue didn't answer, in three tries. The mail may still arrive.                                          |

`setup` and `unreachable` also log one `mail_handover_failed` line with the sending domain and the cause.

## Settings

| Name                    | What it is                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `GCO_MAIL_QUEUE`        | Queue binding to `gco-mail-<environment>`                                                        |
| `GCO_MAIL_URGENT_QUEUE` | Queue binding to `gco-mail-urgent-<environment>`, only if you send urgent mail                   |
| `MAIL_DOMAINS`          | The domains you send from in this environment, separated by commas. Any other sender is refused. |

## `urgent`

Pass `urgent: true` only when a person is waiting for the mail, as for a sign-in code. It goes out within 10 minutes or
not at all, and nobody hears if it doesn't. So the page:

- says that the code is on its way, not that it has arrived
- always offers a new code and the other ways to sign in
- says "We couldn't send a code" only if the answer isn't `ok`

## `id`

Pass an `id` if you may hand over the same mail twice, for example after a crash. The same ID goes out only once;
gco-mail remembers it for 30 days. It stands for one mail, not for what the mail is about: "send the invitation again"
is a new mail and needs a new ID. Without an `id`, the library makes one.

An `id` has 1 to 100 letters, digits, `-` or `_`.

## `fromCustomer(text)`

Pass every text a customer wrote through it, such as the name of a host. It makes one line of at most 60 characters and
puts a space into each web and mail address, so that no mail program makes a link of it. It doesn't escape HTML.

## If No Mail May Get Lost

A mail can get lost before the queue: when `send` answers `setup` or `unreachable`, or when your Worker stops before it
answers. If you can't accept that:

1. Keep a row that holds what to send, not the mail itself.
2. Pass the row's ID as `id`.
3. Delete the row when the answer is `ok` or `bad_address`. Otherwise try again later.

## Tests and Local Development

```ts
import { fakeMailer } from '@galanov-and-co/mail/testing';

const fake = fakeMailer({ MAIL_DOMAINS: 'notify.example.com' });
await fake.send(mail);
fake.mails; // the mails it accepted, also when `answer` is a reason
```

It refuses what `mailer` refuses and needs no queue. Its options: `answer` (`'ok'` or a reason), `waitMs`, and `print`,
which prints each mail to the terminal.

`isAddress(value)` is the check of `to` on its own.
