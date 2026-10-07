<!-- The live count on the compiled `hy` page: its language's compiled number formatter, then the island. -->
<script lang="ts">
  import './format-data/hy.js';
  import LiveCount from './LiveCount.svelte';

  let { start }: { start: number } = $props();
</script>

<LiveCount locale="hy" {start} />
