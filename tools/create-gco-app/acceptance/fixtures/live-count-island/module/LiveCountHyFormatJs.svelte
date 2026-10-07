<!-- The live count and its share on the second `hy` page: hy's FormatJS number data, then the island. -->
<script lang="ts">
  import './format-data-formatjs/hy.js';
  import LiveCountShare from './LiveCountShare.svelte';

  let { start }: { start: number } = $props();
</script>

<LiveCountShare locale="hy" {start} target={2000000} />
