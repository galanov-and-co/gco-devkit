# @galanov-and-co/failed-queue

Works the queues that hold what failed, through Cloudflare's API. It needs only `fetch`: no dependency, no Node
built-in.

```ts
import { lookAtMessages, sendAllAgain, showFailedQueues } from '@galanov-and-co/failed-queue';

const settings = {
  accountId: env.CLOUDFLARE_ACCOUNT_ID,
  token: env.QUEUES_TOKEN, // may read and write Queues
  prefixes: ['sameauth', 'gco-mail'], // the first words of the queues' names
  environment: 'prod',
};

await showFailedQueues(settings); // [{ name: 'gco-mail-failed-prod', count: 212, oldestAt: 1798121999123 }]
await lookAtMessages(settings, 'gco-mail-failed-prod'); // { messages: [{ id, writtenAt, tries, body }], more: true }
await sendAllAgain(settings, 'gco-mail-failed-prod', 100); // { sent: 100, left: 112, skipped: 0 }
```

- `showFailedQueues` and `lookAtMessages` take nothing out. A look returns up to 100 messages.
- `count` is Cloudflare's. It can lag behind, and it can be 0 for a moment although messages lie there. So look again some
  minutes later before you take a queue for empty.
- `sendAllAgain` moves the messages written before the call, by the caller's clock, or as many as its last argument says.
  It pulls for up to 4 minutes, whatever the count is. What fails again meanwhile waits for another call.
- Call it again for the rest. What a call pulled and didn't move is free for the next one after up to 5 minutes.
- `left` is the count at the start less what was sent, or what the call pulled and didn't move if that is more. So it is
  as uncertain as the count; run `showFailedQueues` again to be sure.
- `skipped` counts messages that are neither JSON nor text. They can't be written back unchanged, so they stay.
- Every other queue is refused. No error holds a message's text or the token.

## Names

What fails in `gco-mail-prod` goes to `gco-mail-failed-prod`, and back: the queue's words, `-failed`, then the
environment.

Two queues may share one failed queue. All its messages then go back to the queue it is named after.

## Set Up a Failed Queue

- Name it as the `dead_letter_queue` of the normal queue's consumer.
- Give it no Worker as consumer, but turn on HTTP pull.
- Set its retries to 100. Each time a message is pulled counts, and after the last one Cloudflare deletes it.
- Keep its messages 14 days.

## Messages Can Come Twice

A message is deleted from the failed queue only once it is written to the normal one. So a run that stops halfway loses
nothing, but it can leave a message in both queues, and **whoever reads the normal queue must cope with a message that
comes twice**.

What a stopped run had pulled stays reserved for up to 5 minutes. Then the next call can move it.
