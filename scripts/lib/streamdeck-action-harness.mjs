import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { WebSocketServer } from "ws";

export const delay = (milliseconds) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

export async function waitFor(
  check,
  timeout = 8_000,
  message = "event result",
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${message}`);
}

function pluginManifest() {
  return JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "..",
        "..",
        "com.todd.streamdeckcodex.sdPlugin",
        "manifest.json",
      ),
      "utf8",
    ),
  );
}

/** Stream Deck's own Node when it is installed, otherwise this one. */
function nodeRuntime({ Nodejs }) {
  const root = resolve(
    homedir(),
    "Library/Application Support/com.elgato.StreamDeck/NodeJS",
  );
  if (!existsSync(root)) return process.execPath;
  const newest = readdirSync(root)
    .filter((name) => name.startsWith(`${Nodejs.Version}.`))
    .sort((left, right) =>
      right.localeCompare(left, undefined, { numeric: true }),
    )[0];
  return newest ? resolve(root, newest, "node") : process.execPath;
}

function pluginInfo(manifest) {
  return JSON.stringify({
    application: {
      font: ".AppleSystemUIFont",
      language: "en",
      platform: "mac",
      platformVersion: "26.5",
      version: "7.5.0",
    },
    colors: {},
    devicePixelRatio: 2,
    devices: [
      {
        id: "qa-stream-deck-plus",
        name: "QA Stream Deck +",
        size: { columns: 4, rows: 2 },
        type: 7,
      },
    ],
    plugin: {
      uuid: "com.todd.streamdeckcodex",
      version: String(manifest.Version),
    },
  });
}

function appendTail(current, chunk, maximumBytes = 64 * 1024) {
  const bytes = Buffer.from(current + chunk, "utf8");
  return bytes.length <= maximumBytes
    ? bytes.toString("utf8")
    : bytes.subarray(bytes.length - maximumBytes).toString("utf8");
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    once(child, "exit").then(() => true),
    delay(2_000).then(() => false),
  ]);
  if (exited) return;
  child.kill("SIGKILL");
  await Promise.race([once(child, "exit"), delay(500)]);
}

export async function createStreamDeckActionHarness({
  plugin,
  pluginContext,
  env = {},
}) {
  const manifest = pluginManifest();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (typeof address === "string" || !address) {
    throw new Error("QA WebSocket server did not bind to a TCP port");
  }

  let socket;
  const outbound = [];
  const actionState = new Map();
  server.on("connection", (connected) => {
    socket = connected;
    connected.on("message", (data) => {
      const message = JSON.parse(data.toString());
      outbound.push(message);
      if (message.event === "setSettings") {
        const state = actionState.get(message.context);
        if (state) state.payload.settings = message.payload;
      }
      if (message.event === "getSettings") {
        const state = actionState.get(message.context);
        if (state)
          connected.send(
            JSON.stringify({
              action: state.action,
              context: message.context,
              device: state.device,
              event: "didReceiveSettings",
              id: message.id,
              payload: { ...state.payload },
            }),
          );
      }
      if (message.event === "getGlobalSettings") {
        connected.send(
          JSON.stringify({
            event: "didReceiveGlobalSettings",
            id: message.id,
            payload: {
              settings: { profileActivationVersion: "profile-v1" },
            },
          }),
        );
      }
    });
  });

  const child = spawn(
    nodeRuntime(manifest),
    [
      plugin,
      "-port",
      String(address.port),
      "-pluginUUID",
      pluginContext,
      "-registerEvent",
      "registerPlugin",
      "-info",
      pluginInfo(manifest),
    ],
    {
      env,
      cwd: resolve(dirname(plugin), ".."),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  let childResult;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    output = appendTail(output, chunk);
  });
  child.stderr.on("data", (chunk) => {
    output = appendTail(output, chunk);
  });
  child.once("exit", (code, signal) => {
    childResult = { code, signal };
  });

  let closed = false;
  const closeTransport = async () => {
    if (closed) return;
    closed = true;
    await stopChild(child);
    for (const client of server.clients) client.terminate();
    await new Promise((resolvePromise) => server.close(resolvePromise));
  };

  try {
    await waitFor(
      () => {
        if (childResult) {
          throw new Error(
            `Plugin exited before connecting: ${JSON.stringify(childResult)} ${output}`,
          );
        }
        return socket;
      },
      8_000,
      "the plugin connection",
    );
    await waitFor(
      () => outbound.some((message) => message.event === "registerPlugin"),
      8_000,
      "plugin registration",
    );
  } catch (error) {
    await closeTransport();
    throw error;
  }

  return {
    outbound,
    output: () => output,
    send(message) {
      if (["willAppear", "didReceiveSettings"].includes(message.event)) {
        actionState.set(message.context, structuredClone(message));
      } else if (message.payload && actionState.has(message.context)) {
        message = {
          ...message,
          payload: {
            ...message.payload,
            settings: actionState.get(message.context).payload.settings,
          },
        };
      }
      socket.send(JSON.stringify(message));
    },
    waitFor,
    close: closeTransport,
  };
}
