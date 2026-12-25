// The contents of the files git rewrites, remembered when a snapshot is taken so that they can be
// compared later. Kept in memory only: nothing is ever written to disk. No VS Code dependency.
import * as fs from 'fs';
import * as path from 'path';
import { DISK, FileSource } from './git/fileSource';
import type { Snapshot } from './snapshot';

export interface SaveLimits {
  /** Larger files are not remembered. */
  fileBytes: number;
  /** Nothing more is remembered once a snapshot holds this much. */
  totalBytes: number;
}

export const SAVE_LIMITS: SaveLimits = { fileBytes: 8 << 20, totalBytes: 64 << 20 };

/** Loose objects and packs are named by their contents, so they never change: only added or removed. */
export function neverChanges(rel: string): boolean {
  return /(^|\/)objects\/([0-9a-f]{2}\/[0-9a-f]+|pack\/[^/]+\.(pack|idx|rev|bitmap|mtimes))$/.test(rel);
}

/** Why the contents at the snapshot cannot be shown; `absent` = the file did not exist then. */
export type SavedState = 'saved' | 'absent' | 'too-large' | 'not-saved';

export class SavedContents {
  private readonly files = new Map<string, { data: Buffer; mode: number }>();
  private readonly tooLarge = new Set<string>();

  private constructor(private readonly root: string, private readonly known: ReadonlySet<string>) {}

  static async save(root: string, snapshot: Snapshot, limits = SAVE_LIMITS): Promise<SavedContents> {
    const out = new SavedContents(root, new Set(snapshot.files.keys()));
    // Small files first, so that one big index does not push out the refs.
    const list = [...snapshot.files].filter(([rel]) => !neverChanges(rel)).sort((a, b) => a[1].size - b[1].size);
    let total = 0;
    for (const [rel, stamp] of list) {
      if (stamp.size > limits.fileBytes || total + stamp.size > limits.totalBytes) {
        out.tooLarge.add(rel);
        continue;
      }
      const file = path.join(root, ...rel.split('/'));
      try {
        const st = await fs.promises.stat(file);
        if (st.isFile()) { // not a socket or FIFO: reading those would block
          const data = await fs.promises.readFile(file);
          out.files.set(rel, { data, mode: st.mode });
          total += data.length;
        }
      } catch {
        // removed meanwhile, or not readable
      }
    }
    return out;
  }

  /** '/'-separated path below the root, or undefined when the file is elsewhere. */
  private rel(file: string): string | undefined {
    const rel = path.relative(this.root, file);
    return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? undefined : rel.split(path.sep).join('/');
  }

  state(file: string): SavedState {
    const rel = this.rel(file);
    if (rel === undefined) {
      return 'not-saved';
    }
    return this.files.has(rel) ? 'saved' : !this.known.has(rel) ? 'absent' : this.tooLarge.has(rel) ? 'too-large' : 'not-saved';
  }

  /** Reads as of the snapshot. Files outside the root and files that never change come from the disk. */
  readonly source: FileSource = {
    read: async (file) => this.lookup(file)?.data ?? DISK.read(file),
    mode: async (file) => this.lookup(file)?.mode ?? DISK.mode(file),
  };

  private lookup(file: string): { data: Buffer; mode: number } | undefined {
    const rel = this.rel(file);
    if (rel === undefined || neverChanges(rel)) {
      return undefined;
    }
    const saved = this.files.get(rel);
    if (!saved) {
      throw new Error(`${rel} is not in the snapshot`); // never fall back to what the file holds now
    }
    return saved;
  }
}
