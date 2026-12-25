<script lang="ts">
  /**
   * ConfirmingPanel
   * The provider said paid and the backend has not agreed yet. Shows the receipt that
   * is about to arrive as placeholders, and says so when the provider is slow. It never
   * shows progress: the checkout cannot know how far along the provider is.
   */
  import { onMount } from 'svelte';
  import { CONFIRMING_PHASES, SHIMMER_ROWS, confirmingCopy, type ConfirmingKind, type ConfirmingPhase } from '../utils/confirming';
  import Scope from './Scope.svelte';

  let { provider, kind = 'payment' }: { provider: string; kind?: ConfirmingKind } = $props();

  let phase = $state<ConfirmingPhase>('checking');
  const copy = $derived(confirmingCopy(phase, provider, kind));

  onMount(() => {
    const timers = CONFIRMING_PHASES.map(([next, ms]) => setTimeout(() => { phase = next; }, ms));
    return () => timers.forEach(clearTimeout);
  });
</script>

<Scope>
  <div class="reevit-confirming" data-reevit="confirming" data-phase={phase}>
    <div class="reevit-confirming-text">
      <h2 class="reevit-panel-title" tabindex="-1" data-reevit="panel-title">{copy.title}</h2>
      <p class="reevit-text">{copy.message}</p>
    </div>
    <div class="reevit-shimmer" aria-hidden="true">
      {#each SHIMMER_ROWS as [left, right] (left)}
        <div><i style:width="{left}px"></i><i style:width="{right}px"></i></div>
      {/each}
    </div>
    <!-- The shell announces the first title; only later changes are announced here. -->
    <span class="reevit-sr" role="status">{phase === 'checking' || kind === 'charge' ? '' : `${copy.title}. ${copy.message}`}</span>
  </div>
</Scope>
