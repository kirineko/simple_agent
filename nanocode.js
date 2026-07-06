#!/usr/bin/env node
/** nanocode - minimal claude code alternative (JS version) */

const { execSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const readline = require("readline");

const ZHIPU_API_KEY = process.env.ZHIPU_API_KEY || "";
const API_URL = "https://api.z.ai/api/anthropic/v1/messages";
const MODEL = process.env.MODEL || "glm-5.2";

// ANSI colors
const RESET = "\033[0m", BOLD = "\033[1m", DIM = "\033[2m";
const BLUE = "\033[34m", CYAN = "\033[36m", GREEN = "\033[32m";
const YELLOW = "\033[33m", RED = "\033[31m";

// --- Tool implementations ---
function tool_bash(args) {
  return new Promise((resolve) => {
    const child = spawn(args.cmd, { shell: true });
    let output = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 30000);

    child.stdout.on("data", (data) => {
      const text = data.toString();
      output += text;
      text.split("\n").forEach((line) => {
        if (line) {
          process.stdout.write(`  ${DIM}│ ${line}${RESET}\n`);
        }
      });
    });

    child.stderr.on("data", (data) => {
      const text = data.toString();
      output += text;
      text.split("\n").forEach((line) => {
        if (line) {
          process.stdout.write(`  ${DIM}│ ${line}${RESET}\n`);
        }
      });
    });

    child.on("close", () => {
      clearTimeout(timer);
      if (timedOut) {
        output += "\n(timed out after 30s)";
      }
      resolve(output.trim() || "(empty)");
    });
  });
}

function tool_read_file(args) {
  return fs.readFileSync(args.path, "utf-8");
}

function tool_write_file(args) {
  const { path: filePath, content } = args;
  const parent = path.dirname(filePath);
  if (parent) {
    fs.mkdirSync(parent, { recursive: true });
  }
  fs.writeFileSync(filePath, content);
  return `Wrote ${Buffer.byteLength(content)} bytes to ${filePath}`;
}

function tool_list_dir(args) {
  const dirPath = args.path || ".";
  const entries = fs.readdirSync(dirPath).sort();
  if (entries.length === 0) return "(empty directory)";
  const lines = entries.map((entry) => {
    const full = path.join(dirPath, entry);
    if (fs.statSync(full).isDirectory()) {
      return `📁 ${entry}/`;
    } else {
      const size = fs.statSync(full).size;
      return `📄 ${entry}  (${size} bytes)`;
    }
  });
  return lines.join("\n");
}

function tool_edit_file(args) {
  const { path: filePath, old_str, new_str } = args;
  const content = fs.readFileSync(filePath, "utf-8");
  if (!content.includes(old_str)) {
    return `error: old_str not found in ${filePath}`;
  }
  const count = content.split(old_str).length - 1;
  const newContent = content.split(old_str).join(new_str);
  fs.writeFileSync(filePath, newContent);
  return `Replaced ${count} occurrence(s) in ${filePath}`;
}

// --- GitHub CLI tool ---
async function tool_gh(args) {
  return new Promise((resolve) => {
    let command = (args.command || "").trim();
    // Strip leading "gh " if the user included it
    if (command.startsWith("gh ")) {
      command = command.slice(3);
    } else if (command === "gh") {
      command = "";
    }
    const fullCmd = `gh ${command}`.trim();
    const child = spawn(fullCmd, { shell: true });
    let output = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 60000);

    child.stdout.on("data", (data) => {
      const text = data.toString();
      output += text;
      text.split("\n").forEach((line) => {
        if (line) {
          process.stdout.write(`  ${DIM}│ ${line}${RESET}\n`);
        }
      });
    });

    child.stderr.on("data", (data) => {
      const text = data.toString();
      output += text;
      text.split("\n").forEach((line) => {
        if (line) {
          process.stdout.write(`  ${DIM}│ ${line}${RESET}\n`);
        }
      });
    });

    child.on("close", () => {
      clearTimeout(timer);
      if (timedOut) {
        output += "\n(timed out after 60s)";
      }
      resolve(output.trim() || "(empty)");
    });
  });
}

