<script lang="ts">
  /**
   * WaitingPanel
   * Every short wait in the checkout, drawn as the screen that comes next: the method
   * list, the provider's window, the card fields, the bank account, the phone prompt.
   * It says so when the wait runs long, and never shows progress it does not know.
   */
  import { WAITING_ROWS, WAITING_SLOW_MS, waitingSlow, waitingTitle, type WaitingKind } from '../utils/waiting';
  import Scope from './Scope.svelte';

  interface Props {
    kind: WaitingKind;
    /** Provider name, for `window` and `card`. */
    provider?: string;
    /** Provider mark, for `window`. */
    logo?: string;
    /** The provider's window is up, so the wait is now the buyer's and is never "slow". */
    opened?: boolean;
    amountText?: string;
    /** The bank details will include an account name. */
    accountName?: boolean;
  }
  let { kind, provider = '', logo, opened = false, amountText, accountName = false }: Props = $props();

  let slow = $state(false);
  const title = $derived(waitingTitle(kind, provider, opened));
  const late = $derived(slow ? waitingSlow(kind, provider) : '');

  $effect(() => {
    void kind;
    slow = false;
    if (opened) return;
    const timer = setTimeout(() => (slow = true), WAITING_SLOW_MS);
    return () => clearTimeout(timer);
  });
</script>

<Scope>
  <div class="reevit-waiting" data-reevit="waiting" data-kind={kind} data-slow={slow ? '' : undefined}>
    {#if kind === 'list'}
      <h2 class="reevit-sr" tabindex="-1" data-reevit="panel-title">{title}</h2>
      <ul class="reevit-list-ph reevit-sweep" aria-hidden="true">
        {#each WAITING_ROWS as [label, marks] (label)}
          <li>
            <i class="reevit-ph" style:width="{label}px"></i>
            <span>{#each { length: marks } as _}<i class="reevit-ph"></i>{/each}</span>
          </li>
        {/each}
      </ul>
    {:else if kind === 'window'}
      <div class="reevit-window">
        <p data-reevit="status" role="status">{#if logo}<img src={logo} alt="" />{/if}{late || title}</p>
        <div class="reevit-sweep" aria-hidden="true"><i class="reevit-ph"></i><i class="reevit-ph"></i><i class="reevit-ph"></i></div>
      </div>
    {:else if kind === 'card'}
      <div aria-hidden="true">
        <div class="reevit-card-ph">
          {#each ['Card number', 'Expiry', 'CVC'] as label (label)}
            <div class="reevit-field">
              <!-- svelte-ignore a11y_label_has_associated_control -->
              <label>{label}</label>
              <div class="reevit-sweep"><i class="reevit-ph"></i></div>
            </div>
          {/each}
        </div>
        <button type="button" class="reevit-cta" disabled>Pay {amountText}</button>
      </div>
    {:else if kind === 'bank'}
      <ul class="reevit-bank" aria-hidden="true">
        <li>
          <div class="reevit-bank-cell"><small>Bank</small><div class="reevit-sweep"><i class="reevit-ph" style:width="92px"></i></div></div>
        </li>
        <li>
          <div class="reevit-bank-cell"><small>Account number</small><div class="reevit-sweep"><i class="reevit-ph" style:width="128px"></i></div></div>
          <span class="reevit-copy-ph reevit-sweep"><i class="reevit-ph"></i></span>
        </li>
        {#if accountName}
          <li>
            <div class="reevit-bank-cell"><small>Account name</small><div class="reevit-sweep"><i class="reevit-ph" style:width="150px"></i></div></div>
          </li>
        {/if}
        <li>
          <div class="reevit-bank-cell"><small>Amount</small><span class="reevit-bank-value reevit-mono">{amountText}</span></div>
        </li>
      </ul>
    {:else}
      <h2 class="reevit-panel-title" tabindex="-1" data-reevit="panel-title">{title}</h2>
      <div class="reevit-bar reevit-bar--run" aria-hidden="true"><i></i></div>
    {/if}
    {#if kind !== 'window'}<div role="status">{#if late}<p class="reevit-text">{late}</p>{/if}</div>{/if}
  </div>
</Scope>
