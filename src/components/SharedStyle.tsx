import { useInsertionEffect } from 'react';

/**
 * Mounts a component's CSS once per document instead of once per instance.
 *
 * Inline `<style>` tags inside per-item components (tool cards, chat
 * messages, reasoning blocks) created one stylesheet per mounted instance:
 * a long chat held ~250 sheets / 25k parsed rules / 4 MB of duplicated CSS,
 * and every new sheet invalidated style for the whole document. SharedStyle
 * keys on the CSS text, inserts a single `<style>` into <head> for the first
 * user, and removes it when the last user unmounts.
 */
const sheets = new Map<string, { el: HTMLStyleElement; refs: number }>();

export function acquireSharedStyle(css: string): () => void {
  let entry = sheets.get(css);
  if (!entry) {
    const el = document.createElement('style');
    el.setAttribute('data-sai-shared', '');
    el.textContent = css;
    document.head.appendChild(el);
    entry = { el, refs: 0 };
    sheets.set(css, entry);
  }
  entry.refs++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = sheets.get(css);
    if (!cur) return;
    cur.refs--;
    if (cur.refs <= 0) {
      cur.el.remove();
      sheets.delete(css);
    }
  };
}

/** Test/diagnostic helper: number of distinct shared sheets mounted. */
export function sharedStyleCount(): number {
  return sheets.size;
}

export function SharedStyle({ css }: { css: string }): null {
  useInsertionEffect(() => acquireSharedStyle(css), [css]);
  return null;
}
