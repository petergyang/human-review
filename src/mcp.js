import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { ensureServer, openBrowser, pollOnce, readStatus, request } from "./client.js";
import { canonicalTarget } from "./paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));

export const MCP_TOOLS = [
  {
    name: "open_review",
    description:
      "Open a local HTML/Markdown file, localhost URL, video file (.mp4/.mov/.webm), image, or folder of images in the user's browser for visual human review.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["target"],
      properties: {
        target: {
          type: "string",
          description: "Absolute or relative file path, image folder path, or http://localhost URL.",
        },
        mode: {
          type: "string",
          enum: ["docs", "video", "photo"],
          description: "Optional review stage override. Omit to auto-detect from the target.",
        },
        title: {
          type: "string",
          description: "Optional display title shown in the review header.",
        },
        scenes: {
          type: "array",
          description: "Optional video scene bands [{ id, start, end, label?, visual?, spoken? }].",
          items: { type: "object" },
        },
        checks: {
          type: "array",
          description: "Optional suggestions the user steps through one at a time, accepting or commenting on each. Video: [{ t, label, note? }]. Photos: [{ label, note?, files?, keep?, remove?, crop? }] with file names from the folder, for example { label: \"Pick one of 3 portraits\", keep: [\"a.jpg\"], remove: [\"b.jpg\", \"c.jpg\"] }. keep is your recommendation, and the user can pick differently. For a crop, give crop: { x, y, w, h }, the part to keep as 0..1 fractions from the top left, which is drawn on the photo and which the user can drag. The batch returns each one as approved, commented or unreviewed, with the photos the user picked and the crop as they left it.",
          items: { type: "object" },
        },
        fps: {
          type: "number",
          description: "Optional video frame rate for frame-step shortcuts (default 30).",
        },
        open_browser: {
          type: "boolean",
          description: "Open the review URL in the system browser automatically (default true).",
        },
      },
    },
  },
  {
    name: "get_review_feedback",
    description:
      "Check or wait for the user in an active human-review session. Edit nothing until it returns status 'feedback', which means they pressed the send button. Status 'message' means they want your answer to a comment first: answer with reply_to_comments and do not touch the file. Pass wait_seconds=0 for an instant check, or wait_seconds>0 (e.g. 120) to wait.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["target"],
      properties: {
        target: {
          type: "string",
          description: "The same file path, folder path, or localhost URL passed to open_review.",
        },
        wait_seconds: {
          type: "number",
          description: "Seconds to wait for the user (0 = check immediately without blocking). Default 0.",
        },
        ack: {
          type: "boolean",
          description: "Acknowledge the previously handled batch before checking or waiting.",
        },
      },
    },
  },
  {
    name: "reply_to_comments",
    description:
      "Write back under the user's comments. For status 'message': say what you will do, or offer two or three short numbered options, and do not edit yet. After applying a 'feedback' batch: say what you changed for each comment, one short line each, before you acknowledge it.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["target", "replies"],
      properties: {
        target: { type: "string", description: "The reviewed file path, folder path, or localhost URL." },
        replies: {
          type: "array",
          description:
            "One entry per comment: { id, text }. Optional t: where the fix sits in the new cut of a video, in seconds. Optional quote: a few words of the new text in a doc. Clicking the comment jumps there. Optional open: true leaves that comment open after the batch, because it still needs the user's answer.",
          items: { type: "object" },
        },
      },
    },
  },
  {
    name: "ack_review_feedback",
    description:
      "Acknowledge that you applied the latest feedback batch so the browser clears handled items and reloads if needed.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["target"],
      properties: {
        target: {
          type: "string",
          description: "The reviewed file path, folder path, or localhost URL.",
        },
      },
    },
  },
  {
    name: "list_review_sessions",
    description: "List all active local human-review sessions, their modes, and any waiting feedback batches.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
];

