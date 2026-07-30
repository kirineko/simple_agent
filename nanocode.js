#!/usr/bin/env node
/** nanocode - minimal coding agent */

const { spawn } = require("node:child_process");
const {
  readFileSync,
  writeFileSync,
  mkdirSync,
} = require("node:fs");
const { dirname } = require("node:path");
const readline = require("node:readline");

const API_KEY = process.env.OPENCODE_API_KEY || "";
const API_URL = "https://opencode.ai/zen/go/v1/chat/completions";
const MODEL = process.env.MODEL || "grok-4.5";

// ANSI colors
const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const BLUE = "\x1b[34m";
const CYAN = "\x1b[36m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";

// --- Tools ---
function bash(args) {
  return new Promise((resolve) => {
    const proc = spawn(args.cmd, {
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let lineBuf = "";
    let settled = false;

    const finish = (extra = "") => {
      if (settled) return;
      settled = true;
      if (extra) chunks.push(extra);
      const out = chunks.join("").trim() || "(empty)";
      resolve(out);
    };

    const onData = (chunk) => {
      const text = chunk.toString();
      chunks.push(text);
      lineBuf += text;
      const parts = lineBuf.split("\n");
      lineBuf = parts.pop();
      for (const line of parts) {
        process.stdout.write(`  ${DIM}│ ${line.replace(/\r$/, "")}${RESET}\n`);
      }
    };

    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);

    const timer = setTimeout(() => {
      proc.kill();
      if (lineBuf) {
        process.stdout.write(`  ${DIM}│ ${lineBuf.replace(/\r$/, "")}${RESET}\n`);
        lineBuf = "";
      }
      finish("\n(timed out after 30s)");
    }, 30000);

    proc.on("close", () => {
      clearTimeout(timer);
      if (lineBuf) {
        process.stdout.write(`  ${DIM}│ ${lineBuf.replace(/\r$/, "")}${RESET}\n`);
        lineBuf = "";
      }
      finish();
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      finish(`\nerror: ${err.message}`);
    });
  });
}

function read(args) {
  const path = args.path;
  const content = readFileSync(path, { encoding: "utf-8" });
  if (!content) return `(empty file: ${path})`;
  // number lines for easier editing references (match Python splitlines)
  const lines = content.split(/\r?\n/);
  if (content.endsWith("\n") || content.endsWith("\r\n")) lines.pop();
  const width = String(lines.length).length;
  return lines
    .map((line, i) => `${String(i + 1).padStart(width)}| ${line}`)
    .join("\n");
}

function write(args) {
  const { path, content } = args;
  const parent = dirname(path);
  if (parent && parent !== ".") {
    mkdirSync(parent, { recursive: true });
  }
  writeFileSync(path, content, "utf-8");
  const lines =
    !content
      ? 0
      : content.endsWith("\n")
        ? content.split("\n").length - 1
        : content.split("\n").length;
  return `wrote ${lines} lines to ${path}`;
}

function edit(args) {
  const path = args.path;
  const oldStr = args.old_str;
  const newStr = args.new_str;
  const content = readFileSync(path, "utf-8");
  let count = 0;
  let idx = 0;
  while ((idx = content.indexOf(oldStr, idx)) !== -1) {
    count++;
    idx += oldStr.length;
  }
  if (count === 0) return `error: old_str not found in ${path}`;
  if (count > 1)
    return `error: old_str found ${count} times in ${path}; must be unique`;
  writeFileSync(path, content.replace(oldStr, newStr), "utf-8");
  return `edited ${path}`;
}

const TOOLS = {
  bash: ["Run shell command", { cmd: "string" }, bash],
  read: ["Read a file (numbered lines)", { path: "string" }, read],
  write: [
    "Write a file (create or overwrite)",
    { path: "string", content: "string" },
    write,
  ],
  edit: [
    "Edit a file by replacing a unique old_str with new_str",
    { path: "string", old_str: "string", new_str: "string" },
    edit,
  ],
};

async function runTool(name, args) {
  try {
    return await TOOLS[name][2](args);
  } catch (err) {
    return `error: ${err.message || err}`;
  }
}

function makeSchema() {
  /** Build OpenAI-compatible tools list from TOOLS.
   *
   * Param types may end with '?' to mark optional fields, e.g. {"path": "string?"}.
   */
  const schema = [];
  for (const [name, [description, params]] of Object.entries(TOOLS)) {
    const properties = {};
    const required = [];
    for (const [paramName, paramType] of Object.entries(params)) {
      const optional = paramType.endsWith("?");
      properties[paramName] = { type: paramType.replace(/\?$/, "") };
      if (!optional) required.push(paramName);
    }
    schema.push({
      type: "function",
      function: {
        name,
        description,
        parameters: {
          type: "object",
          properties,
          required,
        },
      },
    });
  }
  return schema;
}

async function callApi(messages, systemPrompt) {
  const body = {
    model: MODEL,
    max_tokens: 8192,
    messages: [{ role: "system", content: systemPrompt }, ...messages],
    tools: makeSchema(),
    tool_choice: "auto",
  };
  const resp = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
      "User-Agent": "nanocode/1.0",
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`API ${resp.status}: ${text}`);
  }
  return resp.json();
}

