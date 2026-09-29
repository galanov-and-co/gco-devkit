<!-- The live count on the `de` page: its language's browser format data, then the island. -->
<script lang="ts">
  import './format-data/de.js';
  import LiveCount from './LiveCount.svelte';

  let { start }: { start: number } = $props();
</script>

<LiveCount locale="de" {start} />
