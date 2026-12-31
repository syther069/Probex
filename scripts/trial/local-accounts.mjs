/**
 * Loaded into the trial site with `--import` (scripts/trial-site.mjs) and nowhere else. The console keeps its passkeys in a Neon
 * database, and Neon's driver sends its questions over https to `https://api.localtest/sql` for the address postgres://…@db.localtest.
 * This answers exactly those from the Postgres of this computer, at 127.0.0.1. Every other request goes on untouched.
 */
import net from 'node:net';

const real = globalThis.fetch;
const int32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const int16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const zero = (s) => Buffer.from(`${s}\0`);
const message = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]); };

/** One question in Postgres' own protocol, everything as text. */
const question = ({ query, params = [] }) => Buffer.concat([
  message('P', zero(''), zero(query), int16(0)),
  message('B', zero(''), zero(''), int16(0), int16(params.length), ...params.map((p) => {
    if (p === null || p === undefined) return int32(-1);
    const value = Buffer.from(String(p)); return Buffer.concat([int32(value.length), value]);
  }), int16(0)),
  message('D', Buffer.from('P'), zero('')), message('E', zero(''), int32(0)), message('S'),
]);

function columns(body) {
  const fields = []; let at = 2;
  for (let n = body.readInt16BE(0); n > 0; n--) { const end = body.indexOf(0, at); fields.push({ name: body.toString('utf8', at, end), dataTypeID: body.readInt32BE(end + 7) }); at = end + 19; }
  return fields;
}
function row(body) {
  const cells = []; let at = 2;
  for (let n = body.readInt16BE(0); n > 0; n--) { const length = body.readInt32BE(at); at += 4; if (length < 0) cells.push(null); else { cells.push(body.toString('utf8', at, at + length)); at += length; } }
  return cells;
}

/** Runs the questions one after the other, several of them in one transaction, as Neon does. */
function run(address, questions) {
  const several = questions.length > 1;
  const all = several ? [{ query: 'begin' }, ...questions, { query: 'commit' }] : questions;
  return new Promise((done, fail) => {
    const socket = net.connect(Number(address.searchParams.get('port')), '127.0.0.1');
    const answers = []; let waiting = Buffer.alloc(0); let at = -1; let answer = null; let failed = null;
    const next = () => {
      at += 1;
      if (failed || at === all.length) { socket.end(message('X')); if (failed) fail(failed); else done(several ? answers.slice(1, -1) : answers); return; }
      answer = { fields: [], rows: [], command: '', rowCount: 0, rowAsArray: true };
      socket.write(question(all[at]));
    };
    socket.on('error', fail);
    socket.on('connect', () => {
      const body = Buffer.concat([int32(196_608), zero('user'), zero(address.username), zero('database'), zero(address.pathname.slice(1)), Buffer.from([0])]);
      socket.write(Buffer.concat([int32(body.length + 4), body]));
    });
    socket.on('data', (data) => {
      waiting = Buffer.concat([waiting, data]);
      while (waiting.length >= 5) {
        const length = waiting.readInt32BE(1); if (waiting.length < length + 1) return;
        const type = String.fromCharCode(waiting[0]); const body = waiting.subarray(5, length + 1); waiting = waiting.subarray(length + 1);
        if (type === 'T') answer.fields = columns(body);
        else if (type === 'D') answer.rows.push(row(body));
        else if (type === 'C') { const words = body.toString('utf8', 0, body.length - 1).split(' '); answer.command = words[0]; answer.rowCount = Number(words.at(-1)) || 0; }
        else if (type === 'E') { const parts = Object.fromEntries(body.toString('utf8').split('\0').filter(Boolean).map((p) => [p[0], p.slice(1)])); failed = Object.assign(new Error(parts.M), { code: parts.C }); }
        else if (type === 'Z') { if (answer) answers.push(answer); next(); }
      }
    });
  });
}

globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://api.localtest/sql') return real(url, init);
  const body = JSON.parse(init.body);
  try {
    const answers = await run(new URL(new Headers(init.headers).get('neon-connection-string')), body.queries ?? [body]);
    return Response.json(body.queries ? { results: answers } : answers[0]);
  } catch (error) {
    return Response.json({ message: error.message, code: error.code }, { status: 400 });
  }
};
