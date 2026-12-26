import fs from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  SERVER_DIR,
  STATE_ROOT,
  discoverProviders,
  loadPluginConfig,
} from "./config.mjs";
import { createLogger } from "./logger.mjs";
import { generateRepoMap } from "./repo-map.mjs";
import { handleOpenCodeUsage } from "./usage.mjs";
import { abortAllActiveWorkers, runPiWorkerTask } from "./worker.mjs";

const USAGE_APP_URI = "ui://pig-ravity/usage.html";
const USAGE_APP_HTML_PATH = path.join(SERVER_DIR, "usage-app.html");

const logger = createLogger(STATE_ROOT);
logger.info("server.boot", { pid: process.pid, node: process.version, stateRoot: STATE_ROOT });

// Synchronize worker shutdown with Antigravity / MCP process lifecycle
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    logger.info("server.signal", { sig });
    abortAllActiveWorkers(sig);
    process.exit(0);
  });
}
process.stdin.on("end", () => {
  logger.info("server.stdin_end");
  abortAllActiveWorkers("STDIN_CLOSED");
});
process.stdin.on("close", () => {
  abortAllActiveWorkers("STDIN_CLOSED");
});

const server = new Server(
  { name: "pig-ravity", version: "1.0.0" },
  { capabilities: { tools: {}, resources: {}, logging: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: USAGE_APP_URI,
      name: "OpenCode Go Usage Dashboard",
      description: "Interactive UI displaying cross-project PiG-ravity token windows and OpenCode Console API usage.",
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: { prefersBorder: false },
        "com.google.antigravity/ui": { scrollable: false },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== USAGE_APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = fs.existsSync(USAGE_APP_HTML_PATH)
    ? fs.readFileSync(USAGE_APP_HTML_PATH, "utf8")
    : "<html><body>usage-app.html not found</body></html>";
  return {
    contents: [
      {
        uri: USAGE_APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
        _meta: {
          ui: { prefersBorder: false },
          "com.google.antigravity/ui": { scrollable: false },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "pig_list_providers",
      description:
        "List configured Pi model providers, API key availability (without exposing secrets), built-in defaults (opencode-go / deepseek-v4.1-flash), and recommended models.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "pig_repo_map",
      description:
        "Fast, zero-LLM incremental repository map (paths + exported classes/functions/interfaces/types, respecting .gitignore). Call before pig_run to locate exact files and symbols without wasting Antigravity tokens.",
      inputSchema: {
        type: "object",
        properties: {
          cwd: {
            type: "string",
            description: "Workspace repository root path.",
          },
          subdir: {
            type: "string",
            description: "Optional subdirectory relative to cwd to focus the map.",
          },
          max_lines: {
            type: "number",
            description: "Optional max file lines to return (default 250, max 800).",
          },
          refresh: {
            type: "boolean",
            description: "Set true to bypass incremental mtime cache and re-parse all files.",
          },
        },
        required: ["cwd"],
        additionalProperties: false,
      },
    },
    {
      name: "pig_run",
      description:
        "Dispatch a single tightly-scoped coding or read-only step to the in-process minimalist Pi worker (~300-token prompt, 4 core tools, tool-level + Git dual whitelist protection, step limits, multi-turn session_id, and synchronized cancellation).",
      inputSchema: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description:
              "Self-contained, tightly-scoped single-step instruction (exact files, symbols/locations, and verification command; no design freedom).",
          },
          allowed_files: {
            type: "array",
            items: { type: "string" },
            description:
              "Required for write tasks (unless allow_unrestricted: true): relative paths or directory prefixes ending with '/' that the worker may modify. Enforced proactively in write/edit tools and post-run via Git rollback.",
          },
          read_only: {
            type: "boolean",
            description:
              "Set true for code reviews or read-only audits; mounts only read + shell tools and rolls back any file modifications.",
          },
          allow_unrestricted: {
            type: "boolean",
            description: "Explicit opt-out to bypass allowed_files requirement (default false).",
          },
          provider: {
            type: "string",
            description: "Optional provider ID (defaults to config.json defaultProvider, built-in 'opencode-go').",
          },
          model: {
            type: "string",
            description: "Optional model ID (defaults to config.json defaultModel, built-in 'deepseek-v4.1-flash').",
          },
          reasoning_effort: {
            type: "string",
            enum: ["low", "high", "max"],
            description:
              "Reasoning effort chosen by Antigravity per task complexity (DeepSeek native tiers): 'low' for simple/mechanical edits (default), 'high' for standard features/bugfixes/reviews, 'max' for complex algorithms or deep debugging.",
          },
          plan: {
            type: "string",
            description: "Optional relative path to a plan file (e.g. docs/plans/001-step.md).",
          },
          cwd: {
            type: "string",
            description: "Working directory for the worker (pass workspace root explicitly).",
          },
          max_steps: {
            type: "number",
            description: "Optional max assistant turns (adaptive default: low=12, high=20, max=30).",
          },
          timeout_sec: {
            type: "number",
            description: "Optional timeout in seconds (adaptive default: low=300s, high=600s, max=900s).",
          },
          session_id: {
            type: "string",
            description: "Optional session_id from a previous pig_run to continue rework with preserved context.",
          },
        },
        required: ["task"],
        additionalProperties: false,
      },
    },
    {
      name: "opencode_usage",
      title: "OpenCode 用量",
      description:
        "Show interactive OpenCode Go usage dashboard (cross-project PiG-ravity 5h/7d/30d token KPI cards + OpenCode Console API daily/model usage export with auto-refresh).",
      inputSchema: {
        type: "object",
        properties: {
          range: {
            type: "string",
            enum: ["7d", "30d", "90d"],
            description: "Optional Console API usage export range (default '30d').",
          },
          force: {
            type: "boolean",
            description: "Set true to bypass 60s Console API cache and hot-reload API key on Windows.",
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: USAGE_APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "OpenCode 用量" },
            { type: "global", title: "OpenCode 用量" },
          ],
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};

  try {
    if (name === "pig_list_providers") {
      const pluginCfg = loadPluginConfig();
      const providers = await discoverProviders(pluginCfg);
      logger.info("tool.pig_list_providers", { count: providers.length });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ defaults: pluginCfg, providers }, null, 2),
          },
        ],
      };
    }

    if (name === "pig_repo_map") {
      const res = generateRepoMap({
        cwd: args.cwd || process.cwd(),
        subdir: args.subdir || "",
        maxLines: args.max_lines,
        refresh: Boolean(args.refresh),
        stateRoot: STATE_ROOT,
      });
      logger.info("tool.pig_repo_map", res.stats);
      return { content: [{ type: "text", text: res.text }] };
    }

    if (name === "pig_run") {
      return await runPiWorkerTask(args, {
        extra: { ...extra, _meta: request.params._meta },
        logger,
        stateRoot: STATE_ROOT,
      });
    }

    if (name === "opencode_usage") {
      const res = await handleOpenCodeUsage(args, { stateRoot: STATE_ROOT });
      logger.info("tool.opencode_usage", {
        range: args.range || "30d",
        force: Boolean(args.force),
        cached: Boolean(res.structuredContent?.consoleCached),
      });
      return res;
    }

    return {
      isError: true,
      content: [{ type: "text", text: `unknown tool: ${name}` }],
    };
  } catch (err) {
    logger.error("tool.error", { tool: name, err: err?.message || String(err) });
    return {
      isError: true,
      content: [{ type: "text", text: `error (${name}): ${err?.message || String(err)}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
