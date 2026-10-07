<!--
  The live count beside its share of a target, as a percent: a number type the declared list leaves out, so the
  page that holds it formats the number set through FormatJS alone (PD-81). Acceptance fixture only.
-->
<script lang="ts">
  import { formatNumber, toLocaleTag } from '@galanov-and-co/i18n';

  import LiveCount from './LiveCount.svelte';
  import { UNDECLARED_PERCENT_OPTIONS } from './pattern-types';

  let { locale, start, target }: { locale: string; start: number; target: number } = $props();
</script>

<LiveCount {locale} {start} />
<output data-live-share={locale}>{formatNumber(start / target, toLocaleTag(locale), UNDECLARED_PERCENT_OPTIONS)}</output>
