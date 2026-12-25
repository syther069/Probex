import { cloneElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * Renders a page that has async server components inside Suspense, as the browser has it after everything streamed in.
 * React 18's test renderer cannot await them, so they are called here first. Components with hooks are left to React.
 */
async function settle(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(settle)) as Promise<ReactNode>;
  if (!isValidElement<{ children?: ReactNode }>(node)) return node;
  if (typeof node.type === 'function') {
    try {
      return await settle(await (node.type as (props: unknown) => ReactNode | Promise<ReactNode>)(node.props));
    } catch (error) {
      if (!/hook|reading 'use/i.test(String(error))) throw error;
    }
  }
  if (node.props.children === undefined || typeof node.props.children === 'function') return node;
  const children = await settle(node.props.children);
  return Array.isArray(children) ? cloneElement(node, undefined, ...children) : cloneElement(node, undefined, children);
}

export async function streamedHtml(node: ReactNode): Promise<string> {
  // React logs every hook called outside a render; that is how this finds the components to leave alone.
  const log = console.error;
  console.error = () => {};
  try {
    return renderToStaticMarkup(await settle(node) as never).replace(/<!-- -->/g, '');
  } finally {
    console.error = log;
  }
}
