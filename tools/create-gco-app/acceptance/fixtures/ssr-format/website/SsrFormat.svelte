<!--
  The `ssr-format` fixture's island (phase-11-scaffolder.md step 32): a compiled island. It imports the compiled
  number module for its declared type, renders the `label` the page formatted through the server `t` unchanged on
  first paint, and formats `count` itself only after hydration, in the browser. Acceptance fixture only.
-->
<script lang="ts">
  import './format-data/hy.js';
  import { formatNumber, toLocaleTag } from '@galanov-and-co/i18n';
  import { onMount } from 'svelte';

  import { SSR_FORMAT_COUNT_OPTIONS } from './pattern-types';

  let { label, count }: { label: string; count: number } = $props();
  let live = $state('');

  onMount(() => {
    live = formatNumber(count, toLocaleTag('hy'), SSR_FORMAT_COUNT_OPTIONS);
  });
</script>

<p>
  <output data-ssr-format="label">{label}</output>
  <output data-ssr-format="live">{live}</output>
</p>
