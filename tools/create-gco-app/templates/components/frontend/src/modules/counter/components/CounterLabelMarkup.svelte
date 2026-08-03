<!--
  REMOVABLE REFERENCE EXAMPLE — semantic catalog markup for a Svelte island.

  Keep the adapter out of the always-mounted Counter bundle unless that page
  needs translator-owned markup: the starter's 25 KB script budget is binding.
  Import this component where semantic inline markup earns its client cost.
-->
<script lang="ts">
  import { ParaglideMessage } from '@inlang/paraglide-js-svelte';
  import { m } from '@/paraglide/messages.js';
</script>

<ParaglideMessage message={m['home.markupExample']}>
  {#snippet strong({ children })}
    <strong>{@render children?.()}</strong>
  {/snippet}
</ParaglideMessage>