const TOOLS = {
  gh: {
    description:
      "Execute a GitHub CLI (gh) command, e.g. 'issue list', 'pr list', 'repo view', 'repo clone owner/name'. Do NOT include the 'gh' prefix in the command.",
    params: { command: "string" },
    fn: tool_gh,
  },
  bash: {
    description: "Run shell command",
    params: { cmd: "string" },
    fn: tool_bash,
  },
  read_file: {
    description: "Read the contents of a file",
    params: { path: "string" },
    fn: tool_read_file,
  },
  write_file: {
    description: "Create or overwrite a file with given content",
    params: { path: "string", content: "string" },
    fn: tool_write_file,
  },
  list_dir: {
    description: "List files and directories at a path",
    params: { path: "string?" },
    fn: tool_list_dir,
  },
  edit_file: {
    description: "Replace old_str with new_str in a file",
    params: { path: "string", old_str: "string", new_str: "string" },
    fn: tool_edit_file,
  },
};

async function run_tool(name, args) {
  try {
    return await TOOLS[name].fn(args);
  } catch (err) {
    return `error: ${err.message}`;
  }
}

function make_schema() {
  const result = [];
  for (const [name, { description, params }] of Object.entries(TOOLS)) {
    const properties = {};
    const required = [];
    for (const [paramName, paramType] of Object.entries(params)) {
      const isOptional = paramType.endsWith("?");
      const baseType = paramType.replace(/\?$/, "");
      properties[paramName] = { type: baseType };
      if (!isOptional) {
        required.push(paramName);
      }
    }
    result.push({
      name,
      description,
      input_schema: {
        type: "object",
        properties,
        required,
      },
    });
  }
  return result;
}

function call_api(messages, systemPrompt) {
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: 8192,
    system: systemPrompt,
    messages,
    tools: make_schema(),
  });

  return new Promise((resolve, reject) => {
    const url = new URL(API_URL);
    const options = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": ZHIPU_API_KEY,
      },
    };

    const req = require("https").request(url, options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(err);
        }
      });
    });

    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function separator() {
  const cols = Math.min(process.stdout.columns || 80, 80);
  return `${DIM}${"─".repeat(cols)}${RESET}`;
}

function render_markdown(text) {
  return text.replace(/\*\*(.+?)\*\*/g, `${BOLD}$1${RESET}`);
}

function prompt(rl) {
  return new Promise((resolve) => {
    rl.question(`${BOLD}${BLUE}❯${RESET} `, (answer) => resolve(answer));
  });
}

async function main() {
  const cwd = process.cwd();
  console.log(`${BOLD}nanocode${RESET} | ${DIM}${MODEL} (Zhipu) | ${cwd}${RESET}\n`);

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  let messages = [];
  const systemPrompt = `Concise coding assistant. cwd: ${cwd}`;

  while (true) {
    try {
      console.log(separator());
      const userInput = (await prompt(rl)).trim();
      console.log(separator());

      if (!userInput) continue;
      if (userInput === "/q" || userInput === "exit") break;
      if (userInput === "/c") {
        messages = [];
        console.log(`${GREEN}⏺ Cleared conversation${RESET}`);
        continue;
      }

      messages.push({ role: "user", content: userInput });

      // agentic loop: keep calling API until no more tool calls
      while (true) {
        const response = await call_api(messages, systemPrompt);
        const contentBlocks = response.content || [];
        const toolResults = [];

        for (const block of contentBlocks) {
          if (block.type === "text") {
            console.log(`\n${CYAN}⏺${RESET} ${render_markdown(block.text)}`);
          }

          if (block.type === "tool_use") {
            const toolName = block.name;
            const toolArgs = block.input;
            const argPreview = String(Object.values(toolArgs)[0]).slice(0, 50);
            console.log(
              `\n${GREEN}⏺ ${toolName.charAt(0).toUpperCase() + toolName.slice(1)}${RESET}(${DIM}${argPreview}${RESET})`
            );

            const result = await run_tool(toolName, toolArgs);
            const resultLines = result.split("\n");
            let preview = resultLines[0].slice(0, 60);
            if (resultLines.length > 1) {
              preview += ` ... +${resultLines.length - 1} lines`;
            } else if (resultLines[0].length > 60) {
              preview += "...";
            }
            console.log(`  ${DIM}⎿  ${preview}${RESET}`);

            toolResults.push({
              type: "tool_result",
              tool_use_id: block.id,
              content: result,
            });
          }
        }

        messages.push({ role: "assistant", content: contentBlocks });

        if (toolResults.length === 0) break;
        messages.push({ role: "user", content: toolResults });
      }

      console.log();
    } catch (err) {
      if (err.code === "ERR_STDIO_NOT_ASYNC") break;
      console.log(`${RED}⏺ Error: ${err.message}${RESET}`);
    }
  }

  rl.close();
}

main();
