import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StatCard } from '@/components/ui/StatCard';
import Tooltip, { CLOSED, isOpen, placeTip, tipReducer } from '@/components/ui/Tooltip';

const run = (...events: Parameters<typeof tipReducer>[1][]) => events.reduce(tipReducer, CLOSED);

describe('when a tooltip is open', () => {
  it('opens on tap, and closes on a second tap', () => {
    expect(isOpen(run('tap'))).toBe(true);
    expect(isOpen(run('tap', 'tap'))).toBe(false);
  });
  it('closes on Escape or a tap elsewhere, however it was opened', () => {
    for (const opened of ['tap', 'hover', 'focus'] as const) expect(isOpen(run(opened, 'close')), opened).toBe(false);
  });
  it('opens on hover and on keyboard focus, and closes when the last of them ends', () => {
    expect(isOpen(run('hover'))).toBe(true);
    expect(isOpen(run('hover', 'unhover'))).toBe(false);
    expect(isOpen(run('focus', 'hover', 'unhover'))).toBe(true);
    expect(isOpen(run('focus', 'hover', 'unhover', 'blur'))).toBe(false);
  });
  it('stays open when the mouse leaves after a click, until the focus moves on', () => {
    expect(isOpen(run('hover', 'tap', 'unhover'))).toBe(true);
    expect(isOpen(run('hover', 'tap', 'unhover', 'blur'))).toBe(false);
  });
  it('closes on a second click although the mouse is still on it', () => {
    expect(isOpen(run('hover', 'tap', 'tap'))).toBe(false);
  });
});

describe('where a tooltip goes', () => {
  const view = { width: 375, height: 812 };
  const tip = { width: 260, height: 60 };
  const at = (left: number, top: number) => ({ left, top, width: 14, height: 14 });
  it('sits centred above the icon', () => {
    expect(placeTip(at(180, 400), tip, view, 'top')).toEqual({ left: 180 + 7 - 130, top: 340 });
  });
  it("is never cut off at a phone's edge", () => {
    expect(placeTip(at(4, 400), tip, view, 'top').left).toBe(8);
    expect(placeTip(at(355, 400), tip, view, 'top').left).toBe(375 - 260 - 8);
  });
  it('goes below when the top bar would cover it, and above when there is no room below', () => {
    expect(placeTip(at(180, 90), tip, view, 'top').top).toBe(104);
    expect(placeTip(at(180, 760), tip, view, 'bottom').top).toBe(700);
    expect(placeTip(at(180, 300), tip, view, 'bottom').top).toBe(314);
  });
});

describe('markup', () => {
  const html = renderToStaticMarkup(<Tooltip label="Test USDC has no value"><span>Balance</span></Tooltip>);
  it('is a button described by its text, which stays out of the way until asked for', () => {
    expect(html).toMatch(/<button type="button" aria-describedby="([^"]+)"[\s\S]*<span role="tooltip" id="\1" class="hidden">Test USDC has no value<\/span>/);
  });
  it('has a target of 24 pixels that takes no room in the row', () => {
    expect(html).toMatch(/after:absolute[^"]*after:h-6[^"]*after:w-6/);
  });
  it('gives the icon of a StatCard its name', () => {
    expect(renderToStaticMarkup(<StatCard label="Volume" value="1" hint="What it means" />)).toContain('<span class="sr-only">About Volume</span>');
  });
});
