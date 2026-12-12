<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { tick } from 'svelte';
  import { scale } from 'svelte/transition';
  import Icon from './Icon.svelte';
  import { api } from './api';
  import { PLAYABLE } from './format';
  import { t } from './i18n.svelte';
  import type { IconName } from './icons';
  import { ms } from './motion';
  import { app } from './store.svelte';
  import type { DownloadView } from './types';

  // The window's right-click menu, in place of the webview's own (Back, Reload, Inspect...):
  // a download row gets its actions, a text field gets Cut/Copy/Paste, selected text gets
  // Copy, and anywhere else nothing opens. Arrows move, Enter picks, Escape closes.
  type Item = { label: string; icon?: IconName; keys?: string; danger?: boolean; run: () => unknown };

  let menu = $state<{ x: number; y: number; items: Item[] } | null>(null);
  let el = $state<HTMLDivElement>();
  let returnTo: HTMLElement | null = null;

  function rowItems(d: DownloadView): Item[] {
    const items: Item[] = [];
    const add = (label: string, icon: IconName, run: () => unknown, danger = false) => items.push({ label: t(label), icon, run, danger });
    if (d.state === 'downloading' || d.state === 'waitingForNetwork') add('Pause', 'pause', () => app.run(() => api.pause(d.id)));
    else if (d.state === 'queued' || d.state === 'paused') add('Start', 'play', () => app.run(() => api.resume(d.id)));
    else if (d.state === 'failed' && d.needsLink) add('Get a fresh link', 'link-break', () => (app.refresh = d));
    else if (d.state === 'failed') add('Try again', 'arrow-clockwise', () => app.run(() => api.resume(d.id)));
    if (d.state === 'done') add('Open', 'arrow-square-out', () => app.run(() => api.openFile(d.id)));
    else if (d.kind !== 'convert' && (d.kind === 'torrent' || d.kind === 'media' || PLAYABLE.test(d.name)) && d.bytes > 0)
      add('Watch while it downloads', 'play', () => (app.preview = d));
    add('Show in folder', 'folder-open', () => app.run(() => api.revealFile(d.id)));
    add('Copy link', 'copy', () => navigator.clipboard.writeText(d.url).then(() => app.toast(t('Link copied')), () => app.toast(t('Could not copy the link'))));
    if (d.state === 'done' && d.kind !== 'torrent') add('Check the file', 'check', () => (app.verify = d));
    if (d.state === 'done' && PLAYABLE.test(d.name)) add('Convert', 'arrows-clockwise', () => (app.convert = d));
    if (d.state === 'done' && d.kind === 'torrent')
      add(d.seeding ? 'Stop sharing' : 'Share again', 'upload-simple', () => app.run(() => api.setSeeding(d.id, !d.seeding)));
    if (d.state === 'failed') add('Restart from zero', 'arrow-clockwise', () => app.run(() => api.restart(d.id)));
    add('Remove from list', 'trash', () => app.run(() => api.remove(d.id)), true);
    return items;
  }

  function fieldItems(field: HTMLInputElement | HTMLTextAreaElement): Item[] {
    const editable = !field.readOnly && !field.disabled;
    const selected = field.selectionStart !== field.selectionEnd;
    const exec = (cmd: string) => () => (field.focus(), document.execCommand(cmd));
    const items: Item[] = [];
    if (editable && selected) items.push({ label: t('Cut'), keys: 'Ctrl X', run: exec('cut') });
    if (selected) items.push({ label: t('Copy'), keys: 'Ctrl C', run: exec('copy') });
    if (editable)
      items.push({
        label: t('Paste'),
        keys: 'Ctrl V',
        run: async () => {
          const text = await invoke<string>('plugin:clipboard-manager|read_text').catch(() => '');
          field.focus();
          // insertText keeps undo working and fires the input event Svelte bindings listen to.
          if (text) document.execCommand('insertText', false, text);
        },
      });
    if (field.value) items.push({ label: t('Select all'), keys: 'Ctrl A', run: () => (field.focus(), field.select()) });
    return items;
  }

  async function open(e: MouseEvent) {
    e.preventDefault();
    const target = e.target as HTMLElement;
    const field = target.closest<HTMLInputElement | HTMLTextAreaElement>('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea');
    const row = target.closest<HTMLElement>('[data-download]');
    const d = row && app.downloads.find((x) => x.id === Number(row.dataset.download));
    const selection = getSelection()?.toString() ?? '';
    const items = field
      ? fieldItems(field)
      : d
        ? rowItems(d)
        : selection
          ? [{ label: t('Copy'), keys: 'Ctrl C', run: () => navigator.clipboard.writeText(selection) }]
          : [];
    if (!items.length) return void (menu = null);
    // The Menu key fires this at (0, 0): open under the focused element instead.
    let { clientX: x, clientY: y } = e;
    if (!x && !y) {
      const r = target.getBoundingClientRect();
      x = r.left + 12;
      y = r.top + Math.min(r.height, 40);
    }
    returnTo = document.activeElement as HTMLElement | null;
    menu = { x, y, items };
    await tick();
    if (!el) return;
    // Keep it inside the window.
    const { width, height } = el.getBoundingClientRect();
    menu.x = Math.max(4, Math.min(x, innerWidth - width - 4));
    menu.y = y + height > innerHeight - 4 ? Math.max(4, y - height) : y;
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }

  function close(refocus = false) {
    menu = null;
    if (refocus) returnTo?.focus();
  }

  function pick(item: Item) {
    close(true);
    item.run();
  }

  function onkeydown(e: KeyboardEvent) {
    const buttons = [...(el?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => buttons[(n + buttons.length) % buttons.length]?.focus();
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape' || e.key === 'Tab') close(e.key === 'Escape');
    else return;
    e.preventDefault();
  }

  const outside = (e: Event) => menu && !el?.contains(e.target as Node) && close();
</script>

<svelte:window oncontextmenu={open} onpointerdown={outside} onwheel={outside} onblur={() => close()} onresize={() => close()} />

{#if menu}
  <div
    bind:this={el}
    class="ctx"
    role="menu"
    tabindex="-1"
    style:left="{menu.x}px"
    style:top="{menu.y}px"
    {onkeydown}
    transition:scale={{ start: 0.96, duration: ms(120), opacity: 0 }}
  >
    {#each menu.items as item, i (i)}
      {#if item.danger && i}<hr />{/if}
      <button type="button" role="menuitem" class:danger={item.danger} onclick={() => pick(item)}>
        {#if item.icon}<Icon name={item.icon} size={14} />{/if}
        <span>{item.label}</span>
        {#if item.keys}<kbd>{item.keys}</kbd>{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .ctx {
    position: fixed;
    z-index: 60;
    min-width: 184px;
    max-width: 280px;
    display: grid;
    padding: 4px;
    border-radius: 6px;
    background: var(--key);
    box-shadow: inset 0 1px 0 var(--hi), 0 14px 30px -10px var(--shadow), 0 0 0 1px var(--lo);
    transform-origin: top left;
    outline: none;
  }
  button {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 30px;
    padding: 0 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ink);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  button :global(.ico) {
    color: var(--ink-2);
  }
  button:hover,
  button:focus-visible {
    background: var(--panel);
    outline: none;
  }
  button.danger,
  button.danger :global(.ico) {
    color: var(--warn);
  }
  span {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  kbd {
    font: 500 11px var(--font);
    color: var(--ink-3);
  }
  hr {
    height: 1px;
    margin: 4px 4px;
    border: 0;
    background: var(--lo);
  }
</style>
