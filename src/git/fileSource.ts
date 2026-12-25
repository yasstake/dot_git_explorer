// Where a view reads the files of a git dir from: the disk, or what a snapshot remembers in memory.
// No VS Code dependency.
import * as fs from 'fs';

export interface FileSource {
  /** Contents of a file; rejects when the file does not exist there. */
  read(file: string): Promise<Buffer>;
  /** Mode bits (hooks: whether the file is executable). */
  mode(file: string): Promise<number>;
}

export const DISK: FileSource = {
  read: (file) => fs.promises.readFile(file),
  mode: async (file) => (await fs.promises.stat(file)).mode,
};