async function callTool(name, args = {}) {
  if (name === "open_review") {
    const rawTarget = String(args.target || "");
    if (!rawTarget) throw new Error("target is required");
    const target = canonicalTarget(rawTarget);
    if (target.kind === "file" && !fs.existsSync(target.value)) {
      throw new Error(`File not found: ${target.value}`);
    }
    const server = await ensureServer();
    const payload = {
      target: target.value,
      ...(args.mode ? { mode: args.mode } : {}),
      ...(args.title ? { title: args.title } : {}),
      ...(Array.isArray(args.scenes) ? { scenes: args.scenes } : {}),
      ...(Array.isArray(args.checks) ? { checks: args.checks } : {}),
      ...(args.fps ? { fps: args.fps } : {}),
    };
    const res = await request(
      server,
      { method: "POST", path: "/api/session", headers: { "content-type": "application/json" } },
      payload
    );
    const body = JSON.parse(res.raw || "{}");
    if (res.status !== 200) throw new Error(body.error || `HTTP ${res.status}`);
    const url = `http://127.0.0.1:${server.port}${body.path}`;
    if (args.open_browser !== false) openBrowser(url);
    return {
      url,
      sessionId: body.sessionId,
      key: body.key,
      mode: body.mode || "docs",
      target: target.value,
      leftover: body.leftover || { comments: 0, edits: 0 },
    };
  }

  if (name === "get_review_feedback") {
    const rawTarget = String(args.target || "");
    if (!rawTarget) throw new Error("target is required");
    const target = canonicalTarget(rawTarget).value;
    const waitSeconds = Math.max(0, Number(args.wait_seconds) || 0);
    const shouldAck = !!args.ack;

    if (waitSeconds === 0) {
      const status = await readStatus(target);
      if (shouldAck) {
        const server = await ensureServer();
        await request(
          server,
          { method: "POST", path: "/api/ack", headers: { "content-type": "application/json" } },
          { target }
        );
      }
      const fresh = await readStatus(target);
      if (fresh.feedback_waiting) {
        const server = await ensureServer();
        const result = await pollOnce(server, target, false, 2000);
        if (result.kind === "data" && result.raw) return JSON.parse(result.raw);
      }
      return fresh;
    }

    const server = await ensureServer();
    const result = await pollOnce(server, target, shouldAck, waitSeconds * 1000);
    if (result.kind === "timeout") {
      return {
        status: "timeout",
        waited_seconds: waitSeconds,
        next_step: "No feedback yet. Call get_review_feedback again to keep waiting or check status.",
      };
    }
    if (!result.raw) return { status: "empty" };
    return JSON.parse(result.raw);
  }

  if (name === "reply_to_comments") {
    const target = canonicalTarget(String(args.target || "")).value;
    const server = await ensureServer();
    const res = await request(
      server,
      { method: "POST", path: "/api/reply", headers: { "content-type": "application/json" } },
      { target, replies: args.replies }
    );
    const body = JSON.parse(res.raw || "{}");
    if (res.status !== 200) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  if (name === "ack_review_feedback") {
    const rawTarget = String(args.target || "");
    if (!rawTarget) throw new Error("target is required");
    const target = canonicalTarget(rawTarget).value;
    const server = await ensureServer();
    const res = await request(
      server,
      { method: "POST", path: "/api/ack", headers: { "content-type": "application/json" } },
      { target }
    );
    const body = JSON.parse(res.raw || "{}");
    if (res.status !== 200) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  if (name === "list_review_sessions") {
    const server = await ensureServer();
    const res = await request(server, { method: "GET", path: "/api/sessions" });
    const body = JSON.parse(res.raw || "{}");
    if (res.status !== 200) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  throw new Error(`Unknown tool: ${name}`);
}

/** Handle a single JSON-RPC 2.0 MCP message; returns a response object or null for notifications. */
export async function handleMcpMessage(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;

  // Notifications expect no response.
  if (!hasId) return null;

  try {
    if (msg.method === "initialize") {
      const clientVersion = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2024-11-05";
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "human-review", version: pkg.version },
        },
      };
    }

    if (msg.method === "ping") {
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    }

    if (msg.method === "tools/list") {
      return { jsonrpc: "2.0", id: msg.id, result: { tools: MCP_TOOLS } };
    }

    if (msg.method === "tools/call") {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      try {
        const data = await callTool(toolName, toolArgs);
        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            structuredContent: data,
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            isError: true,
            content: [{ type: "text", text: String(err.message || err) }],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    };
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32603, message: String(err.message || err) },
    };
  }
}

/** Run the newline-delimited JSON-RPC 2.0 MCP server on stdio until stdin closes. */
export function runMcpServer({ input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    let pending = 0;
    let closed = false;

    const maybeDone = () => {
      if (closed && pending === 0) resolve();
    };

    const write = (payload) => {
      output.write(`${JSON.stringify(payload)}\n`);
    };

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      pending += 1;
      handleMcpMessage(msg)
        .then((res) => {
          if (res) write(res);
        })
        .catch((err) => {
          if (msg && Object.prototype.hasOwnProperty.call(msg, "id")) {
            write({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(err.message || err) } });
          }
        })
        .finally(() => {
          pending -= 1;
          maybeDone();
        });
    });

    rl.on("close", () => {
      closed = true;
      maybeDone();
    });
  });
}
