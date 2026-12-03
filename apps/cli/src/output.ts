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
export async function outputError(message: string, json: boolean) {
  if (machineOutput(json)) await output({ error: message });
  else process.stderr.write(`Humagent: ${message}\n`);
}
