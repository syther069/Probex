/** The first JSON object in a model reply: code fences, prose around it and inline [[n]](url) citations are ignored. */
export function extractJsonObject(reply: string): { value: Record<string, unknown> } | { error: string } {
  const cleaned = reply.replace(/```(?:json)?/gi, '').replace(/\[\[\d+\]\]\([^)]*\)/g, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return { error: 'No JSON object in Grok reply' };
  try {
    const json = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return json && typeof json === 'object' && !Array.isArray(json) ? { value: json as Record<string, unknown> } : { error: 'Grok reply JSON is not an object' };
  } catch (error) {
    return { error: `Invalid JSON from Grok: ${error instanceof Error ? error.message : String(error)}` };
  }
}
