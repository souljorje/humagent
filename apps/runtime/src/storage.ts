import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function writeJson(
  file: string,
  value: unknown,
  checkTarget?: () => void,
) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const descriptor = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(value));
      fs.fsyncSync(descriptor);
      checkTarget?.();
      fs.renameSync(temporary, file);
      const stat = fs.fstatSync(descriptor, { bigint: true });
      const directory = fs.openSync(
        path.dirname(file),
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY,
      );
      try {
        fs.fsyncSync(directory);
      } finally {
        fs.closeSync(directory);
      }
      return stat;
    } finally {
      fs.closeSync(descriptor);
    }
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch {}
  }
}
