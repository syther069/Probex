/** Minimal server-sent-events helpers. Pure, safe on client and server. */

export type SseFrame = { event: string; data: string };

/** Encodes one SSE frame. `data` is JSON, so it is always a single line. */
export function encodeSse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Incremental SSE parser. Feed it text chunks as they arrive (frames may be split anywhere);
 * it returns the frames completed so far. Comment lines (": ping") and frames without data are skipped.
 */
export function createSseParser() {
  let buffer = '';
  const parseBlock = (block: string): SseFrame | null => {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    return data.length ? { event, data: data.join('\n') } : null;
  };
  return {
    push(chunk: string): SseFrame[] {
      buffer += chunk;
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      return blocks.map(parseBlock).filter((f): f is SseFrame => f !== null);
    },
    /** Call at end of stream: parses a final frame that had no trailing blank line. */
    flush(): SseFrame[] {
      const rest = buffer;
      buffer = '';
      const frame = rest.trim() ? parseBlock(rest) : null;
      return frame ? [frame] : [];
    },
  };
}
