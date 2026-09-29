<!--
  An island whose value changes in the browser: it formats a live count at runtime, so the page's
  language needs number data in the browser (phase-7-cldr-data.md, Design, "Browser"). Acceptance
  fixture only; the templates never emit it.
-->
<script lang="ts">
  import { formatNumber, toLocaleTag } from '@galanov-and-co/i18n';
  import { onMount } from 'svelte';

  import { LIVE_COUNT_OPTIONS } from './pattern-types';

  let { locale, start }: { locale: string; start: number } = $props();
  let count = $state(0);

  onMount(() => {
    count = start;
    const timer = setInterval(() => (count += 1), 1000);
    return () => clearInterval(timer);
  });
</script>

<output data-live-count={locale}>{formatNumber(count, toLocaleTag(locale), LIVE_COUNT_OPTIONS)}</output>
