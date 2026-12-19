// Render decoded objects as plain text, for a read-only virtual document in VS Code.
// No VS Code dependency.

import { GitObject, Signature } from './objects';

function formatDate(sig: Signature): string {
  // Show the time in the author's own timezone, like `git log`.
  const sign = sig.timezone.startsWith('-') ? -1 : 1;
  const offsetMin = sign * (Number(sig.timezone.slice(1, 3)) * 60 + Number(sig.timezone.slice(3, 5)));
  const d = new Date((sig.timestamp + offsetMin * 60) * 1000);
  return d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '') + ' ' + sig.timezone;
}

function formatSig(label: string, sig?: Signature): string[] {
  return sig ? [`${label.padEnd(10)}${sig.name} <${sig.email}>  ${formatDate(sig)}`] : [];
}

function labelSuffix(oid: string, labels?: Map<string, string[]>): string {
  const l = labels?.get(oid);
  return l && l.length ? `  (${l.join(', ')})` : '';
}

export interface FormatOptions {
  /** Ref labels from buildRefLabels(). */
  labels?: Map<string, string[]>;
  /** Max bytes of blob content to show. */
  maxBlobBytes?: number;
}

export function formatObject(obj: GitObject, opts: FormatOptions = {}): string {
  const lines: string[] = [];
  const { labels } = opts;
  lines.push(`${obj.type} ${obj.oid}${labelSuffix(obj.oid, labels)}`);
  lines.push('');
  switch (obj.type) {
    case 'commit':
      lines.push(`tree      ${obj.tree}`);
      for (const p of obj.parents) {
        lines.push(`parent    ${p}${labelSuffix(p, labels)}`);
      }
      lines.push(...formatSig('author', obj.author));
      lines.push(...formatSig('committer', obj.committer));
      for (const h of obj.extraHeaders) {
        lines.push(`${h.key.padEnd(10)}${h.value.split('\n')[0]}${h.value.includes('\n') ? ' ...' : ''}`);
      }
      lines.push('', obj.message.replace(/\n$/, ''));
      break;
    case 'tag':
      lines.push(`object    ${obj.object} (${obj.objectType})${labelSuffix(obj.object, labels)}`);
      lines.push(`tag       ${obj.tag}`);
      lines.push(...formatSig('tagger', obj.tagger));
      lines.push('', obj.message.replace(/\n$/, ''));
      break;
    case 'tree':
      for (const e of obj.entries) {
        lines.push(`${e.mode.padStart(6, '0')} ${e.kind.padEnd(7)} ${e.oid}  ${e.name}`);
      }
      break;
    case 'blob': {
      const max = opts.maxBlobBytes ?? 1024 * 1024;
      lines.push(`size ${obj.size} bytes${obj.isBinary ? ' (binary)' : ''}`, '');
      if (obj.isBinary) {
        lines.push(hexdump(obj.content.subarray(0, Math.min(max, 4096))));
      } else {
        lines.push(obj.content.subarray(0, max).toString('utf8'));
      }
      if (obj.content.length > max) {
        lines.push(`... (${obj.content.length - max} more bytes)`);
      }
      break;
    }
  }
  return lines.join('\n');
}

export function hexdump(buf: Buffer): string {
  const out: string[] = [];
  for (let i = 0; i < buf.length; i += 16) {
    const chunk = buf.subarray(i, i + 16);
    const hex = [...chunk].map(b => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = [...chunk].map(b => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
    out.push(`${i.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  ${ascii}`);
  }
  return out.join('\n');
}
