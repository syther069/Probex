import { neon, type NeonQueryFunction } from '@neondatabase/serverless';

/** neon() without its own error: when the driver cannot read an address it quotes all of it, password included. */
export function openDatabase(url: string, name: string): NeonQueryFunction<false, false> {
  try {
    return neon(url);
  } catch {
    throw new Error(`The ${name} database address is not valid`);
  }
}
