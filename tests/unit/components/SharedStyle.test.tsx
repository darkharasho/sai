import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { SharedStyle, sharedStyleCount } from '../../../src/components/SharedStyle';

const sharedSheets = () => document.head.querySelectorAll('style[data-sai-shared]');

describe('SharedStyle', () => {
  afterEach(cleanup);

  it('mounts one <style> in <head> no matter how many instances render', () => {
    render(
      <>
        {Array.from({ length: 50 }, (_, i) => <SharedStyle key={i} css=".a{color:red}" />)}
        <SharedStyle css=".b{color:blue}" />
      </>,
    );
    expect(sharedSheets()).toHaveLength(2);
    expect(sharedStyleCount()).toBe(2);
  });

  it('keeps the sheet until the last user unmounts', () => {
    const first = render(<SharedStyle css=".c{}" />);
    const second = render(<SharedStyle css=".c{}" />);
    first.unmount();
    expect(sharedSheets()).toHaveLength(1);
    second.unmount();
    expect(sharedSheets()).toHaveLength(0);
  });

  it('swaps sheets when css changes', () => {
    const r = render(<SharedStyle css=".d{}" />);
    r.rerender(<SharedStyle css=".e{}" />);
    expect(Array.from(sharedSheets()).map((s) => s.textContent)).toEqual(['.e{}']);
  });
});