function separator() {
  let width = 80;
  try {
    width = Math.min(process.stdout.columns || 80, 80);
  } catch {
    /* ignore */
  }
  return `${DIM}${"─".repeat(width)}${RESET}`;
}

function renderMarkdown(text) {
  return text.replace(/\*\*(.+?)\*\*/g, `${BOLD}$1${RESET}`);
}

function previewResult(result) {
  const resultLines = result.split("\n");
  let preview = resultLines[0].slice(0, 60);
  if (resultLines.length > 1) {
    preview += ` ... +${resultLines.length - 1} lines`;
  } else if (resultLines[0].length > 60) {
    preview += "...";
  }
  return preview;
}

function question(rl, prompt) {
  return new Promise((resolve) => rl.question(prompt, resolve));
}

async function main() {
  console.log(
    `${BOLD}nanocode${RESET} | ${DIM}${MODEL} (OpenCode Zen) | ${process.cwd()}${RESET}\n`
  );
  const messages = [];
  const systemPrompt = `Concise coding assistant. cwd: ${process.cwd()}`;

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const cleanup = () => {
    rl.close();
    process.exit(0);
  };
  rl.on("close", () => process.exit(0));

  while (true) {
    try {
      console.log(separator());
      const userInput = (await question(rl, `${BOLD}${BLUE}❯${RESET} `)).trim();
      console.log(separator());
      if (!userInput) continue;
      if (userInput === "/q" || userInput === "exit") break;
      if (userInput === "/c") {
        messages.length = 0;
        console.log(`${GREEN}⏺ Cleared conversation${RESET}`);
        continue;
      }

      messages.push({ role: "user", content: userInput });

      // agent loop: call model until it stops requesting tools
      while (true) {
        const data = await callApi(messages, systemPrompt);
        const msg = data.choices[0].message;
        const text = msg.content || "";
        const toolCalls = msg.tool_calls || [];

        if (text) {
          console.log(`\n${CYAN}⏺${RESET} ${renderMarkdown(text)}`);
        }

        const assistant = { role: "assistant", content: text || null };
        if (toolCalls.length) assistant.tool_calls = toolCalls;
        messages.push(assistant);

        if (!toolCalls.length) break;

        for (const call of toolCalls) {
          const name = call.function.name;
          const args = JSON.parse(call.function.arguments);
          const firstVal = Object.values(args)[0];
          const argPreview = String(firstVal ?? "").slice(0, 50);
          const label = name.charAt(0).toUpperCase() + name.slice(1);
          console.log(
            `\n${GREEN}⏺ ${label}${RESET}(${DIM}${argPreview}${RESET})`
          );

          const result = await runTool(name, args);
          console.log(`  ${DIM}⎿  ${previewResult(result)}${RESET}`);

          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: result,
          });
        }
      }

      console.log();
    } catch (err) {
      console.log(`${RED}⏺ Error: ${err.message || err}${RESET}`);
    }
  }

  cleanup();
}

main();
