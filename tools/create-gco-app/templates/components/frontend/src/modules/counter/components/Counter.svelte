<!--
  REMOVABLE REFERENCE EXAMPLE — the `Counter` island (part of `src/modules/counter/`).

  Islands are the exception, not the default: author one ONLY when the interactivity
  genuinely needs client-side JS that static Astro + CSS (or a tiny inline <script>)
  cannot provide — otherwise stay static. The full island ROI gate lives in
  `../index.ts`. Runes only (Svelte 5 `$state`/`$props`); never legacy `export let` / `$:`.
-->
<script lang="ts">
  import { m } from '@/paraglide/messages.js';

  import type { CounterProps } from '../types';

  let { label }: CounterProps = $props();
  let count = $state(0);

  function increment(): void {
    count += 1;
  }
</script>

<!--
  The label is resolved INSIDE the template, not captured once in the script and
  not handed down as a prop from the page. Both of those look identical in the
  prerendered HTML and hide the bug that matters: an island that hydrates under
  `/de/` must re-resolve `de` on the CLIENT, from the URL. A prop carries the
  server's answer across the boundary and a client that resolved the wrong
  locale never gets the chance to say so. Resolving here means every re-render —
  every click — asks again, which is what makes the hydration boundary testable.
-->
<button type="button" class="btn btn-primary" onclick={increment}>
  {label ?? m['home.counterLabel']()}: {count}
</button>
