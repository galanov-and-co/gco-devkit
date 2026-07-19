<!--
  REMOVABLE REFERENCE EXAMPLE — the `Counter` island (part of `src/modules/counter/`).

  Islands are the exception, not the default: author one ONLY when the interactivity
  genuinely needs client-side JS that static Astro + CSS (or a tiny inline <script>)
  cannot provide — otherwise stay static. The full island ROI gate lives in
  `../index.ts`. Runes only (Svelte 5 `$state`/`$props`); never legacy `export let` / `$:`.
-->
<script lang="ts">
  import type { CounterProps } from '../types';

  let { label = 'Count' }: CounterProps = $props();
  let count = $state(0);

  function increment(): void {
    count += 1;
  }
</script>

<button type="button" class="btn btn-primary" onclick={increment}>
  {label}: {count}
</button>
