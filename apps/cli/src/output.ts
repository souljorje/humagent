import { RpcError } from '@humagent/client/reply';
import { errorMessage } from '@humagent/contracts/values';

const machineOutput = (json: boolean) => json || !process.stdout.isTTY;

/** Print text in a terminal and JSON when the caller requests machine output. */
export async function output(value: unknown, text?: string, json = false) {
  const line =
    text === undefined || machineOutput(json)
      ? JSON.stringify(value, null, 2)
      : text;
  await new Promise<void>((resolve) =>
    process.stdout.write(line + '\n', () => resolve()),
  );
}
export async function outputError(error: unknown, json: boolean) {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'ERROR';
  const message = errorMessage(error);
  const data =
    error instanceof RpcError || (error instanceof Error && 'data' in error)
      ? error.data
      : undefined;
  const details = data && typeof data === 'object' ? data : {};
  if (machineOutput(json)) {
    await output({ error: { ...details, code, message } });
    return;
  }
  process.stderr.write(`Humagent: ${code}. ${message}
`);
  if ('transferCommand' in details && 'waitCommand' in details)
    process.stderr.write(`Transfer: ${details.transferCommand}
Then wait: ${details.waitCommand}
`);
}
