<!--
  The `hy` E2E fixture's island (phase-7-cldr-data.md step 9): it shows the page's build-time values, given as
  formatted props, and formats a count and a date at runtime, after hydration, so its runtime output comes from the
  browser. The count is the declared compiled type; the date formats through FormatJS. Acceptance fixture only.
-->
<script lang="ts">
  import './format-data/hy.js';
  import './format-data-date/hy.js';
  import { formatDate, formatNumber, toLocaleTag } from '@galanov-and-co/i18n';
  import { onMount } from 'svelte';

  import { COUNT, COUNT_OPTIONS, DATE_OPTIONS, DAY_ISO } from './values';

  let { number, date }: { number: string; date: string } = $props();
  let runtimeCount = $state('');
  let runtimeDate = $state('');
  let nativeDate = $state('');

  onMount(() => {
    const hy = toLocaleTag('hy');
    runtimeCount = formatNumber(COUNT, hy, COUNT_OPTIONS);
    runtimeDate = formatDate(new Date(DAY_ISO), hy, DATE_OPTIONS);
    nativeDate = new Intl.DateTimeFormat('hy', DATE_OPTIONS).format(new Date(DAY_ISO));
  });
</script>

<dl>
  <dt>props</dt>
  <dd><output data-e2e="props-number">{number}</output> <output data-e2e="props-date">{date}</output></dd>
  <dt>runtime</dt>
  <dd><output data-e2e="runtime-count">{runtimeCount}</output> <output data-e2e="runtime-date">{runtimeDate}</output></dd>
  <dt>native</dt>
  <dd><output data-e2e="native-date">{nativeDate}</output></dd>
</dl>
