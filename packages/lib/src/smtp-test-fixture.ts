// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServer } from "node:net";

/** An SMTP server on this machine that keeps the mail it is handed. Set
 *  `refusal` to answer a message with it instead. */
export async function startSmtp() {
  const received: { to: string[]; message: string }[] = [];
  const server = createServer((socket) => {
    let to: string[] = [];
    let lines: string[] | null = null;
    let rest = "";
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      const parts = (rest + chunk).split("\r\n");
      rest = parts.pop() ?? "";
      for (const line of parts) {
        if (lines === null) {
          const recipient = /^RCPT TO:<(.*)>/.exec(line)?.[1];
          if (recipient !== undefined) to.push(recipient);
          if (line === "DATA") lines = [];
          socket.write(line === "DATA" ? "354 go\r\n" : "250 ok\r\n");
        } else if (line === ".") {
          if (smtp.refusal) socket.write(`${smtp.refusal}\r\n`);
          else {
            // Without quoted-printable's soft line breaks.
            const message = lines.join("\n").replaceAll("=\n", "");
            received.push({ to, message });
            socket.write("250 ok\r\n");
          }
          to = [];
          lines = null;
        } else lines.push(line);
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((listening) =>
    server.listen(0, "127.0.0.1", listening)
  );
  const { port } = server.address() as { port: number };
  const smtp = {
    host: "127.0.0.1",
    port,
    received,
    refusal: undefined as string | undefined,
    close: () => server.close()
  };
  return smtp;
}
