<!--
  The run-tier probe island: the smallest runes-only Svelte 5 island whose state lives in the client.
  The negative mutators in `acceptance/harness/run-mutations.ts` anchor on its lines; keep them in step.
-->
<script lang="ts">
  import type { CounterProps } from '../types';

  let { label }: CounterProps = $props();
  let count = $state(0);

  function increment(): void {
    count += 1;
  }
</script>

<button type="button" class="btn btn-primary" onclick={increment}>
  {label}: {count}
</button>
